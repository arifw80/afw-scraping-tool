/**
 * AFW Scraping Tool - Background Service Worker (Chrome MV3 & Firefox MV3).
 * Coordinates:
 * - Full-page long screenshot capture (multi-band scroll + captureVisibleTab)
 * - Polite crawler execution (AFWCrawler)
 * - Persistent block cookie cleaner
 * - File download with recovered non-UTF-8 Content-Disposition filenames
 * - Storage safe-merge session manager (500KB cap + delete propagation)
 * - Built-in web-scraping.dev diagnostic test runner
 * - Recipe & dataset persistence
 */

import { ext, sendTabMessage, storageGet, storageSet } from '../shared/browser-api.js';
import { AFWCrawler, resilientFetch } from '../core/crawler.js';
import { StorageSessionManager } from '../core/storage-manager.js';
import { OriginAwareCache } from '../core/cache-policy.js';
import { parseRobotsTxt, evaluateRobots } from '../core/robots.js';
import { fetchAndExpandSitemap } from '../core/sitemap.js';
import { toCsv, toNdjson, toPrettyJson } from '../core/exporter.js';

const storageManager = new StorageSessionManager();
const originCache = new OriginAwareCache();
let activeCrawler = null;
const networkLogByTab = new Map();

/**
 * Capture a full-page screenshot in non-overlapping bands.
 * Returns array of { dataUrl, y, viewportHeight, cropTopPx, totalHeight, viewportWidth, dpr }
 * so the UI canvas can stitch them seamlessly with zero duplicated or missing bands.
 */
async function captureFullPageBands(tabId) {
  const initial = await sendTabMessage(tabId, { type: 'AFW_SCROLL_TO', y: 0 });
  if (!initial || !initial.ok) throw new Error('Could not communicate with page for screenshot');

  const { scrollHeight, viewportHeight, viewportWidth, dpr } = initial;
  const bands = [];
  let y = 0;
  let guard = 0;

  while (y < scrollHeight && guard < 60) {
    guard++;
    const scrolled = await sendTabMessage(tabId, { type: 'AFW_SCROLL_TO', y });
    const actualY = scrolled.scrollY;
    // Slight delay to respect captureVisibleTab rate limits
    let dataUrl = null;
    for (let attempt = 0; attempt < 5 && !dataUrl; attempt++) {
      // captureVisibleTab is rate limited (~2 calls/sec); space calls out and retry on quota errors.
      await new Promise((r) => setTimeout(r, 650 + attempt * 400));
      try {
        dataUrl = await ext.tabs.captureVisibleTab(null, { format: 'png' });
      } catch (err) {
        if (!/quota|MAX_CAPTURE/i.test(String(err.message || err)) || attempt === 4) throw err;
      }
    }

    const prevEnd = bands.length > 0 ? bands[bands.length - 1].actualY + viewportHeight : 0;
    const overlapCssPx = Math.max(0, prevEnd - actualY);

    bands.push({
      dataUrl,
      requestedY: y,
      actualY,
      overlapCssPx,
      viewportHeight,
      viewportWidth,
      dpr,
    });

    if (actualY + viewportHeight >= scrollHeight) break;
    y = actualY + viewportHeight;
  }

  // Restore scroll to top
  await sendTabMessage(tabId, { type: 'AFW_SCROLL_TO', y: 0 });

  return {
    totalHeight: scrollHeight,
    viewportWidth,
    viewportHeight,
    dpr,
    bandCount: bands.length,
    bands,
  };
}

/**
 * Clear persistent block cookies (or all cookies) for a URL/origin.
 */
async function clearBlockCookies(url) {
  if (!ext.cookies) return { removed: 0, cookies: [] };
  const cookies = await ext.cookies.getAll({ url });
  const removed = [];
  for (const c of cookies) {
    if (/block|ban|challenge|cf_|consent/i.test(c.name) || /blocked|true/i.test(c.value)) {
      const protocol = c.secure ? 'https:' : 'http:';
      const domain = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
      await ext.cookies.remove({
        url: `${protocol}//${domain}${c.path}`,
        name: c.name,
      });
      removed.push(c.name);
    }
  }
  return { removed: removed.length, cookies: removed };
}

/**
 * Fill login credentials (including cross-origin iframes via scripting.executeScript fallback),
 * wait for navigation or SPA/iframe settle, and scrape the resulting authenticated page.
 */
