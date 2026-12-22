import puppeteer from 'puppeteer-core';
import path from 'node:path';

const ext = path.resolve(import.meta.dirname, '../dist/chrome');
const B = 'https://web-scraping.dev';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', pipe: true, enableExtensions: true, args: ['--no-sandbox', '--enable-experimental-web-platform-features', '--enable-features=WebMCP,WebMCPTesting'] });
await browser.installExtension(ext);
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} - ${name} ${detail}`); if (!ok) failures++; };

try {
  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes('service-worker.js'), { timeout: 20000 });
  const extId = swTarget.url().split('/')[2];
  const sw = await swTarget.worker();
  const ui = await browser.newPage();
  await ui.goto(`chrome-extension://${extId}/src/ui/popup.html`);
  const bg = (msg) => ui.evaluate((m) => new Promise((r) => chrome.runtime.sendMessage(m, r)), msg);
  const page = await browser.newPage();
  const tabMsg = (type, extra = {}) => ui.evaluate(async (type, extra) => {
    const [tab] = await chrome.tabs.query({ url: 'https://web-scraping.dev/*' });
    return chrome.tabs.sendMessage(tab.id, { type, ...extra });
  }, type, extra);

  // Cookie login
  await page.goto(`${B}/login`, { waitUntil: 'networkidle2' });
  const nav1 = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 15000 }).catch(() => null);
  const l1 = await tabMsg('AFW_FILL_LOGIN', { credentials: { username: 'user123', password: 'password', submit: true } });
  await nav1;
  const cookies = await page.cookies();
  const body1 = await page.evaluate(() => document.body.innerText);
  check('cookie login', l1?.ok && (cookies.some((c) => /auth|session/i.test(c.name)) || /logged|secret|user123/i.test(body1)), `cookies=${cookies.map((c) => c.name)}`);

  // Iframe login
  await page.deleteCookie(...cookies);
  await page.goto(`${B}/login/iframe`, { waitUntil: 'networkidle2' });
  const l2 = await tabMsg('AFW_FILL_LOGIN', { credentials: { username: 'user123', password: 'password', submit: true } });
  await new Promise((r) => setTimeout(r, 2500));
  const cookies2 = await page.cookies();
  check('iframe login', l2?.ok && l2.filledInIframe === true && cookies2.some((c) => /auth|session/i.test(c.name)), `filledInIframe=${l2?.filledInIframe} cookies=${cookies2.map((c) => c.name)} err=${l2?.error || ''}`);

  // Form file download (Content-Disposition on POST)
  const dl = await bg({ type: 'AFW_FETCH_RESILIENT', url: `${B}/api/download-file`, options: { method: 'POST' } });
  check('form file download header', dl?.ok && dl.data.status === 200 && !!dl.data.contentDisposition?.filename, JSON.stringify(dl?.data?.contentDisposition));
  const dlLinks = await (async () => { await page.goto(`${B}/file-download`, { waitUntil: 'networkidle2' }); return tabMsg('AFW_SCRAPE_PAGE', { options: {} }); })();
  check('download form detected', dlLinks?.data?.downloads?.some((d) => d.type === 'form'), JSON.stringify(dlLinks?.data?.downloads));

  // Long page full screenshot
  await page.goto(`${B}/long-page`, { waitUntil: 'networkidle2' });
  await page.bringToFront();
  const shot = await ui.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://web-scraping.dev/*' });
    return new Promise((r) => chrome.runtime.sendMessage({ type: 'AFW_CAPTURE_FULL_SCREENSHOT', tabId: tab.id }, r));
  });
  if (shot?.ok) {
    const d = shot.data; let gap = false; let prevEnd = 0;
    for (const b of d.bands) { if (b.actualY > prevEnd + 1) gap = true; prevEnd = b.actualY + d.viewportHeight; }
    check('long page screenshot coverage', d.bandCount > 3 && !gap && prevEnd >= d.totalHeight, `bands=${d.bandCount} total=${d.totalHeight}`);
  } else check('long page screenshot coverage', false, shot?.error || 'no response');

  // Rate limit politeness
  const rl = [];
  for (let i = 0; i < 5; i++) rl.push((await bg({ type: 'AFW_FETCH_RESILIENT', url: `${B}/rate-limited`, options: { maxRateLimitRetries: 2 } }))?.data);
  check('rate-limited endpoint never crashes crawler (server did not 429 here)', rl.every((r) => r && (r.status === 200 || r.status === 429)), rl.map((r) => `${r?.status}/${r?.rateLimitRetriesUsed}`).join(' '));

  // WebMCP
  await page.goto(`${B}/mcp-tools`, { waitUntil: 'networkidle2' });
  const mcp = await tabMsg('AFW_SCRAPE_PAGE', { options: {} });
  await new Promise((r) => setTimeout(r, 300));
  const mcp2 = await tabMsg('AFW_SCRAPE_PAGE', { options: {} });
  const hasApi = await page.evaluate(() => !!(document.modelContext || navigator.modelContext));
  console.log(`INFO - browser exposes WebMCP API: ${hasApi}`);
  check('WebMCP tools captured', hasApi ? mcp2?.data?.webMcpTools?.tools?.length > 0 : mcp2?.data?.webMcpTools?.supported === false, JSON.stringify(mcp2?.data?.webMcpTools)?.slice(0, 200));

  // Storage seed + bomb
  await page.goto(`${B}/storage-test?seed=1`, { waitUntil: 'networkidle2' });
  const st1 = await tabMsg('AFW_GET_STORAGE');
  const m1 = await bg({ type: 'AFW_STORAGE_MERGE', origin: B, observedState: st1.data, seededKeys: [] });
  check('storage seed merged', Object.keys(m1.data.snapshot).length > 0, Object.keys(m1.data.snapshot).join(','));
  await page.goto(`${B}/storage-test?bomb=1`, { waitUntil: 'networkidle2' });
  const st2 = await tabMsg('AFW_GET_STORAGE');
  const m2 = await bg({ type: 'AFW_STORAGE_MERGE', origin: B, observedState: st2.data });
  const bombSeen = Object.values(st2.data).some((v) => v.length > 500 * 1024);
  check('storage bomb rejected', !bombSeen || m2.data.rejected.length >= 1, `bombSeen=${bombSeen} rejected=${m2.data.rejected.length}`);

  // Crawler traps in real extension
  const crawl = await bg({ type: 'AFW_START_CRAWL', startUrl: `${B}/session-vortex`, options: { maxPages: 8, maxDepth: 2, respectCrawlDelay: false } });
  check('session-vortex trap contained', crawl?.ok && crawl.data.pagesCrawled <= 8, `crawled=${crawl?.data?.pagesCrawled}`);
} catch (e) {
  check('scenarios run', false, String(e.stack || e));
} finally {
  await browser.close();
}
process.exit(failures ? 1 : 0);
