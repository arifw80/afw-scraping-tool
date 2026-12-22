/**
 * AFW Sitemap Parser (XML Sitemap, Sitemap Index, and Gzipped .xml.gz Sitemaps).
 */

/**
 * Decompress a gzip Uint8Array / ArrayBuffer using Web Standard DecompressionStream('gzip').
 * Works in Chrome MV3, Firefox MV3, and Node.js 18+.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {Promise<string>}
 */
export async function gunzipToString(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/**
 * Check if buffer starts with gzip magic bytes (0x1f 0x8b).
 */
export function isGzipBytes(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return bytes.length >= 2 && bytes[0] === 0x1F && bytes[1] === 0x8B;
}

/**
 * Parse XML sitemap or sitemap index string.
 * @param {string} xml
 * @returns {{ type: 'index'|'urlset'|'unknown', urls: string[], childSitemaps: string[] }}
 */
export function parseSitemapXml(xml) {
  const isIndex = /<\s*(?:[a-z0-9_-]+:)?sitemapindex\b/i.test(xml);
  const isUrlset = /<\s*(?:[a-z0-9_-]+:)?urlset\b/i.test(xml);

  const locs = [];
  const locRegex = /<\s*(?:[a-z0-9_-]+:)?loc\s*>\s*([^<]+?)\s*<\s*\/\s*(?:[a-z0-9_-]+:)?loc\s*>/gi;
  let match;
  while ((match = locRegex.exec(xml)) !== null) {
    const url = match[1]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .trim();
    if (url) locs.push(url);
  }

  if (isIndex) {
    return { type: 'index', urls: [], childSitemaps: locs };
  }
  if (isUrlset) {
    return { type: 'urlset', urls: locs, childSitemaps: [] };
  }
  return { type: 'unknown', urls: locs, childSitemaps: [] };
}

/**
 * Fetch and parse a sitemap URL (auto-detecting gzip & recursively expanding sitemap indexes).
 * @param {string} sitemapUrl
 * @param {{ fetchFn?: typeof fetch, maxChildSitemaps?: number, maxUrls?: number }} [options]
 */
export async function fetchAndExpandSitemap(sitemapUrl, options = {}) {
  const {
    fetchFn = globalThis.fetch.bind(globalThis),
    maxChildSitemaps = 50,
    maxUrls = 10000,
  } = options;

  const discoveredUrls = [];
  const visitedSitemaps = new Set();
  const queue = [sitemapUrl];
  let childCount = 0;

  while (queue.length > 0 && discoveredUrls.length < maxUrls) {
    const current = queue.shift();
    if (visitedSitemaps.has(current)) continue;
    visitedSitemaps.add(current);

    const res = await fetchFn(current);
    if (!res.ok) continue;

    const buf = new Uint8Array(await res.arrayBuffer());
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    let xml;
    if (isGzipBytes(buf) || contentType.includes('gzip') || current.endsWith('.gz')) {
      xml = isGzipBytes(buf) ? await gunzipToString(buf) : new TextDecoder('utf-8').decode(buf);
    } else {
      xml = new TextDecoder('utf-8').decode(buf);
    }

    const parsed = parseSitemapXml(xml);
    if (parsed.type === 'index') {
      for (const child of parsed.childSitemaps) {
        if (childCount >= maxChildSitemaps) break;
        queue.push(child);
        childCount++;
      }
    } else {
      for (const u of parsed.urls) {
        if (discoveredUrls.length >= maxUrls) break;
        discoveredUrls.push(u);
      }
    }
  }

  return {
    sitemapUrl,
    sitemapsProcessed: visitedSitemaps.size,
    urls: discoveredUrls,
  };
}