async function fillLoginAllFrames(tabId, credentials) {
  const topRes = await sendTabMessage(tabId, {
    type: 'AFW_FILL_LOGIN',
    credentials,
  }).catch(() => null);

  if (topRes?.ok) return topRes;

  // Fallback: try all frames (handles cross-origin login iframes)
  if (ext.scripting?.executeScript) {
    const results = await ext.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (creds) => {
        const passInput = document.querySelector('input[type="password"]');
        if (!passInput) return { ok: false };
        const formScope = passInput.form || document;
        const userSelector = 'input[name*="user" i], input[name*="email" i], input[id*="user" i], input[id*="email" i], input[type="email"], input[type="text"]';
        const userInput = formScope.querySelector(userSelector) || document.querySelector(userSelector);
        if (!userInput) return { ok: false };

        const setNativeVal = (el, val) => {
          el.focus?.();
          const proto = Object.getPrototypeOf(el);
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc?.set) desc.set.call(el, val);
          else el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.blur?.();
        };

        setNativeVal(userInput, creds.username || '');
        setNativeVal(passInput, creds.password || '');

        if (creds.submit !== false) {
          const form = passInput.form || userInput.form;
          const submitBtn = form
            ? (form.querySelector('button[type="submit"], input[type="submit"], button:not([type="button"])')
              || [...form.querySelectorAll('button, input[type="button"]')].find((b) => /log\s*in|sign\s*in|submit|masuk/i.test(b.innerText || b.value || '')))
            : (document.querySelector('button[type="submit"], input[type="submit"]')
              || [...document.querySelectorAll('button')].find((b) => /log\s*in|sign\s*in|submit|masuk/i.test(b.innerText || '')));
          if (submitBtn) submitBtn.click();
          else form?.submit();
        }
        return { ok: true, filledInIframe: window !== window.top, frameUrl: location.href };
      },
      args: [credentials],
    });
    const hit = results.find((r) => r.result?.ok);
    if (hit) return hit.result;
  }

  return topRes || { ok: false, error: 'No login form found in page or frames' };
}

function createNavigationWatcher(tabId, initialUrl, timeoutMs = 10000) {
  let settled = false;
  let sawLoading = false;
  let resolveFn;
  let maxTimer;
  let noNavTimer;

  const promise = new Promise((resolve) => {
    resolveFn = resolve;
  });

  const finish = (reason) => {
    if (settled) return;
    settled = true;
    ext.tabs.onUpdated.removeListener(onUpdated);
    clearTimeout(maxTimer);
    clearTimeout(noNavTimer);
    setTimeout(() => resolveFn(reason), 450);
  };

  const onUpdated = (updatedId, changeInfo, tab) => {
    if (updatedId !== tabId) return;
    if (changeInfo.status === 'loading' || (changeInfo.url && changeInfo.url !== initialUrl)) {
      sawLoading = true;
      clearTimeout(noNavTimer);
    } else if (changeInfo.status === 'complete' && (sawLoading || (tab?.url && tab.url !== initialUrl))) {
      finish('navigation_complete');
    }
  };

  ext.tabs.onUpdated.addListener(onUpdated);

  return {
    async wait() {
      try {
        const currentTab = await ext.tabs.get(tabId);
        if (currentTab?.status === 'loading' || (currentTab?.url && currentTab.url !== initialUrl)) {
          sawLoading = true;
        }
      } catch {}

      if (!sawLoading) {
        noNavTimer = setTimeout(async () => {
          try {
            const t = await ext.tabs.get(tabId);
            if (t?.status === 'loading') {
              sawLoading = true;
              return;
            }
          } catch {}
          if (!sawLoading) finish('spa_or_iframe_settle');
        }, 1500);
      }
      maxTimer = setTimeout(() => finish('timeout_settle'), timeoutMs);
      return promise;
    },
    cancel() {
      if (!settled) {
        settled = true;
        ext.tabs.onUpdated.removeListener(onUpdated);
        clearTimeout(maxTimer);
        clearTimeout(noNavTimer);
      }
    },
  };
}

