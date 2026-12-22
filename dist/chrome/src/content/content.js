/**
 * AFW Scraping Tool - Universal Content Script (Chrome + Firefox MV3).
 * Capabilities:
 * - Visual Element Picker (point-and-click CSS selector generator + similar-elements detector)
 * - Universal Structured Extraction (tables, vertical key-value tables, product cards, custom CSS recipes)
 * - Hidden Web Data extraction (<script type="application/json">, JSON-LD, hydration data)
 * - Pagination automation: Static Paging, Endless Scroll, Endless "Load More" Button
 * - Cookie & Consent Popup Auto-Dismisser
 * - Login & Iframe Login inspector/helper
 * - AI Content Obfuscation cleaner (strips invisible Unicode on extracted DOM text)
 * - LocalStorage & SessionStorage snapshot / safe-merge helper
 * - Forced New Tab link extractor (target="_blank", window.open, onclick)
 * - Full-Page Screenshot scroll coordinator
 */
(function () {
  if (window.__AFW_CONTENT_INSTALLED__) return;
  window.__AFW_CONTENT_INSTALLED__ = true;

  const ext = typeof globalThis.browser !== 'undefined' && globalThis.browser.runtime
    ? globalThis.browser
    : globalThis.chrome;

  const INVISIBLE_UNICODE_REGEX = /[\p{Cf}\p{Cs}\p{Co}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

  const state = {
    networkCaptures: [],
    forcedNewTabs: [],
    pickerActive: false,
    pickerOverlay: null,
    pickedSelectors: [],
    webMcpTools: null,
    followAborted: false,
  };

  // Inject MAIN-world page interceptor (works on both Chrome and Firefox)
  function injectPageInterceptor() {
    try {
      const script = document.createElement('script');
      script.src = ext.runtime.getURL('src/content/page-interceptor.js');
      script.async = false;
      (document.head || document.documentElement).appendChild(script);
      script.onload = () => script.remove();
    } catch {
      // fallback if CSP blocks inline/script injection
    }
  }
  injectPageInterceptor();

  // Listen for MAIN-world interceptor messages
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || !event.data.__afw) return;
    const { type, payload, ts } = event.data;
    if (type === 'NETWORK_CAPTURE') {
      state.networkCaptures.push({ ...payload, ts });
      if (state.networkCaptures.length > 200) state.networkCaptures.shift();
      ext.runtime.sendMessage({ type: 'AFW_NETWORK_EVENT', payload: { ...payload, ts, pageUrl: location.href } }).catch?.(() => {});
    } else if (type === 'FORCED_NEW_TAB') {
      state.forcedNewTabs.push({ ...payload, ts });
    } else if (type === 'WEBMCP_TOOLS') {
      state.webMcpTools = payload;
    }
  });

  function cleanText(str, stripInvisible = true) {
    if (!str) return '';
    let out = String(str);
    if (stripInvisible) {
      out = out.replace(INVISIBLE_UNICODE_REGEX, '');
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // --- Universal CSS / XPath Query Helpers ---
  function queryAll(root, selector, selectorMode = 'css') {
    if (!root || !selector) return [];
    const doc = root.nodeType === 9 ? root : (root.ownerDocument || document);
    try {
      if (selectorMode === 'xpath') {
        const snap = doc.evaluate(selector, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        const out = [];
        for (let i = 0; i < snap.snapshotLength; i++) {
          const item = snap.snapshotItem(i);
          if (item) out.push(item);
        }
        return out;
      }
      return [...root.querySelectorAll(selector)];
    } catch {
      return [];
    }
  }

  function queryOne(root, selector, selectorMode = 'css') {
    if (!root || !selector) return null;
    const doc = root.nodeType === 9 ? root : (root.ownerDocument || document);
    try {
      if (selectorMode === 'xpath') {
        return doc.evaluate(selector, root, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue || null;
      }
      return root.querySelector(selector);
    } catch {
      return null;
    }
  }

  // --- Visual Element Picker ---
  function buildSmartSelector(el) {
    if (!el || el === document.body || el === document.documentElement) return 'body';
    if (el.id && !/^\d/.test(el.id)) {
      return `#${CSS.escape(el.id)}`;
    }
    const tag = el.tagName.toLowerCase();
    const classes = [...el.classList].filter((c) => c && !c.startsWith('afw-') && c.length < 40).slice(0, 3);
    if (classes.length > 0) {
      const clsSel = `${tag}.${classes.map((c) => CSS.escape(c)).join('.')}`;
      return clsSel;
    }
    const parent = el.parentElement;
    if (parent) {
      const parentSel = buildSmartSelector(parent);
      return `${parentSel} > ${tag}`;
    }
    return tag;
  }

  function buildSmartXPath(el) {
    if (!el || el === document.body || el === document.documentElement) return '/html/body';
    if (el.id && !/^\d/.test(el.id)) {
      return `//*[@id="${el.id.replace(/"/g, '\\"')}"]`;
    }
    const tag = el.tagName.toLowerCase();
    const classes = [...el.classList].filter((c) => c && !c.startsWith('afw-') && c.length < 40).slice(0, 2);
    if (classes.length > 0) {
      const conds = classes.map((c) => `contains(concat(" ",normalize-space(@class)," ")," ${c.replace(/"/g, '')} ")`).join(' and ');
      const candidate = `//${tag}[${conds}]`;
      if (queryAll(document, candidate, 'xpath').length >= 1) {
        return candidate;
      }
    }
    const parts = [];
    let curr = el;
    while (curr && curr.nodeType === 1 && curr !== document.documentElement) {
      if (curr.id && !/^\d/.test(curr.id)) {
        parts.unshift(`//*[@id="${curr.id.replace(/"/g, '\\"')}"]`);
        return parts.join('/');
      }
      const currTag = curr.tagName.toLowerCase();
      let idx = 1;
      let sib = curr.previousElementSibling;
      while (sib) {
        if (sib.tagName.toLowerCase() === currTag) idx++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(`${currTag}[${idx}]`);
      curr = curr.parentElement;
    }
    return `/${parts.join('/')}`;
  }

  function startPicker(targetField = 'scrape', selectorMode = 'css') {
    if (state.pickerActive) stopPicker();
    state.pickerActive = true;
    state.pickerTarget = targetField;
    state.pickerMode = selectorMode === 'xpath' ? 'xpath' : 'css';

    const overlay = document.createElement('div');
    overlay.id = 'afw-picker-overlay';
    Object.assign(overlay.style, {
      position: 'fixed',
      pointerEvents: 'none',
      border: '2px solid #10b981',
      background: 'rgba(16, 185, 129, 0.16)',
      zIndex: '2147483647',
      borderRadius: '4px',
      transition: 'all 0.05s ease',
      display: 'none',
    });

    const badge = document.createElement('div');
    Object.assign(badge.style, {
      position: 'fixed',
      bottom: '16px',
      right: '16px',
      background: '#0f172a',
      color: '#ecfdf5',
      border: '1px solid #10b981',
      padding: '10px 14px',
      borderRadius: '8px',
      fontFamily: 'system-ui, sans-serif',
      fontSize: '12px',
      zIndex: '2147483647',
      boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
    });
    badge.textContent = `AFW Picker [${state.pickerMode.toUpperCase()}] — Click any element (ESC to exit)`;

    document.documentElement.appendChild(overlay);
    document.documentElement.appendChild(badge);
    state.pickerOverlay = { overlay, badge };

    const onMove = (e) => {
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (!target || target === overlay || target === badge) return;
      const rect = target.getBoundingClientRect();
      overlay.style.display = 'block';
      overlay.style.top = `${rect.top}px`;
      overlay.style.left = `${rect.left}px`;
      overlay.style.width = `${rect.width}px`;
      overlay.style.height = `${rect.height}px`;
      const sel = state.pickerMode === 'xpath' ? buildSmartXPath(target) : buildSmartSelector(target);
      const count = queryAll(document, sel, state.pickerMode).length;
      badge.textContent = `AFW Picker [${state.pickerMode.toUpperCase()}]: ${sel} (${count} match${count === 1 ? '' : 'es'}) — Click to select, ESC to stop`;
    };

    const onClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const target = e.target;
      const mode = state.pickerMode || 'css';
      const selector = mode === 'xpath' ? buildSmartXPath(target) : buildSmartSelector(target);
      const matches = queryAll(document, selector, mode).map((n) => cleanText(n.innerText || n.textContent));
      const tag = target.tagName.toLowerCase();
      const suggestedExpr = tag === 'img' && target.getAttribute('src')
        ? `${selector}::attr(src)`
        : selector;
      const picked = {
        selector,
        suggestedExpr,
        selectorMode: mode,
        target: state.pickerTarget || 'scrape',
        tag,
        matchCount: matches.length,
        sampleText: matches.slice(0, 5),
        href: target.getAttribute('href') || target.querySelector('a')?.getAttribute('href') || null,
        src: target.getAttribute('src') || null,
      };
      state.pickedSelectors.push(picked);
      ext.runtime.sendMessage({ type: 'AFW_ELEMENT_PICKED', payload: picked }).catch?.(() => {});
      stopPicker();
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') stopPicker();
    };

    state.pickerHandlers = { onMove, onClick, onKeyDown };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
  }

  function stopPicker() {
    if (!state.pickerActive) return;
    state.pickerActive = false;
    if (state.pickerOverlay) {
      state.pickerOverlay.overlay.remove();
      state.pickerOverlay.badge.remove();
      state.pickerOverlay = null;
    }
    if (state.pickerHandlers) {
      document.removeEventListener('mousemove', state.pickerHandlers.onMove, true);
      document.removeEventListener('click', state.pickerHandlers.onClick, true);
      document.removeEventListener('keydown', state.pickerHandlers.onKeyDown, true);
      state.pickerHandlers = null;
    }
  }

  // --- Cookie & Consent Modal Auto-Dismisser ---
  function dismissCookiePopups() {
    const dismissed = [];
    const buttonSelectors = [
      '#cookie-ok',
      '#accept-cookies',
      '[data-testid*="cookie" i] button',
      'button[id*="cookie" i]',
      'button[class*="cookie" i]',
      'button[id*="accept" i]',
      'button[class*="accept" i]',
      'button[class*="consent" i]',
      '.modal.show button.btn-primary',
      '.modal button',
    ];

    for (const sel of buttonSelectors) {
      for (const btn of document.querySelectorAll(sel)) {
        const txt = cleanText(btn.innerText || btn.textContent).toLowerCase();
        if (/^(ok|accept|accept all|i agree|agree|got it|continue|allow|consent|yes)/i.test(txt) || btn.id === 'cookie-ok') {
          btn.click();
          dismissed.push({ selector: sel, text: txt });
        }
      }
    }

    // Remove stuck full-screen cookie backdrops if still blocking
    for (const modal of document.querySelectorAll('#cookieModal, .cookie-modal, .cookie-banner, .modal-backdrop')) {
      modal.style.display = 'none';
      dismissed.push({ selector: modal.id || modal.className, action: 'hidden' });
    }
    document.body.classList.remove('modal-open');
    document.body.style.overflow = '';

    return { dismissedCount: dismissed.length, dismissed };
  }

  // --- Universal Structured Data Extraction ---
  function extractTables(stripInvisible = true, root = document) {
    const tables = [];
    root.querySelectorAll('table').forEach((table, idx) => {
      const headers = [...table.querySelectorAll('thead th, tr:first-child th')].map((th) => cleanText(th.innerText, stripInvisible));
      const rows = [];
      const keyValues = {};
      const trs = [...table.querySelectorAll('tbody tr, tr')];
      let isVerticalKV = headers.length === 0 && trs.length > 0 && trs.every((tr) => tr.querySelectorAll('td, th').length === 2);

      trs.forEach((tr, rIdx) => {
        const cells = [...tr.querySelectorAll('td, th')].map((c) => cleanText(c.innerText, stripInvisible));
        if (cells.length === 0) return;
        if (rIdx === 0 && headers.length > 0 && tr.querySelectorAll('th').length === headers.length) return;
        if (isVerticalKV) {
          keyValues[cells[0]] = cells[1];
        } else if (headers.length > 0) {
          const obj = {};
          headers.forEach((h, i) => { obj[h || `col_${i + 1}`] = cells[i] ?? ''; });
          rows.push(obj);
        } else {
          rows.push(cells);
        }
      });

      tables.push({
        index: idx,
        id: table.id || null,
        className: table.className || null,
        type: isVerticalKV ? 'vertical-kv' : 'horizontal',
        headers,
        rows: isVerticalKV ? [keyValues] : rows,
      });
    });
    return tables;
  }

  function extractHiddenJson(root = document) {
    const blocks = [];
    root.querySelectorAll('script').forEach((script) => {
      const type = (script.getAttribute('type') || '').toLowerCase();
      const id = script.id || null;
      const body = (script.textContent || '').trim();
      if (!body) return;
      const isJsonType = type.includes('json') || type === 'application/ld+json';
      const looksJson = (body.startsWith('{') && body.endsWith('}')) || (body.startsWith('[') && body.endsWith(']'));
      if (isJsonType || looksJson) {
        try {
          blocks.push({
            id,
            type: type || 'embedded-json',
            isJsonLd: type === 'application/ld+json',
            data: JSON.parse(body),
          });
        } catch {
          // ignore
        }
      }
    });
    return blocks;
  }

  function absUrl(raw, base) {
    if (!raw) return null;
    try { return new URL(raw, base).toString(); } catch { return raw; }
  }

  function extractStructuredItems(customSelector = null, stripInvisible = true, root = document, baseUrl = location.href, selectorMode = 'css') {
    if (customSelector) {
      return queryAll(root, customSelector, selectorMode).map((el, i) => ({
        index: i,
        text: cleanText(el.innerText || el.textContent, stripInvisible),
        html: (el.innerHTML || '').slice(0, 1000),
        href: el.getAttribute?.('href') || el.querySelector?.('a')?.href || null,
        src: el.getAttribute?.('src') || el.querySelector?.('img')?.src || null,
      }));
    }

    // Auto-detect repeating product/review/testimonial cards on any website
    const candidateSelectors = [
      '.product',
      '.testimonial',
      '.review',
      '[itemtype*="Product"]',
      '[data-testid*="product" i]',
      'article',
      '.card',
    ];

    for (const sel of candidateSelectors) {
      const nodes = [...root.querySelectorAll(sel)];
      if (nodes.length >= 2) {
        return nodes.map((el, i) => {
          const titleEl = el.querySelector('h1, h2, h3, h4, .title, .product-title, [itemprop="name"]');
          const priceEl = el.querySelector('.price, .product-price, [itemprop="price"]');
          const descEl = el.querySelector('p, .description, .text, .short-description');
          const linkEl = el.querySelector('a[href]');
          const imgEl = el.querySelector('img[src]');
          return {
            index: i,
            selector: sel,
            title: titleEl ? cleanText(titleEl.innerText, stripInvisible) : null,
            price: priceEl ? cleanText(priceEl.innerText, stripInvisible) : null,
            description: descEl ? cleanText(descEl.innerText, stripInvisible) : cleanText(el.innerText, stripInvisible),
            url: linkEl ? absUrl(linkEl.getAttribute('href'), baseUrl) : null,
            image: imgEl ? absUrl(imgEl.getAttribute('src'), baseUrl) : null,
          };
        });
      }
    }

    return [];
  }

  function extractAllLinks() {
    const baseEl = document.querySelector('base[href]');
    const baseHref = baseEl ? baseEl.href : location.href;
    const links = [];

    document.querySelectorAll('a[href]').forEach((a) => {
      links.push({
        url: a.href,
        text: cleanText(a.innerText || a.textContent),
        source: 'anchor',
        forcedNewTab: a.target === '_blank' || /window\.open/i.test(a.getAttribute('onclick') || ''),
      });
    });

    document.querySelectorAll('[data-href], [data-url]').forEach((el) => {
      const raw = el.getAttribute('data-href') || el.getAttribute('data-url');
      try {
        links.push({
          url: new URL(raw, baseHref).toString(),
          text: cleanText(el.innerText || el.textContent),
          source: 'data-href',
          forcedNewTab: false,
        });
      } catch {}
    });

    for (const ft of state.forcedNewTabs) {
      try {
        links.push({
          url: new URL(ft.url, baseHref).toString(),
          text: '(window.open)',
          source: 'window-open',
          forcedNewTab: true,
        });
      } catch {}
    }

    return links;
  }

  function extractDownloadLinks() {
    const files = [];
    document.querySelectorAll('a[href], button[onclick], form[action]').forEach((el) => {
      if (el.tagName === 'A') {
        const href = el.href;
        if (el.hasAttribute('download') || /\.(pdf|csv|xlsx?|docx?|zip|txt|json)(\?|$)/i.test(href) || /download/i.test(href)) {
          files.push({ type: 'link', url: href, text: cleanText(el.innerText), downloadAttr: el.getAttribute('download') });
        }
      } else if (el.tagName === 'FORM') {
        if (/download|export|attachment/i.test(el.action || el.innerText)) {
          files.push({ type: 'form', action: el.action, method: (el.method || 'GET').toUpperCase(), text: cleanText(el.innerText).slice(0, 80) });
        }
      }
    });
    return files;
  }

  // --- Dynamic Pagination Automation ---
  async function runEndlessScroll({ maxScrolls = 15, delayMs = 800, itemSelector = null, selectorMode = 'css' } = {}) {
    let scrolls = 0;
    let lastHeight = document.body.scrollHeight;
    let stableCount = 0;

    while (scrolls < maxScrolls && stableCount < 2) {
      window.scrollTo(0, document.body.scrollHeight);
      scrolls++;
      await sleep(delayMs);
      const newHeight = document.body.scrollHeight;
      if (newHeight === lastHeight) {
        stableCount++;
      } else {
        stableCount = 0;
        lastHeight = newHeight;
      }
    }

    return {
      scrollsPerformed: scrolls,
      finalHeight: document.body.scrollHeight,
      items: extractStructuredItems(itemSelector, true, document, location.href, selectorMode),
    };
  }

  async function runLoadMoreClicks({ buttonSelector = null, maxClicks = 15, delayMs = 700, itemSelector = null, selectorMode = 'css' } = {}) {
    let clicks = 0;

    const findLoadMoreButton = () => {
      if (buttonSelector) {
        const btn = queryOne(document, buttonSelector, selectorMode);
        if (btn && !btn.disabled && btn.offsetParent !== null) return btn;
        return null;
      }
      const candidates = [...document.querySelectorAll('button, a.btn, input[type="button"]')];
      return candidates.find((el) => {
        if (el.disabled || el.offsetParent === null) return false;
        const txt = cleanText(el.innerText || el.value).toLowerCase();
        return /^(load more|show more|more reviews|more items|next)$/i.test(txt) || /load\s+more/i.test(txt);
      }) || null;
    };

    while (clicks < maxClicks) {
      const btn = findLoadMoreButton();
      if (!btn) break;
      btn.scrollIntoView({ behavior: 'instant', block: 'center' });
      btn.click();
      clicks++;
      await sleep(delayMs);
    }

    return {
      clicksPerformed: clicks,
      items: extractStructuredItems(itemSelector, true, document, location.href, selectorMode),
    };
  }

  function findNextPageUrl(root = document, baseUrl = location.href) {
    const relNext = root.querySelector('link[rel="next"], a[rel="next"]');
    if (relNext && relNext.getAttribute('href')) return absUrl(relNext.getAttribute('href'), baseUrl);

    const pagingLinks = [...root.querySelectorAll('.paging a, .pagination a, nav a, a[class*="next" i], li.next a')];
    for (const a of pagingLinks) {
      const txt = cleanText(a.textContent).toLowerCase();
      const href = a.getAttribute('href');
      if (!href || href === '#') continue;
      if (txt === '>' || txt === '\u203a' || txt === '\u00bb' || txt.includes('next') || txt.includes('selanjutnya') || /next/i.test(a.className || '')) {
        const abs = absUrl(href, baseUrl);
        if (abs && abs !== baseUrl) return abs;
      }
    }

    // Fallback: numbered pager without a ">" link -> pick the link whose number is current page + 1.
    let current = null;
    try {
      const u = new URL(baseUrl);
      for (const k of ['page', 'p', 'pagenum', 'pg']) {
        if (u.searchParams.has(k)) { current = parseInt(u.searchParams.get(k), 10); break; }
      }
    } catch {}
    if (current === null || Number.isNaN(current)) current = 1;
    for (const a of pagingLinks) {
      const href = a.getAttribute('href');
      if (!href || href === '#') continue;
      if (cleanText(a.textContent) === String(current + 1)) {
        const abs = absUrl(href, baseUrl);
        if (abs && abs !== baseUrl) return abs;
      }
    }

    // Last resort: the page advertises its total page count (e.g. "in 6 pages") but its pager window
    // hides the next link. Bump the page query parameter directly.
    try {
      const bodyText = (root.body ? root.body.textContent : root.textContent) || '';
      const m = /(?:in|of)\s+(\d+)\s+pages/i.exec(bodyText);
      const total = m ? parseInt(m[1], 10) : null;
      const u = new URL(baseUrl);
      const key = ['page', 'p', 'pagenum', 'pg'].find((k) => u.searchParams.has(k));
      if (total && key && current < total) {
        u.searchParams.set(key, String(current + 1));
        return u.toString();
      }
    } catch {}
    return null;
  }

  // Follow "next page" links (static, URL-based paging) and aggregate items from every page.
  async function runStaticPaging({ maxPages = 20, delayMs = 400, itemSelector = null, selectorMode = 'css' } = {}) {
    const pages = [];
    const items = [];
    const seenUrls = new Set();
    const seenItems = new Set();
    let url = location.href;
    let doc = document;

    while (url && pages.length < maxPages && !seenUrls.has(url)) {
      seenUrls.add(url);
      const found = extractStructuredItems(itemSelector, true, doc, url, selectorMode);
      // An empty page after real pages means we ran past the end (e.g. a stale total-page count).
      if (found.length === 0 && pages.length > 0) break;
      let added = 0;
      for (const it of found) {
        const key = JSON.stringify([it.url, it.title, it.text, it.description]);
        if (!seenItems.has(key)) {
          seenItems.add(key);
          items.push({ ...it, page: pages.length + 1, index: items.length });
          added++;
        }
      }
      const next = findNextPageUrl(doc, url);
      pages.push({ url, itemsFound: found.length, itemsAdded: added, nextUrl: next });
      if (!next) break;
      await sleep(delayMs);
      try {
        const res = await fetch(next, { credentials: 'include' });
        if (!res.ok) { pages.push({ url: next, error: `HTTP ${res.status}` }); break; }
        doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        url = next;
      } catch (err) {
        pages.push({ url: next, error: String(err.message || err) });
        break;
      }
    }

    return { pagesVisited: pages.filter((p) => !p.error).length, pages, items };
  }

  function inspectLocalStorage() {
    const ls = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        ls[k] = localStorage.getItem(k);
      }
    } catch {}
    return ls;
  }

  function inspectIframes() {
    return [...document.querySelectorAll('iframe')].map((frame, i) => {
      let sameOrigin = false;
      let formCount = 0;
      try {
        const doc = frame.contentDocument;
        if (doc) {
          sameOrigin = true;
          formCount = doc.querySelectorAll('form').length;
        }
      } catch {}
      return {
        index: i,
        id: frame.id || null,
        name: frame.name || null,
        src: frame.src || null,
        sameOrigin,
        formCount,
      };
    });
  }

  // --- Scrapy-Style Follow & Parse Engine ---
  function parseFieldRulesSpec(rulesText) {
    if (!rulesText || typeof rulesText !== 'string') return [];
    const rules = [];
    for (const rawLine of rulesText.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      let field = line.slice(0, colonIdx).trim();
      let expr = line.slice(colonIdx + 1).trim();
      if (!field || !expr) continue;

      let multi = false;
      if (field.endsWith('[]')) {
        multi = true;
        field = field.slice(0, -2).trim();
      }

      let mode = 'text';
      let attrName = null;
      const attrMatch = /::attr\(\s*([^)]+?)\s*\)\s*$/i.exec(expr);
      if (attrMatch) {
        mode = 'attr';
        attrName = attrMatch[1];
        expr = expr.slice(0, attrMatch.index).trim();
      } else if (/::html\s*$/i.test(expr)) {
        mode = 'html';
        expr = expr.replace(/::html\s*$/i, '').trim();
      } else if (/::text\s*$/i.test(expr)) {
        mode = 'text';
        expr = expr.replace(/::text\s*$/i, '').trim();
      }

      if (field && expr) {
        rules.push({ field, selector: expr, mode, attrName, multi });
      }
    }
    return rules;
  }

  function extractWithRules(doc, pageUrl, rules, stripInvisible = true, selectorMode = 'css') {
    const out = { url: pageUrl };
    if (!rules || rules.length === 0) {
      out.title = cleanText(doc.title || '', stripInvisible);
      out.items = extractStructuredItems(null, stripInvisible, doc, pageUrl, selectorMode);
      out.tables = extractTables(stripInvisible, doc);
      out.hiddenJson = extractHiddenJson(doc);
      out.textPreview = cleanText(doc.body ? doc.body.textContent : '', stripInvisible).slice(0, 600);
      return out;
    }

    const readNode = (node, rule) => {
      if (!node) return null;
      if (node.nodeType === 2 || node.nodeType === 3) {
        return cleanText(node.nodeValue || node.textContent, stripInvisible);
      }
      if (rule.mode === 'attr') {
        const val = node.getAttribute?.(rule.attrName);
        if (val == null) return null;
        if (rule.attrName === 'href' || rule.attrName === 'src') {
          return absUrl(val, pageUrl);
        }
        return val;
      }
      if (rule.mode === 'html') {
        return node.innerHTML;
      }
      return cleanText(node.innerText || node.textContent, stripInvisible);
    };

    for (const rule of rules) {
      try {
        if (rule.multi) {
          out[rule.field] = queryAll(doc, rule.selector, selectorMode)
            .map((n) => readNode(n, rule))
            .filter((v) => v !== null && v !== '');
        } else {
          const node = queryOne(doc, rule.selector, selectorMode);
          out[rule.field] = readNode(node, rule);
        }
      } catch {
        out[rule.field] = rule.multi ? [] : null;
      }
    }
    return out;
  }

  function collectFollowLinks(doc, baseUrl, followSelector, urlFilter, selectorMode = 'css') {
    const urls = [];
    const seen = new Set();

    let filterRegex = null;
    if (urlFilter) {
      try {
        filterRegex = new RegExp(urlFilter, 'i');
      } catch {
        filterRegex = null;
      }
    }

    const addCandidate = (raw) => {
      if (!raw || raw.startsWith('#') || /^(javascript|mailto|tel):/i.test(raw)) return;
      const abs = absUrl(raw, baseUrl);
      if (!abs || abs === baseUrl || seen.has(abs)) return;
      if (urlFilter) {
        if (filterRegex ? !filterRegex.test(abs) : !abs.toLowerCase().includes(urlFilter.toLowerCase())) {
          return;
        }
      }
      seen.add(abs);
      urls.push(abs);
    };

    const nodes = followSelector
      ? queryAll(doc, followSelector, selectorMode)
      : [...doc.querySelectorAll('a[href]')];

    for (const el of nodes) {
      if (el.nodeType === 2) {
        addCandidate(el.nodeValue);
        continue;
      }
      const directHref = el.getAttribute?.('href') || el.getAttribute?.('data-href') || el.getAttribute?.('data-url');
      if (directHref) {
        addCandidate(directHref);
      } else {
        const innerA = el.querySelector?.('a[href]');
        if (innerA) addCandidate(innerA.getAttribute('href'));
      }
    }
    return urls;
  }

  async function fetchHtmlForFollow(url) {
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (res.ok) {
        return { ok: true, status: res.status, html: await res.text(), finalUrl: res.url || url };
      }
    } catch {
      // Cross-origin or CORS blocked in content script -> fall back to background resilientFetch
    }
    const bgRes = await ext.runtime.sendMessage({ type: 'AFW_FETCH_RESILIENT', url });
    if (bgRes?.ok && bgRes.data?.ok) {
      return { ok: true, status: bgRes.data.status, html: bgRes.data.text || '', finalUrl: bgRes.data.url || url };
    }
    return { ok: false, error: bgRes?.data?.error || bgRes?.error || `Failed to fetch ${url}` };
  }

  async function runFollowAndParse({
    followSelector = null,
    urlFilter = null,
    nextSelector = null,
    autoNext = false,
    maxLinks = 25,
    maxPages = 5,
    parseRules = '',
    stripInvisible = true,
    selectorMode = 'css',
    delayMs = 250,
  } = {}) {
    state.followAborted = false;
    const rules = parseFieldRulesSpec(parseRules);

    const visitedListingPages = new Set();
    const queuedFollowUrls = [];
    const seenFollowUrls = new Set();

    let listingUrl = location.href;
    let listingDoc = document;
    let pagesVisited = 0;

    // Step 1: Gather follow links from current page (and paginated next pages if enabled)
    while (listingUrl && !visitedListingPages.has(listingUrl) && pagesVisited < maxPages && queuedFollowUrls.length < maxLinks && !state.followAborted) {
      visitedListingPages.add(listingUrl);
      pagesVisited++;

      const foundLinks = collectFollowLinks(listingDoc, listingUrl, followSelector, urlFilter, selectorMode);
      for (const link of foundLinks) {
        if (!seenFollowUrls.has(link) && queuedFollowUrls.length < maxLinks) {
          seenFollowUrls.add(link);
          queuedFollowUrls.push(link);
        }
      }

      if (!(autoNext || nextSelector) || queuedFollowUrls.length >= maxLinks || pagesVisited >= maxPages) {
        break;
      }

      let nextUrl = null;
      if (nextSelector) {
        const nextEl = queryOne(listingDoc, nextSelector, selectorMode);
        const href = nextEl?.nodeType === 2 ? nextEl.nodeValue : (nextEl?.getAttribute?.('href') || nextEl?.getAttribute?.('data-href'));
        if (href) nextUrl = absUrl(href, listingUrl);
      } else if (autoNext) {
        nextUrl = findNextPageUrl(listingDoc, listingUrl);
      }

      if (!nextUrl || visitedListingPages.has(nextUrl)) break;
      await sleep(delayMs);
      const nextRes = await fetchHtmlForFollow(nextUrl);
      if (!nextRes.ok) break;
      listingDoc = new DOMParser().parseFromString(nextRes.html, 'text/html');
      listingUrl = nextRes.finalUrl || nextUrl;
    }

    // Step 2: Follow each link and run parse rules (like Scrapy response.follow + parse_detail)
    const items = [];
    const errors = [];

    for (let i = 0; i < queuedFollowUrls.length; i++) {
      if (state.followAborted) break;
      const targetUrl = queuedFollowUrls[i];
      if (i > 0 && delayMs > 0) await sleep(delayMs);

      const pageRes = await fetchHtmlForFollow(targetUrl);
      if (!pageRes.ok) {
        errors.push({ url: targetUrl, error: pageRes.error });
      } else {
        const detailDoc = new DOMParser().parseFromString(pageRes.html, 'text/html');
        const parsed = extractWithRules(detailDoc, pageRes.finalUrl || targetUrl, rules, stripInvisible, selectorMode);
        items.push(parsed);
      }

      ext.runtime.sendMessage({
        type: 'AFW_FOLLOW_PROGRESS',
        payload: {
          parsed: items.length,
          totalQueued: queuedFollowUrls.length,
          pagesVisited,
          lastUrl: targetUrl,
        },
      }).catch?.(() => {});
    }

    return {
      pagesVisited,
      linksDiscovered: queuedFollowUrls.length,
      linksFollowed: items.length + errors.length,
      aborted: state.followAborted,
      items,
      errors,
    };
  }

  // --- Full Page Scrape Summary ---
  function scrapePage({ selector = null, stripInvisible = true, autoDismissCookies = false, includeIframes = true, selectorMode = 'css' } = {}) {
    let cookieDismiss = null;
    if (autoDismissCookies) {
      cookieDismiss = dismissCookiePopups();
    }

    const rawBodyText = document.body ? document.body.innerText : '';
    const cleanedBodyText = cleanText(rawBodyText, stripInvisible);
    const invisibleRemoved = rawBodyText.length - rawBodyText.replace(INVISIBLE_UNICODE_REGEX, '').length;

    const items = extractStructuredItems(selector, stripInvisible, document, location.href, selectorMode);
    const tables = extractTables(stripInvisible);
    const hiddenJson = extractHiddenJson();
    const links = extractAllLinks();

    // Also scrape accessible same-origin iframes (e.g. post-login portal/iframe content)
    const iframeScrapes = [];
    if (includeIframes) {
      for (const frame of document.querySelectorAll('iframe')) {
        try {
          const fdoc = frame.contentDocument;
          if (!fdoc || !fdoc.body) continue;
          const fUrl = frame.contentWindow?.location?.href || frame.src || location.href;
          const fItems = extractStructuredItems(selector, stripInvisible, fdoc, fUrl, selectorMode);
          const fTables = extractTables(stripInvisible, fdoc);
          const fJson = extractHiddenJson(fdoc);
          const fText = cleanText(fdoc.body.innerText, stripInvisible);
          if (fItems.length > 0 || fTables.length > 0 || fJson.length > 0 || fText.length > 0) {
            iframeScrapes.push({
              url: fUrl,
              title: cleanText(fdoc.title || '', stripInvisible),
              items: fItems,
              tables: fTables,
              hiddenJson: fJson,
              textPreview: fText.slice(0, 1000),
            });
            for (const it of fItems) items.push({ ...it, inIframe: true });
            for (const tb of fTables) tables.push({ ...tb, inIframe: true });
            for (const hj of fJson) hiddenJson.push({ ...hj, inIframe: true });
          }
        } catch {
          // cross-origin iframe
        }
      }
    }

    return {
      url: location.href,
      origin: location.origin,
      title: cleanText(document.title, stripInvisible),
      canonical: document.querySelector('link[rel="canonical"]')?.href || null,
      metaRobots: document.querySelector('meta[name="robots"]')?.content || null,
      nextPageUrl: findNextPageUrl(),
      items,
      tables,
      hiddenJson,
      links,
      downloads: extractDownloadLinks(),
      localStorage: inspectLocalStorage(),
      iframes: inspectIframes(),
      iframeScrapes,
      networkCaptures: state.networkCaptures,
      webMcpTools: state.webMcpTools,
      cookieDismiss,
      obfuscation: {
        invisibleCharsRemoved: invisibleRemoved,
        cleanedPreview: cleanedBodyText.slice(0, 1500),
      },
      dimensions: {
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
      },
    };
  }

  // --- Message Handler ---
  ext.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    // Only the top frame answers by default so same-origin iframes can't race the real response.
    if (window !== window.top && !msg.allFrames) return;

    (async () => {
      try {
        switch (msg.type) {
          case 'AFW_PING':
            sendResponse({ ok: true, url: location.href });
            break;

          case 'AFW_SCRAPE_PAGE':
            window.postMessage({ __afwQuery: 'INSPECT_WEBMCP' }, '*');
            await sleep(50);
            sendResponse({ ok: true, data: scrapePage(msg.options || {}) });
            break;

          case 'AFW_START_PICKER':
            startPicker(msg.target || 'scrape', msg.selectorMode || 'css');
            sendResponse({ ok: true });
            break;

          case 'AFW_STOP_PICKER':
            stopPicker();
            sendResponse({ ok: true });
            break;

          case 'AFW_DISMISS_COOKIES':
            sendResponse({ ok: true, data: dismissCookiePopups() });
            break;

          case 'AFW_ENDLESS_SCROLL':
            sendResponse({ ok: true, data: await runEndlessScroll(msg.options || {}) });
            break;

          case 'AFW_STATIC_PAGING':
            sendResponse({ ok: true, data: await runStaticPaging(msg.options || {}) });
            break;

          case 'AFW_LOAD_MORE':
            sendResponse({ ok: true, data: await runLoadMoreClicks(msg.options || {}) });
            break;

          case 'AFW_FOLLOW_AND_PARSE':
            sendResponse({ ok: true, data: await runFollowAndParse(msg.options || {}) });
            break;

          case 'AFW_STOP_FOLLOW':
            state.followAborted = true;
            sendResponse({ ok: true });
            break;

          case 'AFW_GET_NETWORK':
            sendResponse({ ok: true, data: state.networkCaptures });
            break;

          case 'AFW_GET_STORAGE':
            sendResponse({ ok: true, data: inspectLocalStorage() });
            break;

          case 'AFW_APPLY_STORAGE': {
            const entries = msg.entries || {};
            for (const [k, v] of Object.entries(entries)) {
              localStorage.setItem(k, String(v));
            }
            sendResponse({ ok: true, data: inspectLocalStorage() });
            break;
          }

          case 'AFW_SCROLL_TO': {
            window.scrollTo({ top: msg.y || 0, left: 0, behavior: 'instant' });
            await sleep(120);
            sendResponse({
              ok: true,
              scrollY: window.scrollY,
              viewportHeight: window.innerHeight,
              viewportWidth: window.innerWidth,
              scrollHeight: document.documentElement.scrollHeight,
              dpr: window.devicePixelRatio || 1,
            });
            break;
          }

          case 'AFW_FILL_LOGIN': {
            const { username, password, submit = true } = msg.credentials || {};
            let doc = document;
            // Support iframe login (e.g. /login/iframe)
            if (!doc.querySelector('input[type="password"]')) {
              for (const iframe of document.querySelectorAll('iframe')) {
                try {
                  if (iframe.contentDocument?.querySelector('input[type="password"]')) {
                    doc = iframe.contentDocument;
                    break;
                  }
                } catch {}
              }
            }
            const passInput = doc.querySelector('input[type="password"]');
            const formScope = passInput?.form || doc;
            const userSelector = 'input[name*="user" i], input[name*="email" i], input[id*="user" i], input[id*="email" i], input[type="email"], input[type="text"]';
            const userInput = formScope.querySelector(userSelector) || doc.querySelector(userSelector);
            if (userInput && passInput) {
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
              setNativeVal(userInput, username || '');
              setNativeVal(passInput, password || '');
              if (submit) {
                const form = passInput.form || userInput.form;
                const submitBtn = form
                  ? (form.querySelector('button[type="submit"], input[type="submit"], button:not([type="button"])')
                    || [...form.querySelectorAll('button, input[type="button"]')].find((b) => /log\s*in|sign\s*in|submit|masuk/i.test(b.innerText || b.value || '')))
                  : (doc.querySelector('button[type="submit"], input[type="submit"]')
                    || [...doc.querySelectorAll('button')].find((b) => /log\s*in|sign\s*in|submit|masuk/i.test(b.innerText || '')));
                if (submitBtn) submitBtn.click();
                else form?.submit();
              }
              sendResponse({ ok: true, filledInIframe: doc !== document });
            } else {
              sendResponse({ ok: false, error: 'No login form found in page or same-origin iframes' });
            }
            break;
          }

          default:
            sendResponse({ ok: false, error: `Unknown message type: ${msg.type}` });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err.message || err) });
      }
    })();

    return true; // keep channel open for async response
  });
})();
