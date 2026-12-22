import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { cleanInvisibleUnicode } from '../src/core/text-cleaner.js';
import { smartDecodeResponse, parseContentDispositionFilename } from '../src/core/encoding.js';
import { normalizeUrl, resolveUrlWithBase, TrapDetector } from '../src/core/url-utils.js';
import { parseRobotsTxt, evaluateRobots, parsePageRobotsDirectives } from '../src/core/robots.js';
import { parseSitemapXml, gunzipToString, isGzipBytes } from '../src/core/sitemap.js';
import { discoverLinksFromHtml, parseHttpLinkHeader } from '../src/core/link-discovery.js';
import { classifyResponse } from '../src/core/block-detector.js';
import { StorageSessionManager } from '../src/core/storage-manager.js';
import { OriginAwareCache, isStrongEtag } from '../src/core/cache-policy.js';
import { toCsv, toNdjson } from '../src/core/exporter.js';

describe('AFW Core Unit Tests', () => {
  it('strips invisible Unicode and Unicode Tag prompt injections', () => {
    const obfuscated = 'H\u200Be\u200Cl\u200Dl\uFEFFo\u2060\u{E0001}\u{E0041}!';
    const res = cleanInvisibleUnicode(obfuscated);
    assert.equal(res.cleaned, 'Hello!');
    assert.ok(res.removedCount >= 7);
  });

  it('recovers UTF-8 body with lying latin-1 header and CP1252 body with lying utf-8 header', () => {
    const utf8Bytes = new TextEncoder().encode('Привет мир — Müller');
    const r1 = smartDecodeResponse(utf8Bytes, 'text/html; charset=latin-1');
    assert.equal(r1.detectedEncoding, 'utf-8');
    assert.equal(r1.headerMismatch, true);
    assert.equal(r1.text, 'Привет мир — Müller');

    // Raw CP1252 bytes: "They Don\x92t \x96 Test"
    const cp1252Bytes = Uint8Array.from([0x54, 0x68, 0x65, 0x79, 0x20, 0x44, 0x6F, 0x6E, 0x92, 0x74, 0x20, 0x96, 0x20, 0x54, 0x65, 0x73, 0x74]);
    const r2 = smartDecodeResponse(cp1252Bytes, 'text/html; charset=utf-8');
    assert.equal(r2.detectedEncoding, 'windows-1252');
    assert.equal(r2.text, 'They Don\u2019t \u2013 Test');
  });

  it('recovers non-UTF-8 CP1252 and Latin-1 Content-Disposition filenames without U+FFFD', () => {
    const cpHeader = 'attachment; filename="They Don\x92t Know \x96 A Study.pdf"';
    const r1 = parseContentDispositionFilename(cpHeader);
    assert.equal(r1.disposition, 'attachment');
    assert.equal(r1.filename, 'They Don\u2019t Know \u2013 A Study.pdf');

    const latinHeader = 'inline; filename="R\xE9sum\xE9 f\xFCr Caf\xE9 Cr\xE8me.pdf"';
    const r2 = parseContentDispositionFilename(latinHeader);
    assert.equal(r2.filename, 'Résumé für Café Crème.pdf');

    const multiCp = 'inline; filename="\x93Document\x94 Title\x85 Part \x97 Final.txt"';
    const r3 = parseContentDispositionFilename(multiCp);
    assert.equal(r3.filename, '\u201CDocument\u201D Title\u2026 Part \u2014 Final.txt');
  });

  it('normalizes URLs, collapses fragments, strips tracking params, and resolves <base>', () => {
    const n1 = normalizeUrl('http://Example.COM:80/path/?utm_source=foo&b=2&a=1&session=xyz#frag', undefined, {
      upgradeHttpToHttps: true,
    });
    assert.equal(n1, 'https://example.com/path?a=1&b=2');
    assert.equal(resolveUrlWithBase('item/42', 'https://site.test/old/', 'https://site.test/catalog/'), 'https://site.test/catalog/item/42');
  });

  it('detects Session ID Vortex and Infinite Calendar crawler traps', () => {
    const traps = new TrapDetector({ maxCalendarPages: 3 });
    assert.equal(traps.check('https://web-scraping.dev/session-vortex?sid=aaa').isTrap, false);
    assert.equal(traps.check('https://web-scraping.dev/session-vortex?sid=bbb').reason, 'session_id_vortex');

    assert.equal(traps.check('https://web-scraping.dev/calendar/2024/01').isTrap, false);
    assert.equal(traps.check('https://web-scraping.dev/calendar/2024/02').isTrap, false);
    assert.equal(traps.check('https://web-scraping.dev/calendar/2024/03').isTrap, false);
    assert.equal(traps.check('https://web-scraping.dev/calendar/2024/04').reason, 'infinite_calendar');
  });

  it('evaluates robots.txt Disallow, Crawl-delay, meta robots, and X-Robots-Tag', () => {
    const parsed = parseRobotsTxt(`
      User-agent: *
      Disallow: /robots-disallowed
      Crawl-delay: 2
      Sitemap: https://example.com/sitemap.xml
    `);
    assert.equal(evaluateRobots(parsed, 'https://example.com/robots-disallowed').allowed, false);
    assert.equal(evaluateRobots(parsed, 'https://example.com/products').allowed, true);
    assert.equal(evaluateRobots(parsed, 'https://example.com/products').crawlDelaySec, 2);

    const meta = parsePageRobotsDirectives('<meta name="robots" content="noindex, nofollow">', null);
    assert.equal(meta.noindex, true);
    assert.equal(meta.nofollow, true);

    const hdr = parsePageRobotsDirectives('<html></html>', 'noindex');
    assert.equal(hdr.noindex, true);
    assert.equal(hdr.nofollow, false);
  });

  it('parses XML sitemaps, sitemap indexes, and gzipped sitemaps', async () => {
    const xml = `<?xml version="1.0"?><urlset><url><loc>https://a.test/1</loc></url><url><loc>https://a.test/2</loc></url></urlset>`;
    const gz = zlib.gzipSync(Buffer.from(xml));
    assert.equal(isGzipBytes(gz), true);
    const unzipped = await gunzipToString(gz);
    const parsed = parseSitemapXml(unzipped);
    assert.equal(parsed.type, 'urlset');
    assert.deepEqual(parsed.urls, ['https://a.test/1', 'https://a.test/2']);
  });

  it('discovers links from anchors, data-href, JSON-LD, <base>, window.open, and HTTP Link header', () => {
    const html = `
      <base href="https://web-scraping.dev/sub/">
      <link rel="canonical" href="https://web-scraping.dev/canon">
      <a href="page1" target="_blank">P1</a>
      <div data-href="/data-target">Click</div>
      <button onclick="window.open('/popup-tab')">Open</button>
      <script type="application/ld+json">{"@type":"WebPage","url":"https://web-scraping.dev/ld-target"}</script>
    `;
    const res = discoverLinksFromHtml(html, 'https://web-scraping.dev/start', '<https://web-scraping.dev/header-next>; rel="next"');
    const urls = res.links.map((l) => l.url);
    assert.equal(res.canonical, 'https://web-scraping.dev/canon');
    assert.ok(urls.includes('https://web-scraping.dev/sub/page1'));
    assert.ok(urls.includes('https://web-scraping.dev/data-target'));
    assert.ok(urls.includes('https://web-scraping.dev/popup-tab'));
    assert.ok(urls.includes('https://web-scraping.dev/ld-target'));
    assert.ok(urls.includes('https://web-scraping.dev/header-next'));
    assert.equal(parseHttpLinkHeader('</next>; rel="next"', 'https://a.test/')[0].rel, 'next');
  });

  it('classifies blocked, rate-limited, basic-auth, and clean responses accurately', () => {
    assert.equal(classifyResponse({ status: 403, body: 'Attention Required! | Cloudflare' }).blocked, true);
    assert.equal(classifyResponse({ status: 429, headers: { 'retry-after': '5' } }).retryAfterSec, 5);
    assert.equal(classifyResponse({ status: 401, headers: { 'www-authenticate': 'Basic realm="Secret"' } }).category, 'basic_auth_required');
    assert.equal(classifyResponse({ status: 200, url: 'https://web-scraping.dev/blocked', body: 'You have been blocked' }).blocked, true);
    assert.equal(classifyResponse({ status: 200, url: 'https://web-scraping.dev/classify-test/clean', headers: { 'content-type': 'application/json' }, body: '{"ok":true}' }).blocked, false);
  });

  it('enforces LocalStorage 500KB bomb cap, merge, and delete propagation', () => {
    const mgr = new StorageSessionManager();
    mgr.merge('https://web-scraping.dev', { k1: 'a', k2: 'b' }, []);
    const bomb = 'A'.repeat(600 * 1024);
    const res = mgr.merge('https://web-scraping.dev', { k2: 'b2', bomb }, ['k1', 'k2']);
    assert.equal(res.rejected.length, 1);
    assert.equal(res.rejected[0].key, 'bomb');
    assert.deepEqual(res.deleted, ['k1']);
    assert.deepEqual(res.snapshot, { k2: 'b2' });
  });

  it('enforces Origin-aware caching for Vary: Origin, ACAO without Vary, and strong ETag byte-ranges', () => {
    const cache = new OriginAwareCache();
    // ACAO without Vary must still key by origin
    cache.put('https://cdn.test/chunk.js', 'https://site-a.test', { 'Access-Control-Allow-Origin': 'https://site-a.test' }, new TextEncoder().encode('origin-a'));
    cache.put('https://cdn.test/chunk.js', 'https://site-b.test', { 'Access-Control-Allow-Origin': 'https://site-b.test' }, new TextEncoder().encode('origin-b'));
    assert.equal(new TextDecoder().decode(cache.get('https://cdn.test/chunk.js', 'https://site-a.test').body), 'origin-a');
    assert.equal(new TextDecoder().decode(cache.get('https://cdn.test/chunk.js', 'https://site-b.test').body), 'origin-b');

    // Byte-range strong vs weak ETag
    assert.equal(isStrongEtag('"abc123"'), true);
    assert.equal(isStrongEtag('W/"abc123"'), false);
    assert.equal(cache.putRangeFragment('https://a.test/f', 'https://a.test', 'bytes=0-10', { ETag: 'W/"weak"' }, new Uint8Array([1])).stored, false);
    assert.equal(cache.putRangeFragment('https://a.test/f', 'https://a.test', 'bytes=0-10', { ETag: '"strong1"' }, new Uint8Array([42])).stored, true);
    assert.equal(cache.getRangeFragment('https://a.test/f', 'https://a.test', 'bytes=0-10').bytes[0], 42);
    // Different origin must not see site-a's CORS range fragment
    assert.equal(cache.getRangeFragment('https://a.test/f', 'https://evil.test', 'bytes=0-10'), null);
  });

  it('exports valid RFC 4180 CSV and NDJSON', () => {
    const rows = [{ name: 'Candy, "Box"', price: 9.99 }, { name: 'Potion', price: 4.99 }];
    const csv = toCsv(rows);
    assert.ok(csv.includes('"Candy, ""Box""",9.99'));
    assert.equal(toNdjson(rows).split('\n').length, 2);
  });
});