async function waitForContentReady(tabId, attempts = 20) {
  for (let i = 0; i < attempts; i++) {
    try {
      const tab = await ext.tabs.get(tabId);
      if (tab?.status === 'complete') {
        const ping = await sendTabMessage(tabId, { type: 'AFW_PING' });
        if (ping?.ok) return true;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function loginAndScrape({ tabId, credentials, scrapeOptions = {} }) {
  if (scrapeOptions.autoDismissCookies) {
    await sendTabMessage(tabId, { type: 'AFW_DISMISS_COOKIES' }).catch(() => {});
  }

  const initialTab = await ext.tabs.get(tabId).catch(() => null);
  const navWatcher = createNavigationWatcher(tabId, initialTab?.url || '');

  const loginResult = await fillLoginAllFrames(tabId, credentials);
  if (!loginResult?.ok) {
    navWatcher.cancel();
    throw new Error(loginResult?.error || 'Login form not found');
  }

  await navWatcher.wait();
  await waitForContentReady(tabId);

  const scrapeRes = await sendTabMessage(tabId, {
    type: 'AFW_SCRAPE_PAGE',
    options: { includeIframes: true, ...scrapeOptions },
  });
  if (!scrapeRes?.ok) {
    throw new Error(scrapeRes?.error || 'Failed to scrape after login');
  }

  return { loginResult, data: scrapeRes.data };
}

// --- Background Message Router ---
ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  (async () => {
    try {
      switch (msg.type) {
        case 'AFW_NETWORK_EVENT': {
          const tabId = sender?.tab?.id;
          if (tabId !== undefined) {
            if (!networkLogByTab.has(tabId)) networkLogByTab.set(tabId, []);
            const arr = networkLogByTab.get(tabId);
            arr.push(msg.payload);
            if (arr.length > 200) arr.shift();
          }
          sendResponse({ ok: true });
          break;
        }

        case 'AFW_GET_TAB_NETWORK': {
          sendResponse({ ok: true, data: networkLogByTab.get(msg.tabId) || [] });
          break;
        }

        case 'AFW_CAPTURE_FULL_SCREENSHOT': {
          const result = await captureFullPageBands(msg.tabId);
          sendResponse({ ok: true, data: result });
          break;
        }

        case 'AFW_CLEAR_BLOCK_COOKIES': {
          const result = await clearBlockCookies(msg.url);
          sendResponse({ ok: true, data: result });
          break;
        }

        case 'AFW_STORAGE_MERGE': {
          const res = storageManager.merge(msg.origin, msg.observedState, msg.seededKeys);
          sendResponse({ ok: true, data: res });
          break;
        }

        case 'AFW_START_CRAWL': {
          if (activeCrawler) activeCrawler.stop();
          activeCrawler = new AFWCrawler({
            ...(msg.options || {}),
            onProgress: (progress) => {
              ext.runtime.sendMessage({ type: 'AFW_CRAWL_PROGRESS', payload: progress }).catch?.(() => {});
            },
          });
          const crawlResult = await activeCrawler.crawl(msg.startUrl);
          await storageSet({ lastCrawlResult: crawlResult });
          sendResponse({ ok: true, data: crawlResult });
          break;
        }

        case 'AFW_STOP_CRAWL': {
          if (activeCrawler) activeCrawler.stop();
          sendResponse({ ok: true });
          break;
        }

        case 'AFW_LOAD_SITEMAP': {
          const sm = await fetchAndExpandSitemap(msg.url, msg.options || {});
          sendResponse({ ok: true, data: sm });
          break;
        }

        case 'AFW_FETCH_RESILIENT': {
          const res = await resilientFetch(msg.url, msg.options || {});
          // Don't serialize huge Uint8Array over message bus
          const { bytes, ...safeRes } = res;
          sendResponse({ ok: true, data: safeRes });
          break;
        }

        case 'AFW_LOGIN_AND_SCRAPE': {
          const out = await loginAndScrape(msg);
          sendResponse({ ok: true, ...out });
          break;
        }

        case 'AFW_EXPORT_FILE': {
          const { format = 'json', data, filename = 'afw-scrape-export' } = msg;
          let content = '';
          let mime = 'application/json';
          let extName = 'json';

          if (format === 'csv') {
            content = toCsv(data);
            mime = 'text/csv';
            extName = 'csv';
          } else if (format === 'ndjson') {
            content = toNdjson(data);
            mime = 'application/x-ndjson';
            extName = 'ndjson';
          } else {
            content = toPrettyJson(data);
          }

          const dataUrl = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
          const downloadId = await ext.downloads.download({
            url: dataUrl,
            filename: `${filename}.${extName}`,
            saveAs: false,
          });
          sendResponse({ ok: true, downloadId });
          break;
        }

        case 'AFW_SAVE_RECIPE': {
          const { recipes = [] } = await storageGet(['recipes']);
          const updated = recipes.filter((r) => r.name !== msg.recipe.name);
          updated.push({ ...msg.recipe, updatedAt: Date.now() });
          await storageSet({ recipes: updated });
          sendResponse({ ok: true, recipes: updated });
          break;
        }

        case 'AFW_GET_RECIPES': {
          const { recipes = [] } = await storageGet(['recipes']);
          sendResponse({ ok: true, recipes });
          break;
        }

        case 'AFW_ELEMENT_PICKED': {
          await storageSet({ lastPickedElement: msg.payload });
          sendResponse({ ok: true });
          break;
        }

        default:
          sendResponse({ ok: false, error: `Unhandled message: ${msg.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err.message || err) });
    }
  })();

  return true;
});

// Clean up tab network logs on tab close
if (ext.tabs && ext.tabs.onRemoved) {
  ext.tabs.onRemoved.addListener((tabId) => {
    networkLogByTab.delete(tabId);
  });
}
