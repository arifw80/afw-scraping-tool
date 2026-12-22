/**
 * AFW Multi-Source Link & Hidden Data Discovery Engine.
 * Discovers URLs from:
 * - Standard <a href="...">
 * - HTML <base href="..."> resolution
 * - Non-anchor data-href / data-url attributes
 * - JSON-LD (<script type="application/ld+json">)
 * - HTTP Link: <url>; rel="next" headers
 * - Canonical <link rel="canonical">
 * - Hidden embedded JSON (<script type="application/json">, <script id="*-data">)
 * - Forced new-tab links (target="_blank", window.open)
 */

import { resolveUrlWithBase } from './url-utils.js';

/**
 * Extract <base href="..."> from HTML string.
 */
export function extractBaseHref(html) {
  const match = /<base\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/i.exec(html);
  return match ? match[1].trim() : null;
}

/**
 * Extract <link rel="canonical" href="..."> from HTML string.
 */
export function extractCanonicalUrl(html, pageUrl, baseHref = null) {
  const linkRegex = /<link\b[^>]*>/gi;
  let match;
  while ((match = linkRegex.exec(html)) !== null) {
    const tag = match[0];
    if (/\brel\s*=\s*["']?canonical["']?/i.test(tag)) {
      const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
      if (hrefMatch) {
        return resolveUrlWithBase(hrefMatch[1].trim(), pageUrl, baseHref);
      }
    }
  }
  return null;
}

/**
 * Parse RFC 8288 HTTP Link headers: e.g. `<https://example.com/page2>; rel="next"`
 */
export function parseHttpLinkHeader(linkHeader, pageUrl) {
  if (!linkHeader) return [];
  const results = [];
  const parts = linkHeader.split(',');
  for (const part of parts) {
    const urlMatch = /<([^>]+)>/.exec(part);
    if (!urlMatch) continue;
    const relMatch = /;\s*rel\s*=\s*["']?([^"';\s]+)["']?/i.exec(part);
    const resolved = resolveUrlWithBase(urlMatch[1].trim(), pageUrl, null);
    if (resolved) {
      results.push({
        url: resolved,
        rel: relMatch ? relMatch[1].toLowerCase() : null,
        source: 'http-link-header',
      });
    }
  }
  return results;
}

/**
 * Recursively collect URLs from a parsed JSON-LD object.
 */
function collectJsonLdUrls(node, out, pageUrl, baseHref) {
  if (!node) return;
  if (typeof node === 'string') {
    if (/^https?:\/\//i.test(node) || node.startsWith('/')) {
      const resolved = resolveUrlWithBase(node, pageUrl, baseHref);
      if (resolved) out.push(resolved);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdUrls(item, out, pageUrl, baseHref);
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (['url', '@id', 'sameAs', 'item', 'mainEntityOfPage', 'nextItem', 'previousItem', 'target'].includes(k)) {
        collectJsonLdUrls(v, out, pageUrl, baseHref);
      } else if (typeof v === 'object') {
        collectJsonLdUrls(v, out, pageUrl, baseHref);
      }
    }
  }
}

/**
 * Extract all embedded JSON blocks (JSON-LD + hidden web data scripts) from HTML.
 */
export function extractHiddenJsonFromHtml(html) {
  const blocks = [];
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    const attrs = match[1];
    const body = match[2].trim();
    if (!body) continue;

    const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const idMatch = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const type = typeMatch ? typeMatch[1].toLowerCase() : '';
    const id = idMatch ? idMatch[1] : null;

    const isJsonType = type.includes('json') || type === 'application/ld+json';
    const looksLikeJson = (body.startsWith('{') && body.endsWith('}')) || (body.startsWith('[') && body.endsWith(']'));

    if (isJsonType || looksLikeJson) {
      try {
        const data = JSON.parse(body);
        blocks.push({
          id,
          type: type || 'embedded-json',
          isJsonLd: type === 'application/ld+json',
          data,
        });
      } catch {
        // ignore non-JSON scripts
      }
    }
  }
  return blocks;
}

/**
 * Discover all links from HTML string + HTTP Link header.
 * @param {string} html
 * @param {string} pageUrl
 * @param {string|null} [httpLinkHeader]
 */
export function discoverLinksFromHtml(html, pageUrl, httpLinkHeader = null) {
  const baseHref = extractBaseHref(html);
  const canonical = extractCanonicalUrl(html, pageUrl, baseHref);
  const discovered = [];
  const seen = new Set();

  const addLink = (rawHref, source, extra = {}) => {
    if (!rawHref || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) {
      return;
    }
    const resolved = resolveUrlWithBase(rawHref.trim(), pageUrl, baseHref);
    if (!resolved) return;
    const key = `${source}:${resolved}`;
    if (seen.has(key)) return;
    seen.add(key);
    discovered.push({ url: resolved, source, ...extra });
  };

  // 1. Standard <a href="..."> (also detect forced new-tab attributes)
  const anchorRegex = /<a\b([^>]*?)>/gi;
  let m;
  while ((m = anchorRegex.exec(html)) !== null) {
    const attrs = m[1];
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (hrefMatch) {
      const targetBlank = /\btarget\s*=\s*["']?_blank["']?/i.test(attrs);
      addLink(hrefMatch[1], 'anchor', { forcedNewTab: targetBlank });
    }
  }

  // 2. Non-anchor data-href / data-url attributes
  const dataHrefRegex = /\bdata-(?:href|url)\s*=\s*["']([^"']+)["']/gi;
  while ((m = dataHrefRegex.exec(html)) !== null) {
    addLink(m[1], 'data-href');
  }

  // 3. Forced new-tab window.open('...') in onclick attributes
  const windowOpenRegex = /window\.open\s*\(\s*["']([^"']+)["']/gi;
  while ((m = windowOpenRegex.exec(html)) !== null) {
    addLink(m[1], 'window-open', { forcedNewTab: true });
  }

  // 4. JSON-LD <script type="application/ld+json">
  const hiddenBlocks = extractHiddenJsonFromHtml(html);
  for (const block of hiddenBlocks) {
    if (block.isJsonLd) {
      const ldUrls = [];
      collectJsonLdUrls(block.data, ldUrls, pageUrl, baseHref);
      for (const u of ldUrls) {
        addLink(u, 'json-ld');
      }
    }
  }

  // 5. HTTP Link: header
  const headerLinks = parseHttpLinkHeader(httpLinkHeader, pageUrl);
  for (const hl of headerLinks) {
    addLink(hl.url, 'http-link-header', { rel: hl.rel });
  }

  return {
    baseHref,
    canonical,
    links: discovered,
    hiddenJson: hiddenBlocks,
  };
}
