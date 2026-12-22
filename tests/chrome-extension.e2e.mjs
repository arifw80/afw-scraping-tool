import puppeteer from 'puppeteer-core';
import path from 'node:path';

const ext = path.resolve(import.meta.dirname, '../dist/chrome');
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  pipe: true,
  enableExtensions: true,
  args: ['--no-sandbox'],
});
await browser.installExtension(ext);

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} - ${name} ${detail}`);
  if (!ok) failures++;
};

try {
  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes('service-worker.js'), { timeout: 15000 });
  check('service worker loaded', true, swTarget.url());
  const sw = await swTarget.worker();

  const page = await browser.newPage();
  await page.goto('https://web-scraping.dev/product/1', { waitUntil: 'networkidle2' });

  const send = (type, extra = {}) => sw.evaluate(async (type, extra) => {
    const [tab] = await chrome.tabs.query({ url: 'https://web-scraping.dev/*' });
    return chrome.tabs.sendMessage(tab.id, { type, ...extra });
  }, type, extra);

  const scrape = await send('AFW_SCRAPE_PAGE', { options: { autoDismissCookies: true } });
  check('scrape ok', scrape?.ok, scrape?.error || '');
  check('tables extracted', scrape?.data?.tables?.length >= 2, `tables=${scrape?.data?.tables?.length}`);
  check('hidden JSON extracted', scrape?.data?.hiddenJson?.length >= 1);

  // Follow & Parse (Scrapy-style) on /products
  await page.goto('https://web-scraping.dev/products', { waitUntil: 'networkidle2' });
  const fp = await send('AFW_FOLLOW_AND_PARSE', {
    options: {
      followSelector: '.product a',
      maxLinks: 3,
      maxPages: 1,
      parseRules: 'title: h3, h1\nprice: .price, .product-price',
      delayMs: 100,
    },
  });
  check('follow & parse collected items', fp?.ok && fp.data.items.length === 3, `items=${fp?.data?.items?.length} err=${fp?.error || ''}`);

  // Load More on product page
  await page.goto('https://web-scraping.dev/product/1', { waitUntil: 'networkidle2' });
  const lm = await send('AFW_LOAD_MORE', { options: { maxClicks: 3, delayMs: 800, itemSelector: '.review' } });
  check('load more ok', lm?.ok, lm?.error || '');

  // Endless scroll on testimonials
  await page.goto('https://web-scraping.dev/testimonials', { waitUntil: 'networkidle2' });
  const sc = await send('AFW_ENDLESS_SCROLL', { options: { maxScrolls: 6, delayMs: 800, itemSelector: '.testimonial' } });
  check('endless scroll collected items', sc?.ok && sc.data.items.length > 5, `items=${sc?.data?.items?.length}`);

  // Static paging across all /products pages
  await page.goto('https://web-scraping.dev/products', { waitUntil: 'networkidle2' });
  const pg = await send('AFW_STATIC_PAGING', { options: { maxPages: 10, delayMs: 100 } });
  check('static paging aggregates all pages', pg?.ok && pg.data.pagesVisited === 5 && pg.data.items.length === 25, `pages=${pg?.data?.pagesVisited} items=${pg?.data?.items?.length} err=${pg?.error || ''}`);

  // Cookie popup
  await page.goto('https://web-scraping.dev/login?cookies=', { waitUntil: 'networkidle2' });
  const ck = await send('AFW_DISMISS_COOKIES');
  check('cookie popup dismissed', ck?.ok && ck.data.dismissedCount > 0, JSON.stringify(ck?.data?.dismissedCount));

  // Popup page renders
  const popup = await browser.newPage();
  await popup.goto(`chrome-extension://${swTarget.url().split('/')[2]}/src/ui/popup.html`);
  check('popup renders title', (await popup.title()) === 'AFW Scraping Tool');
} catch (e) {
  check('e2e run', false, String(e.message || e));
} finally {
  await browser.close();
}
process.exit(failures ? 1 : 0);
