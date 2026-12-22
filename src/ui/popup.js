import { ext, getActiveTab, sendRuntimeMessage, sendTabMessage, storageGet, storageSet } from '../shared/browser-api.js';
import { toCsv, toNdjson, toPrettyJson } from '../core/exporter.js';

const statusPill = document.getElementById('status-pill');
const scrapeOutput = document.getElementById('scrape-output');
const scrapeSummary = document.getElementById('scrape-summary');
const networkOutput = document.getElementById('network-output');
const crawlerOutput = document.getElementById('crawler-output');
const followOutput = document.getElementById('follow-output');
const followSummary = document.getElementById('follow-summary');

let lastScrapeData = null;
let lastCrawlData = null;
let lastFollowData = null;
let selectorMode = 'css';

function setStatus(text, kind = 'idle') {
  statusPill.textContent = text;
  statusPill.className = `pill pill-${kind}`;
}

function switchTab(tabName) {
  document.querySelectorAll('.tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  storageSet({ activeTabSaved: tabName }).catch(() => {});
}

// Tab switching
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

const cssSelectorInput = document.getElementById('css-selector');
const followSelectorInput = document.getElementById('follow-selector');
const followUrlFilterInput = document.getElementById('follow-url-filter');
const followNextSelectorInput = document.getElementById('follow-next-selector');
const followMaxLinksInput = document.getElementById('follow-max-links');
const followMaxPagesInput = document.getElementById('follow-max-pages');
const followAutoNextInput = document.getElementById('follow-auto-next');
const followParseRulesInput = document.getElementById('follow-parse-rules');

function setSelectorMode(mode, persist = true) {
  selectorMode = mode === 'xpath' ? 'xpath' : 'css';
  document.getElementById('btn-mode-css').classList.toggle('active', selectorMode === 'css');
  document.getElementById('btn-mode-xpath').classList.toggle('active', selectorMode === 'xpath');

  if (selectorMode === 'xpath') {
    cssSelectorInput.placeholder = 'Optional XPath (e.g. //div[contains(@class,"product")], //table//tr)';
    followSelectorInput.placeholder = 'Follow link XPath (e.g. //div[contains(@class,"product")]//a)';
    followNextSelectorInput.placeholder = 'Optional Next Page XPath (e.g. //a[@rel="next"])';
    followParseRulesInput.placeholder = 'title: //h1\nprice: //*[contains(@class,"price")]\ndescription: //p\nimage: //img::attr(src)';
  } else {
    cssSelectorInput.placeholder = 'Optional CSS selector (e.g. .product, table tr)';
    followSelectorInput.placeholder = 'Follow link CSS selector (e.g. .product a, article h2 a)';
    followNextSelectorInput.placeholder = 'Optional Next Page selector (e.g. a[rel=next])';
    followParseRulesInput.placeholder = 'title: h1\nprice: .price\ndescription: .description\nimage: img::attr(src)';
  }

  if (persist) {
    storageSet({ selectorModeSaved: selectorMode }).catch(() => {});
  }
}

document.getElementById('btn-mode-css').addEventListener('click', () => setSelectorMode('css'));
document.getElementById('btn-mode-xpath').addEventListener('click', () => setSelectorMode('xpath'));

function saveFollowFormState() {
  storageSet({
    followFormState: {
      selector: followSelectorInput.value,
      urlFilter: followUrlFilterInput.value,
      nextSelector: followNextSelectorInput.value,
      maxLinks: followMaxLinksInput.value,
      maxPages: followMaxPagesInput.value,
      autoNext: followAutoNextInput.checked,
      parseRules: followParseRulesInput.value,
    },
  }).catch(() => {});
}

cssSelectorInput.addEventListener('input', () => {
  const val = cssSelectorInput.value.trim();
  storageSet({ scrapeSelectorSaved: val || null }).catch(() => {});
});

document.getElementById('btn-clear-selector').addEventListener('click', () => {
  cssSelectorInput.value = '';
  storageSet({ scrapeSelectorSaved: null, lastPickedElement: null }).catch(() => {});
});

for (const el of [followSelectorInput, followUrlFilterInput, followNextSelectorInput, followMaxLinksInput, followMaxPagesInput, followParseRulesInput]) {
  el.addEventListener('input', saveFollowFormState);
}
followAutoNextInput.addEventListener('change', saveFollowFormState);

document.getElementById('btn-clear-follow').addEventListener('click', () => {
  followSelectorInput.value = '';
  saveFollowFormState();
});

document.getElementById('btn-clear-parse-rules').addEventListener('click', () => {
  followParseRulesInput.value = '';
  saveFollowFormState();
});

function appendParseRule(picked) {
  const existing = followParseRulesInput.value.trim();
  const lines = existing ? existing.split('\n').filter(Boolean) : [];
  const existingNames = new Set(lines.map((l) => l.split(':')[0].trim()));

  let baseName = 'field';
  if (picked.tag === 'img') baseName = 'image';
  else if (/^h[1-3]$/.test(picked.tag)) baseName = 'title';
  else if (picked.tag === 'a') baseName = 'link';

  let fieldName = baseName;
  let idx = 1;
  while (existingNames.has(fieldName)) {
    idx++;
    fieldName = `${baseName}_${idx}`;
  }

  const expr = picked.suggestedExpr || picked.selector;
  lines.push(`${fieldName}: ${expr}`);
  followParseRulesInput.value = lines.join('\n');
  saveFollowFormState();
}

// Restore saved state & last picked selector on popup open
(async () => {
  try {
    const {
      lastPickedElement,
      scrapeSelectorSaved,
      followFormState,
      activeTabSaved,
      selectorModeSaved,
      lastScrapeDataSaved,
      lastFollowDataSaved,
    } = await storageGet([
      'lastPickedElement',
      'scrapeSelectorSaved',
      'followFormState',
      'activeTabSaved',
      'selectorModeSaved',
      'lastScrapeDataSaved',
      'lastFollowDataSaved',
    ]);

    if (selectorModeSaved) setSelectorMode(selectorModeSaved, false);
    if (scrapeSelectorSaved) cssSelectorInput.value = scrapeSelectorSaved;

    if (followFormState) {
      if (followFormState.selector !== undefined) followSelectorInput.value = followFormState.selector;
      if (followFormState.urlFilter !== undefined) followUrlFilterInput.value = followFormState.urlFilter;
      if (followFormState.nextSelector !== undefined) followNextSelectorInput.value = followFormState.nextSelector;
      if (followFormState.maxLinks !== undefined) followMaxLinksInput.value = followFormState.maxLinks;
      if (followFormState.maxPages !== undefined) followMaxPagesInput.value = followFormState.maxPages;
      if (followFormState.autoNext !== undefined) followAutoNextInput.checked = Boolean(followFormState.autoNext);
      if (followFormState.parseRules !== undefined) followParseRulesInput.value = followFormState.parseRules;
    }

    if (lastScrapeDataSaved) {
      lastScrapeData = lastScrapeDataSaved;
      enableExportButtons(true);
      const itemsLen = lastScrapeDataSaved.items?.length ?? 0;
      const tablesLen = lastScrapeDataSaved.tables?.length ?? 0;
      const jsonLen = lastScrapeDataSaved.hiddenJson?.length ?? 0;
      const linksLen = lastScrapeDataSaved.links?.length ?? 0;
      scrapeSummary.textContent = `Items: ${itemsLen} | Tables: ${tablesLen} | Hidden JSON: ${jsonLen} | Links: ${linksLen}`;
      scrapeOutput.textContent = JSON.stringify(lastScrapeDataSaved, null, 2);
    }

    if (lastFollowDataSaved) {
      lastFollowData = lastFollowDataSaved;
      const parsedLen = lastFollowDataSaved.items?.length ?? 0;
      document.getElementById('btn-follow-export-json').disabled = parsedLen === 0;
      document.getElementById('btn-follow-export-csv').disabled = parsedLen === 0;
      document.getElementById('btn-follow-export-ndjson').disabled = parsedLen === 0;
      followSummary.textContent = `Pages: ${lastFollowDataSaved.pagesVisited} | Followed: ${lastFollowDataSaved.linksFollowed} | Parsed: ${parsedLen}`;
      followOutput.textContent = JSON.stringify(lastFollowDataSaved, null, 2);
    }

    if (activeTabSaved && ['scrape', 'network', 'crawler', 'follow'].includes(activeTabSaved)) {
      switchTab(activeTabSaved);
    }

    if (lastPickedElement?.selector) {
      if (lastPickedElement.target === 'follow-selector') {
        followSelectorInput.value = lastPickedElement.selector;
        saveFollowFormState();
        storageSet({ lastPickedElement: null }).catch(() => {});
        switchTab('follow');
      } else if (lastPickedElement.target === 'follow-next-selector') {
        followNextSelectorInput.value = lastPickedElement.selector;
        saveFollowFormState();
        storageSet({ lastPickedElement: null }).catch(() => {});
        switchTab('follow');
      } else if (lastPickedElement.target === 'parse-rule') {
        appendParseRule(lastPickedElement);
        storageSet({ lastPickedElement: null }).catch(() => {});
        switchTab('follow');
      } else {
        cssSelectorInput.value = lastPickedElement.selector;
        storageSet({ scrapeSelectorSaved: lastPickedElement.selector, lastPickedElement: null }).catch(() => {});
        switchTab('scrape');
      }
    }

    const tab = await getActiveTab();
    if (tab?.url && /^https?:\/\//i.test(tab.url)) {
      document.getElementById('crawl-url').value = tab.url;
    }

    await refreshTemplatesDropdown();
  } catch {}
})();

// --- TEMPLATES (Save / Load / Delete) ---
const templateSelect = document.getElementById('template-select');
const templateNameInput = document.getElementById('template-name');

async function getTemplates() {
  const { afwTemplates = [] } = await storageGet(['afwTemplates']);
  return Array.isArray(afwTemplates) ? afwTemplates : [];
}

async function refreshTemplatesDropdown(selectedName = '') {
  const templates = await getTemplates();
  templateSelect.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = `-- Templates (${templates.length}) --`;
  templateSelect.appendChild(placeholder);

  for (const tpl of templates) {
    const opt = document.createElement('option');
    opt.value = tpl.name;
    opt.textContent = tpl.name;
    templateSelect.appendChild(opt);
  }
  if (selectedName && templates.some((t) => t.name === selectedName)) {
    templateSelect.value = selectedName;
  }
}

function collectCurrentSettings() {
  const activeBtn = document.querySelector('.tab.active');
  return {
    activeTab: activeBtn ? activeBtn.dataset.tab : 'scrape',
    selectorMode,
    scrape: {
      selector: cssSelectorInput.value,
      cleanUnicode: document.getElementById('opt-clean-unicode').checked,
      dismissCookies: document.getElementById('opt-dismiss-cookies').checked,
    },
    follow: {
      selector: followSelectorInput.value,
      urlFilter: followUrlFilterInput.value,
      nextSelector: followNextSelectorInput.value,
      maxLinks: followMaxLinksInput.value,
      maxPages: followMaxPagesInput.value,
      autoNext: followAutoNextInput.checked,
      parseRules: followParseRulesInput.value,
    },
    crawler: {
      maxPages: document.getElementById('crawl-max-pages').value,
      maxDepth: document.getElementById('crawl-max-depth').value,
      robots: document.getElementById('crawl-robots').checked,
      meta: document.getElementById('crawl-meta').checked,
      dedup: document.getElementById('crawl-dedup').checked,
    },
  };
}

function applyTemplateSettings(settings) {
  if (!settings) return;
  if (settings.selectorMode) {
    setSelectorMode(settings.selectorMode);
  }
  if (settings.scrape) {
    cssSelectorInput.value = settings.scrape.selector ?? '';
    document.getElementById('opt-clean-unicode').checked = settings.scrape.cleanUnicode !== false;
    document.getElementById('opt-dismiss-cookies').checked = settings.scrape.dismissCookies !== false;
    storageSet({ scrapeSelectorSaved: cssSelectorInput.value.trim() || null }).catch(() => {});
  }
  if (settings.follow) {
    followSelectorInput.value = settings.follow.selector ?? '';
    followUrlFilterInput.value = settings.follow.urlFilter ?? '';
    followNextSelectorInput.value = settings.follow.nextSelector ?? '';
    followMaxLinksInput.value = settings.follow.maxLinks ?? '25';
    followMaxPagesInput.value = settings.follow.maxPages ?? '5';
    followAutoNextInput.checked = Boolean(settings.follow.autoNext);
    followParseRulesInput.value = settings.follow.parseRules ?? '';
    saveFollowFormState();
  }
  if (settings.crawler) {
    if (settings.crawler.maxPages !== undefined) document.getElementById('crawl-max-pages').value = settings.crawler.maxPages;
    if (settings.crawler.maxDepth !== undefined) document.getElementById('crawl-max-depth').value = settings.crawler.maxDepth;
    if (settings.crawler.robots !== undefined) document.getElementById('crawl-robots').checked = Boolean(settings.crawler.robots);
    if (settings.crawler.meta !== undefined) document.getElementById('crawl-meta').checked = Boolean(settings.crawler.meta);
    if (settings.crawler.dedup !== undefined) document.getElementById('crawl-dedup').checked = Boolean(settings.crawler.dedup);
  }
  if (settings.activeTab && ['scrape', 'network', 'crawler', 'follow'].includes(settings.activeTab)) {
    switchTab(settings.activeTab);
  }
}

templateSelect.addEventListener('change', () => {
  if (templateSelect.value) {
    templateNameInput.value = templateSelect.value;
  }
});

document.getElementById('btn-save-template').addEventListener('click', async () => {
  const name = (templateNameInput.value || templateSelect.value || '').trim();
  if (!name) {
    setStatus('Enter template name', 'err');
    templateNameInput.focus();
    return;
  }
  const templates = await getTemplates();
  const next = templates.filter((t) => t.name !== name);
  next.push({
    name,
    updatedAt: Date.now(),
    settings: collectCurrentSettings(),
  });
  next.sort((a, b) => a.name.localeCompare(b.name));
  await storageSet({ afwTemplates: next });
  await refreshTemplatesDropdown(name);
  templateNameInput.value = name;
  setStatus(`Saved "${name}"`, 'ok');
});

document.getElementById('btn-load-template').addEventListener('click', async () => {
  const name = templateSelect.value;
  if (!name) {
    setStatus('Select a template', 'err');
    return;
  }
  const templates = await getTemplates();
  const found = templates.find((t) => t.name === name);
  if (!found) {
    setStatus('Template not found', 'err');
    return;
  }
  applyTemplateSettings(found.settings);
  setStatus(`Loaded "${name}"`, 'ok');
});

document.getElementById('btn-delete-template').addEventListener('click', async () => {
  const name = templateSelect.value;
  if (!name) {
    setStatus('Select a template', 'err');
    return;
  }
  const templates = await getTemplates();
  const next = templates.filter((t) => t.name !== name);
  await storageSet({ afwTemplates: next });
  templateNameInput.value = '';
  await refreshTemplatesDropdown();
  setStatus(`Deleted "${name}"`, 'ok');
});

function enableExportButtons(enabled) {
  document.getElementById('btn-export-json').disabled = !enabled;
  document.getElementById('btn-export-csv').disabled = !enabled;
  document.getElementById('btn-export-ndjson').disabled = !enabled;
}

async function launchPicker(target) {
  const tab = await getActiveTab();
  if (!tab) return;
  saveFollowFormState();
  try {
    await sendTabMessage(tab.id, { type: 'AFW_START_PICKER', target, selectorMode });
  } catch {
    // Content script might not be injected yet (e.g. tab opened before extension reload)
    if (ext.scripting?.executeScript) {
      await ext.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content/content.js'] });
      await sendTabMessage(tab.id, { type: 'AFW_START_PICKER', target, selectorMode });
    } else {
      throw new Error('Cannot inject picker into this page');
    }
  }
  setStatus('Picker Active', 'busy');
  window.close();
}

// --- TAB 1: SCRAPE ---
document.getElementById('btn-picker').addEventListener('click', () => launchPicker('scrape'));

document.getElementById('btn-scrape').addEventListener('click', async () => {
  setStatus('Scraping...', 'busy');
  try {
    const tab = await getActiveTab();
    const selector = document.getElementById('css-selector').value.trim() || null;
    const stripInvisible = document.getElementById('opt-clean-unicode').checked;
    const autoDismissCookies = document.getElementById('opt-dismiss-cookies').checked;
    const res = await sendTabMessage(tab.id, {
      type: 'AFW_SCRAPE_PAGE',
      options: { selector, stripInvisible, autoDismissCookies, selectorMode },
    });
    if (!res?.ok) throw new Error(res?.error || 'Scrape failed');
    lastScrapeData = res.data;
    storageSet({ lastScrapeDataSaved: res.data }).catch(() => {});
    enableExportButtons(true);
    scrapeSummary.textContent = `Items: ${res.data.items.length} | Tables: ${res.data.tables.length} | Hidden JSON: ${res.data.hiddenJson.length} | Links: ${res.data.links.length}`;
    scrapeOutput.textContent = JSON.stringify(res.data, null, 2);
    setStatus('Scraped', 'ok');
  } catch (err) {
    scrapeOutput.textContent = `Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

document.getElementById('btn-paging').addEventListener('click', async () => {
  setStatus('Paginating...', 'busy');
  try {
    const tab = await getActiveTab();
    const selector = document.getElementById('css-selector').value.trim() || null;
    const res = await sendTabMessage(tab.id, {
      type: 'AFW_STATIC_PAGING',
      options: { maxPages: 30, delayMs: 400, itemSelector: selector, selectorMode },
    });
    if (!res?.ok) throw new Error(res?.error || 'Pagination failed');
    lastScrapeData = res.data;
    storageSet({ lastScrapeDataSaved: res.data }).catch(() => {});
    enableExportButtons(true);
    scrapeSummary.textContent = `Pages: ${res.data.pagesVisited} | Items: ${res.data.items.length}`;
    scrapeOutput.textContent = JSON.stringify(res.data, null, 2);
    setStatus('Done', 'ok');
  } catch (err) {
    scrapeOutput.textContent = `Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

document.getElementById('btn-scroll').addEventListener('click', async () => {
  setStatus('Scrolling...', 'busy');
  try {
    const tab = await getActiveTab();
    const selector = document.getElementById('css-selector').value.trim() || null;
    const res = await sendTabMessage(tab.id, {
      type: 'AFW_ENDLESS_SCROLL',
      options: { maxScrolls: 15, delayMs: 700, itemSelector: selector, selectorMode },
    });
    if (!res?.ok) throw new Error(res?.error || 'Scroll failed');
    lastScrapeData = res.data;
    storageSet({ lastScrapeDataSaved: res.data }).catch(() => {});
    enableExportButtons(true);
    scrapeSummary.textContent = `Scrolls: ${res.data.scrollsPerformed} | Items: ${res.data.items.length}`;
    scrapeOutput.textContent = JSON.stringify(res.data, null, 2);
    setStatus('Done', 'ok');
  } catch (err) {
    scrapeOutput.textContent = `Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

document.getElementById('btn-load-more').addEventListener('click', async () => {
  setStatus('Loading More...', 'busy');
  try {
    const tab = await getActiveTab();
    const selector = document.getElementById('css-selector').value.trim() || null;
    const res = await sendTabMessage(tab.id, {
      type: 'AFW_LOAD_MORE',
      options: { maxClicks: 15, delayMs: 650, itemSelector: selector, selectorMode },
    });
    if (!res?.ok) throw new Error(res?.error || 'Load More failed');
    lastScrapeData = res.data;
    storageSet({ lastScrapeDataSaved: res.data }).catch(() => {});
    enableExportButtons(true);
    scrapeSummary.textContent = `Clicks: ${res.data.clicksPerformed} | Items: ${res.data.items.length}`;
    scrapeOutput.textContent = JSON.stringify(res.data, null, 2);
    setStatus('Done', 'ok');
  } catch (err) {
    scrapeOutput.textContent = `Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

// Full-Page Stitched Screenshot
document.getElementById('btn-screenshot').addEventListener('click', async () => {
  setStatus('Capturing...', 'busy');
  try {
    const tab = await getActiveTab();
    const res = await sendRuntimeMessage({ type: 'AFW_CAPTURE_FULL_SCREENSHOT', tabId: tab.id });
    if (!res?.ok) throw new Error(res?.error || 'Screenshot failed');
    const { bands, totalHeight, viewportWidth, dpr } = res.data;

    const canvas = document.getElementById('screenshot-canvas');
    canvas.width = Math.round(viewportWidth * dpr);
    canvas.height = Math.round(totalHeight * dpr);
    const ctx = canvas.getContext('2d');

    for (const band of bands) {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = band.dataUrl;
      });
      const cropTop = Math.round(band.overlapCssPx * dpr);
      const destY = Math.round((band.actualY + band.overlapCssPx) * dpr);
      const drawHeight = img.height - cropTop;
      if (drawHeight > 0) {
        ctx.drawImage(img, 0, cropTop, img.width, drawHeight, 0, destY, img.width, drawHeight);
      }
    }

    const stitchedUrl = canvas.toDataURL('image/png');
    document.getElementById('btn-download-png').href = stitchedUrl;
    document.getElementById('screenshot-preview-wrap').classList.remove('hidden');
    scrapeSummary.textContent = `Captured ${bands.length} bands (${canvas.width}x${canvas.height}px)`;
    setStatus('Captured', 'ok');
  } catch (err) {
    scrapeOutput.textContent = `Screenshot Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

async function downloadExportFile(format, data, baseFilename) {
  let content = '';
  let mime = 'application/json;charset=utf-8';
  let extName = 'json';

  if (format === 'csv') {
    content = toCsv(data);
    mime = 'text/csv;charset=utf-8';
    extName = 'csv';
  } else if (format === 'ndjson') {
    content = toNdjson(data);
    mime = 'application/x-ndjson;charset=utf-8';
    extName = 'ndjson';
  } else {
    content = toPrettyJson(data);
  }

  const filename = `${baseFilename}.${extName}`;
  const blob = new Blob([content], { type: mime });
  const blobUrl = URL.createObjectURL(blob);

  try {
    if (ext.downloads?.download) {
      await ext.downloads.download({
        url: blobUrl,
        filename,
        saveAs: false,
      });
    } else {
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setStatus(`Exported ${extName.toUpperCase()}`, 'ok');
  } catch (err) {
    // Fallback to anchor download if downloads API fails
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setStatus(`Exported ${extName.toUpperCase()}`, 'ok');
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
  }
}

// Exporters
for (const fmt of ['json', 'csv', 'ndjson']) {
  document.getElementById(`btn-export-${fmt}`).addEventListener('click', async () => {
    if (!lastScrapeData) return;
    const records = Array.isArray(lastScrapeData.items) && lastScrapeData.items.length > 0
      ? lastScrapeData.items
      : lastScrapeData;
    await downloadExportFile(fmt, records, `afw-scrape-${Date.now()}`);
  });
}

// --- TAB 2: NETWORK & AUTH ---
document.getElementById('btn-refresh-network').addEventListener('click', async () => {
  setStatus('Loading...', 'busy');
  try {
    const tab = await getActiveTab();
    const [netRes, storageRes] = await Promise.all([
      sendTabMessage(tab.id, { type: 'AFW_GET_NETWORK' }),
      sendTabMessage(tab.id, { type: 'AFW_GET_STORAGE' }),
    ]);
    networkOutput.textContent = JSON.stringify({
      capturedRequests: netRes?.data || [],
      localStorage: storageRes?.data || {},
    }, null, 2);
    setStatus('Updated', 'ok');
  } catch (err) {
    networkOutput.textContent = `Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

document.getElementById('btn-clear-block-cookies').addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab?.url) return;
  const res = await sendRuntimeMessage({ type: 'AFW_CLEAR_BLOCK_COOKIES', url: tab.url });
  networkOutput.textContent = JSON.stringify(res.data, null, 2);
  setStatus(`Cleared ${res.data?.removed || 0}`, 'ok');
});

document.getElementById('btn-dismiss-cookies').addEventListener('click', async () => {
  const tab = await getActiveTab();
  const res = await sendTabMessage(tab.id, { type: 'AFW_DISMISS_COOKIES' });
  networkOutput.textContent = JSON.stringify(res.data, null, 2);
  setStatus('Dismissed', 'ok');
});

document.getElementById('btn-storage-merge').addEventListener('click', async () => {
  const tab = await getActiveTab();
  const storageRes = await sendTabMessage(tab.id, { type: 'AFW_GET_STORAGE' });
  const origin = new URL(tab.url).origin;
  const mergeRes = await sendRuntimeMessage({
    type: 'AFW_STORAGE_MERGE',
    origin,
    observedState: storageRes?.data || {},
  });
  networkOutput.textContent = JSON.stringify(mergeRes.data, null, 2);
  setStatus('Merged', 'ok');
});

document.getElementById('btn-fill-login').addEventListener('click', async () => {
  const tab = await getActiveTab();
  const username = document.getElementById('login-user').value;
  const password = document.getElementById('login-pass').value;
  const res = await sendTabMessage(tab.id, {
    type: 'AFW_FILL_LOGIN',
    credentials: { username, password, submit: true },
  });
  networkOutput.textContent = JSON.stringify(res, null, 2);
  setStatus(res?.ok ? 'Submitted' : 'Failed', res?.ok ? 'ok' : 'err');
});

document.getElementById('btn-fill-scrape').addEventListener('click', async () => {
  setStatus('Logging in & Scraping...', 'busy');
  try {
    const tab = await getActiveTab();
    const username = document.getElementById('login-user').value;
    const password = document.getElementById('login-pass').value;
    const selector = document.getElementById('css-selector').value.trim() || null;
    const stripInvisible = document.getElementById('opt-clean-unicode').checked;
    const autoDismissCookies = document.getElementById('opt-dismiss-cookies').checked;

    const res = await sendRuntimeMessage({
      type: 'AFW_LOGIN_AND_SCRAPE',
      tabId: tab.id,
      credentials: { username, password, submit: true },
      scrapeOptions: { selector, stripInvisible, autoDismissCookies, includeIframes: true, selectorMode },
    });
    if (!res?.ok) throw new Error(res?.error || 'Login & Scrape failed');

    lastScrapeData = res.data;
    enableExportButtons(true);
    scrapeSummary.textContent = `Items: ${res.data.items.length} | Tables: ${res.data.tables.length} | Hidden JSON: ${res.data.hiddenJson.length} | Links: ${res.data.links.length}`;
    scrapeOutput.textContent = JSON.stringify(res.data, null, 2);
    networkOutput.textContent = JSON.stringify({ login: res.loginResult, scrapedUrl: res.data.url, items: res.data.items.length, tables: res.data.tables.length }, null, 2);
    switchTab('scrape');
    setStatus('Scraped Inside', 'ok');
  } catch (err) {
    networkOutput.textContent = `Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

// --- TAB 3: CRAWLER ---
document.getElementById('btn-use-current-url').addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (tab?.url) document.getElementById('crawl-url').value = tab.url;
});

ext.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'AFW_CRAWL_PROGRESS') {
    const p = msg.payload;
    crawlerOutput.textContent = `Crawling... Crawled: ${p.crawled} | Queued: ${p.queued} | Skipped: ${p.skipped}\nLast: ${p.lastPage.url} [${p.lastPage.status}]`;
  } else if (msg?.type === 'AFW_FOLLOW_PROGRESS') {
    const p = msg.payload;
    followOutput.textContent = `Following & Parsing... Parsed: ${p.parsed} / ${p.totalQueued} | Pages: ${p.pagesVisited}\nLast: ${p.lastUrl}`;
  }
});

document.getElementById('btn-start-crawl').addEventListener('click', async () => {
  const startUrl = document.getElementById('crawl-url').value.trim();
  if (!startUrl) return;
  setStatus('Crawling...', 'busy');
  try {
    const res = await sendRuntimeMessage({
      type: 'AFW_START_CRAWL',
      startUrl,
      options: {
        maxPages: parseInt(document.getElementById('crawl-max-pages').value, 10) || 15,
        maxDepth: parseInt(document.getElementById('crawl-max-depth').value, 10) || 2,
        respectRobotsTxt: document.getElementById('crawl-robots').checked,
        respectCrawlDelay: document.getElementById('crawl-robots').checked,
        respectMetaRobots: document.getElementById('crawl-meta').checked,
        deduplicateContent: document.getElementById('crawl-dedup').checked,
      },
    });
    if (!res?.ok) throw new Error(res?.error || 'Crawl failed');
    lastCrawlData = res.data;
    document.getElementById('btn-export-crawl').disabled = false;
    crawlerOutput.textContent = JSON.stringify(res.data, null, 2);
    setStatus(`Crawled ${res.data.pagesCrawled}`, 'ok');
  } catch (err) {
    crawlerOutput.textContent = `Crawl Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

document.getElementById('btn-stop-crawl').addEventListener('click', async () => {
  await sendRuntimeMessage({ type: 'AFW_STOP_CRAWL' });
  setStatus('Stopped', 'idle');
});

document.getElementById('btn-load-sitemap').addEventListener('click', async () => {
  const url = document.getElementById('crawl-url').value.trim();
  if (!url) return;
  setStatus('Loading Sitemap...', 'busy');
  const sitemapUrl = /sitemap/i.test(url) ? url : `${new URL(url).origin}/sitemap.xml`;
  const res = await sendRuntimeMessage({ type: 'AFW_LOAD_SITEMAP', url: sitemapUrl, options: { maxUrls: 200 } });
  crawlerOutput.textContent = JSON.stringify(res.data || res.error, null, 2);
  setStatus(res.ok ? `Found ${res.data.urls.length}` : 'Error', res.ok ? 'ok' : 'err');
});

document.getElementById('btn-export-crawl').addEventListener('click', async () => {
  if (!lastCrawlData) return;
  await downloadExportFile('json', lastCrawlData, `afw-crawl-${Date.now()}`);
});

// --- TAB 4: FOLLOW & PARSE (Scrapy-style) ---
document.getElementById('btn-pick-follow').addEventListener('click', () => launchPicker('follow-selector'));
document.getElementById('btn-pick-next').addEventListener('click', () => launchPicker('follow-next-selector'));
document.getElementById('btn-pick-parse-rule').addEventListener('click', () => launchPicker('parse-rule'));

function enableFollowExportButtons(enabled) {
  document.getElementById('btn-follow-export-json').disabled = !enabled;
  document.getElementById('btn-follow-export-csv').disabled = !enabled;
  document.getElementById('btn-follow-export-ndjson').disabled = !enabled;
}

document.getElementById('btn-follow-parse').addEventListener('click', async () => {
  setStatus('Following...', 'busy');
  enableFollowExportButtons(false);
  try {
    const tab = await getActiveTab();
    const followSelector = document.getElementById('follow-selector').value.trim() || null;
    const urlFilter = document.getElementById('follow-url-filter').value.trim() || null;
    const nextSelector = document.getElementById('follow-next-selector').value.trim() || null;
    const autoNext = document.getElementById('follow-auto-next').checked;
    const maxLinks = parseInt(document.getElementById('follow-max-links').value, 10) || 25;
    const maxPages = parseInt(document.getElementById('follow-max-pages').value, 10) || 5;
    const parseRules = document.getElementById('follow-parse-rules').value.trim();
    const stripInvisible = document.getElementById('opt-clean-unicode').checked;

    const res = await sendTabMessage(tab.id, {
      type: 'AFW_FOLLOW_AND_PARSE',
      options: {
        followSelector,
        urlFilter,
        nextSelector,
        autoNext,
        maxLinks,
        maxPages,
        parseRules,
        stripInvisible,
        selectorMode,
        delayMs: 250,
      },
    });
    if (!res?.ok) throw new Error(res?.error || 'Follow & Parse failed');
    lastFollowData = res.data;
    storageSet({ lastFollowDataSaved: res.data }).catch(() => {});
    enableFollowExportButtons(res.data.items.length > 0);
    followSummary.textContent = `Pages: ${res.data.pagesVisited} | Followed: ${res.data.linksFollowed} | Parsed: ${res.data.items.length}`;
    followOutput.textContent = JSON.stringify(res.data, null, 2);
    setStatus(`Parsed ${res.data.items.length}`, 'ok');
  } catch (err) {
    followOutput.textContent = `Error: ${err.message}`;
    setStatus('Error', 'err');
  }
});

document.getElementById('btn-stop-follow').addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (tab) await sendTabMessage(tab.id, { type: 'AFW_STOP_FOLLOW' });
  setStatus('Stopped', 'idle');
});

for (const fmt of ['json', 'csv', 'ndjson']) {
  document.getElementById(`btn-follow-export-${fmt}`).addEventListener('click', async () => {
    if (!lastFollowData || !Array.isArray(lastFollowData.items)) return;
    await downloadExportFile(fmt, lastFollowData.items, `afw-follow-parse-${Date.now()}`);
  });
}
