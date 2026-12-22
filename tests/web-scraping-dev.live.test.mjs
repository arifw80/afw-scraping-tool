import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { AFWCrawler, resilientFetch } from '../src/core/crawler.js';
import { discoverLinksFromHtml } from '../src/core/link-discovery.js';
import { parseRobotsTxt, evaluateRobots } from '../src/core/robots.js';
import { fetchAndExpandSitemap } from '../src/core/sitemap.js';
import { OriginAwareCache } from '../src/core/cache-policy.js';

const BASE = 'https://web-scraping.dev';

describe('AFW Live Verification Suite against https://web-scraping.dev/', () => {
  it('1. Static Paging (/products) & Product HTML + Hidden JSON (/product/1)', async () => {
    const p1 = await resilientFetch(`${BASE}/products?page=1`);
    assert.equal(p1.ok, true);
    assert.ok(p1.text.includes('Box of Chocolate Candy'));

    const prod = await resilientFetch(`${BASE}/product/1`);
    assert.equal(prod.ok, true);
    const disc = discoverLinksFromHtml(prod.text, prod.url);
    assert.ok(disc.hiddenJson.length >= 1, 'Expected hidden JSON reviews-data in /product/1');
  });

  it('2. Secret API Token (/api/testimonials) & GraphQL (/api/graphql)', async () => {
    const tRes = await resilientFetch(`${BASE}/api/testimonials?page=1`, {
      headers: {
        'X-Secret-Token': 'secret123',
        Referer: `${BASE}/testimonials`,
      },
    });
    assert.equal(tRes.ok, true);
    assert.ok(tRes.text.length > 50);

    const gqlRes = await resilientFetch(`${BASE}/api/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: '{ reviews(first: 5) { edges { node { id text rating } } } }',
      }),
    });
    assert.equal(gqlRes.ok, true);
    const gqlJson = JSON.parse(gqlRes.text);
    assert.ok(gqlJson.data.reviews.edges.length > 0);
  });

  it('3. AI Content Obfuscation (/api/ai-content-obfuscation)', async () => {
    const r = await resilientFetch(`${BASE}/api/ai-content-obfuscation`, { cleanUnicode: true });
    assert.equal(r.ok, true);
    assert.ok(r.unicodeRemoved > 1000, `Expected >1000 invisible chars removed, got ${r.unicodeRemoved}`);
    assert.ok(r.cleanedText.length < 100, `Expected clean short cipher, got len=${r.cleanedText.length}`);
    assert.ok(r.cleanedText.includes('2017'));
  });

  it('4. Bad Encoding Recovery (/bad-encoding/*)', async () => {
    const cyr = await resilientFetch(`${BASE}/bad-encoding?type=cyrillic`);
    assert.equal(cyr.encoding.detected, 'utf-8');
    assert.equal(cyr.encoding.headerMismatch, true);

    const cp = await resilientFetch(`${BASE}/bad-encoding?type=cp1252`);
    assert.equal(cp.encoding.detected, 'windows-1252');
    assert.ok(!cp.text.includes('\uFFFD'), 'CP1252 recovery should not contain replacement chars');

    const lat = await resilientFetch(`${BASE}/bad-encoding?type=latin1`);
    assert.ok(['iso-8859-1', 'windows-1252'].includes(lat.encoding.detected));
    assert.ok(!lat.text.includes('\uFFFD'));
  });

  it('5. Block Detection, Invalid Referer Redirect, Persistent Cookie Block & Classify Fixtures', async () => {
    const blocked = await resilientFetch(`${BASE}/blocked`);
    assert.equal(blocked.classification.blocked, true);

    const invalidRef = await resilientFetch(`${BASE}/credentials`);
    assert.equal(invalidRef.classification.blocked, true);

    const validRef = await resilientFetch(`${BASE}/credentials`, {
      headers: { Referer: `${BASE}/login` },
    });
    assert.equal(validRef.status, 200);

    const clsBlocked = await resilientFetch(`${BASE}/classify-test/blocked`);
    assert.equal(clsBlocked.classification.blocked, true);

    const clsClean = await resilientFetch(`${BASE}/classify-test/clean`);
    assert.equal(clsClean.classification.blocked, false);
  });

  it('6. Robots.txt Compliance, Crawl-delay, Meta Robots & X-Robots-Tag', async () => {
    const r = await resilientFetch(`${BASE}/robots.txt`);
    const parsed = parseRobotsTxt(r.text);
    assert.equal(evaluateRobots(parsed, `${BASE}/robots-disallowed`).allowed, false);
    assert.ok(evaluateRobots(parsed, `${BASE}/slow-section/page/1`).crawlDelaySec >= 1);

    const crawler = new AFWCrawler({ maxPages: 3, maxDepth: 0, respectCrawlDelay: false });
    const res = await crawler.crawl([
      `${BASE}/robots-disallowed`,
      `${BASE}/meta-noindex`,
      `${BASE}/header-noindex`,
    ]);
    assert.ok(res.skipped.some((s) => s.reason === 'robots_disallowed'));
    assert.ok(res.results.every((p) => p.indexed === false));
  });

  it('7. Multi-Source Link Discovery (JSON-LD, data-href, HTTP Link header, <base> tag, canonical)', async () => {
    const [ld, dh, hl, bt, canon] = await Promise.all([
      resilientFetch(`${BASE}/linked-data`),
      resilientFetch(`${BASE}/data-href`),
      resilientFetch(`${BASE}/header-link`),
      resilientFetch(`${BASE}/base-tag`),
      resilientFetch(`${BASE}/canonical-tracking?utm_source=foo&session=bar`),
    ]);

    assert.ok(discoverLinksFromHtml(ld.text, ld.url).links.some((l) => l.source === 'json-ld'));
    assert.ok(discoverLinksFromHtml(dh.text, dh.url).links.some((l) => l.source === 'data-href'));
    assert.ok(discoverLinksFromHtml(hl.text, hl.url, hl.headers['link']).links.some((l) => l.source === 'http-link-header'));
    assert.ok(discoverLinksFromHtml(bt.text, bt.url).baseHref !== null);
    assert.ok(discoverLinksFromHtml(canon.text, canon.url).canonical !== null);
  });

  it('8. Content Deduplication (/dup-a & /dup-b) & External Redirect Guard (/redirect-external)', async () => {
    const crawler = new AFWCrawler({ maxPages: 4, maxDepth: 1, respectCrawlDelay: false });
    const res = await crawler.crawl([`${BASE}/dup-a`, `${BASE}/dup-b`]);
    assert.ok(res.results.some((p) => p.isDuplicateContent), 'Expected /dup-b to be detected as duplicate content');

    const extRedir = await resilientFetch(`${BASE}/redirect-external`, { allowExternalRedirects: false });
    assert.equal(extRedir.stoppedReason, 'external_redirect_blocked');
  });

  it('9. Resilience: Huge Page Cap (/huge-page), Slow Drip Timeout (/slow-drip), Wrong Content-Length & Basic Auth', async () => {
    const huge = await resilientFetch(`${BASE}/huge-page`, { maxBodyBytes: 64 * 1024, timeoutMs: 8000 });
    assert.equal(huge.truncated, true);
    assert.ok(huge.totalBytes <= 64 * 1024);

    const slow = await resilientFetch(`${BASE}/slow-drip`, { timeoutMs: 1200 });
    assert.equal(slow.timedOut, true);

    const wrongCl = await resilientFetch(`${BASE}/wrong-content-length`, { timeoutMs: 8000 });
    // Malformed framing: must not throw/hang; either partial body or a clean error result.
    assert.ok(wrongCl.ok === false ? typeof wrongCl.error === 'string' : wrongCl.totalBytes >= 100);

    const unauth = await resilientFetch(`${BASE}/private/secret`);
    assert.equal(unauth.classification.category, 'basic_auth_required');
  });

  it('10. Sitemap Index (/sitemap-index.xml) & Gzipped Sitemap (/sitemap.xml.gz)', async () => {
    const idx = await fetchAndExpandSitemap(`${BASE}/sitemap-index.xml`, { maxChildSitemaps: 2, maxUrls: 50 });
    assert.ok(idx.sitemapsProcessed >= 2);
    assert.ok(idx.urls.length > 0);

    const gz = await fetchAndExpandSitemap(`${BASE}/sitemap.xml.gz`, { maxUrls: 50 });
    assert.ok(gz.urls.length > 0);
  });

  it('11. Cache & Byte-Range Policy against live /range-asset (strong vs weak ETag)', async () => {
    const cache = new OriginAwareCache();
    const strongRes = await fetch(`${BASE}/range-asset`, { headers: { Range: 'bytes=0-63' } });
    const strongBytes = new Uint8Array(await strongRes.arrayBuffer());
    const strongPut = cache.putRangeFragment(
      `${BASE}/range-asset`,
      BASE,
      'bytes=0-63',
      Object.fromEntries(strongRes.headers.entries()),
      strongBytes
    );
    assert.equal(strongPut.stored, true);

    const weakRes = await fetch(`${BASE}/range-asset?weak=1`, { headers: { Range: 'bytes=0-63' } });
    const weakBytes = new Uint8Array(await weakRes.arrayBuffer());
    const weakPut = cache.putRangeFragment(
      `${BASE}/range-asset?weak=1`,
      BASE,
      'bytes=0-63',
      Object.fromEntries(weakRes.headers.entries()),
      weakBytes
    );
    assert.equal(weakPut.stored, false);
  });
});
