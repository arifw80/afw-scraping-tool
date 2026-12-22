/**
 * AFW Polite, Standards-Compliant Web Crawler Engine.
 * Works identically in Chrome MV3 background, Firefox MV3 background, and Node.js.
 */

import { parseRobotsTxt, evaluateRobots, parsePageRobotsDirectives } from './robots.js';
import { normalizeUrl, TrapDetector } from './url-utils.js';
import { discoverLinksFromHtml } from './link-discovery.js';
import { smartDecodeResponse, parseContentDispositionFilename } from './encoding.js';
import { cleanInvisibleUnicode } from './text-cleaner.js';
import { classifyResponse } from './block-detector.js';
import { fetchAndExpandSitemap } from './sitemap.js';

/**
 * Compute SHA-256 hex digest of a string using Web Crypto API (Chrome, Firefox, Node 18+).
 */
async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Read a Fetch Response body safely with:
 * - Streaming max byte limit (protects against huge responses like /huge-page 50MB)
 * - Timeout / slow-drip abort (protects against /slow-drip 1 byte/sec)
 * - Tolerance for mismatched/wrong Content-Length headers (/wrong-content-length)
 */
export async function safeReadResponseBody(response, { maxBodyBytes = 5 * 1024 * 1024, timeoutMs = 15000, controller = null } = {}) {
  const chunks = [];
  let totalBytes = 0;
  let truncated = false;
  let timedOut = false;

  if (!response.body || typeof response.body.getReader !== 'function') {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBodyBytes) {
      return { bytes: buf.slice(0, maxBodyBytes), truncated: true, timedOut: false, totalBytes: buf.byteLength };
    }
    return { bytes: buf, truncated: false, timedOut: false, totalBytes: buf.byteLength };
  }

  const reader = response.body.getReader();
  const timer = setTimeout(() => {
    timedOut = true;
    try { reader.cancel(); } catch {}
    if (controller) {
      try { controller.abort(); } catch {}
    }
  }, timeoutMs);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        if (totalBytes + value.byteLength > maxBodyBytes) {
          const remaining = Math.max(0, maxBodyBytes - totalBytes);
          if (remaining > 0) {
            chunks.push(value.slice(0, remaining));
            totalBytes += remaining;
          }
          truncated = true;
          try { await reader.cancel(); } catch {}
          break;
        }
        chunks.push(value);
        totalBytes += value.byteLength;
      }
    }
  } catch (err) {
    if (!timedOut && !truncated) {
      // Some servers send wrong Content-Length causing premature EOF/error after real bytes arrive
      if (totalBytes === 0) throw err;
    }
  } finally {
    clearTimeout(timer);
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { bytes: merged, truncated, timedOut, totalBytes };
}

/**
 * Fetch a URL with manual redirect tracking (chain limit + loop detection + external redirect guard),
 * 429 Retry-After politeness, Basic Auth, Referer, and streaming resilience.
 */
export async function resilientFetch(url, options = {}) {
  const {
    fetchFn = globalThis.fetch.bind(globalThis),
    headers = {},
    method = 'GET',
    body = undefined,
    maxRedirects = 10,
    allowExternalRedirects = false,
    maxBodyBytes = 5 * 1024 * 1024,
    timeoutMs = 15000,
    maxRateLimitRetries = 2,
    basicAuth = null, // { username, password }
    cleanUnicode = true,
  } = options;

  const initialOrigin = new URL(url).origin;
  const reqHeaders = { ...headers };
  if (basicAuth && basicAuth.username !== undefined) {
    const token = btoa(`${basicAuth.username}:${basicAuth.password ?? ''}`);
    reqHeaders['Authorization'] = `Basic ${token}`;
  }

  let currentUrl = url;
  const redirectChain = [];
  const visitedRedirects = new Set([currentUrl]);
  let rateLimitAttempts = 0;

  while (true) {
    const controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), timeoutMs);

    let res;
    try {
      res = await fetchFn(currentUrl, {
        method,
        headers: reqHeaders,
        body,
        redirect: 'manual',
        credentials: 'include',
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(connectTimer);
      return {
        ok: false,
        status: 0,
        url: currentUrl,
        initialUrl: url,
        redirectChain,
        error: err.name === 'AbortError' ? 'timeout' : String(err.message || err),
        timedOut: err.name === 'AbortError',
      };
    }
    clearTimeout(connectTimer);

    // Browsers hide redirect details for redirect:'manual' (opaqueredirect, no Location header).
    // Fall back to following the redirect and inspecting the final URL.
    if (res.type === 'opaqueredirect') {
      try {
        const followCtl = new AbortController();
        const followTimer = setTimeout(() => followCtl.abort(), timeoutMs);
        const followed = await fetchFn(currentUrl, { method, headers: reqHeaders, body, redirect: 'follow', credentials: 'include', signal: followCtl.signal });
        clearTimeout(followTimer);
        const finalUrl = followed.url || currentUrl;
        if (finalUrl !== currentUrl) {
          redirectChain.push({ from: currentUrl, to: finalUrl, status: 'followed' });
        }
        if (!allowExternalRedirects && new URL(finalUrl).origin !== initialOrigin) {
          try { await followed.body?.cancel(); } catch {}
          return {
            ok: false,
            status: followed.status,
            url: finalUrl,
            initialUrl: url,
            redirectChain,
            stoppedReason: 'external_redirect_blocked',
            headers: Object.fromEntries(followed.headers.entries()),
          };
        }
        res = followed;
        currentUrl = finalUrl;
      } catch (err) {
        return { ok: false, status: 0, url: currentUrl, initialUrl: url, redirectChain, error: String(err.message || err) };
      }
    }

    // Handle 429 Too Many Requests with Retry-After politeness
    if (res.status === 429 && rateLimitAttempts < maxRateLimitRetries) {
      const retryAfter = parseInt(res.headers.get('retry-after') || '1', 10);
      const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 15) : 1;
      rateLimitAttempts++;
      await sleep(waitSec * 1000);
      continue;
    }

    // Handle 3xx redirects manually
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (location) {
        const nextUrl = new URL(location, currentUrl).toString();
        redirectChain.push({ from: currentUrl, to: nextUrl, status: res.status });

        if (!allowExternalRedirects && new URL(nextUrl).origin !== initialOrigin) {
          return {
            ok: false,
            status: res.status,
            url: nextUrl,
            initialUrl: url,
            redirectChain,
            stoppedReason: 'external_redirect_blocked',
            headers: Object.fromEntries(res.headers.entries()),
          };
        }

        if (visitedRedirects.has(nextUrl)) {
          return {
            ok: false,
            status: res.status,
            url: nextUrl,
            initialUrl: url,
            redirectChain,
            stoppedReason: 'redirect_loop_detected',
            headers: Object.fromEntries(res.headers.entries()),
          };
        }

        if (redirectChain.length > maxRedirects) {
          return {
            ok: false,
            status: res.status,
            url: nextUrl,
            initialUrl: url,
            redirectChain,
            stoppedReason: 'max_redirects_exceeded',
            headers: Object.fromEntries(res.headers.entries()),
          };
        }

        visitedRedirects.add(nextUrl);
        currentUrl = nextUrl;
        continue;
      }
    }

    // Read body safely with size cap & slow-drip timeout
    const { bytes, truncated, timedOut, totalBytes } = await safeReadResponseBody(res, {
      maxBodyBytes,
      timeoutMs,
      controller,
    });

    const respHeaders = Object.fromEntries(res.headers.entries());
    const contentType = res.headers.get('content-type') || '';
    const contentDisp = parseContentDispositionFilename(res.headers.get('content-disposition'));

    const isTextLike = /text\/|json|xml|javascript|html|xhtml/i.test(contentType) || !contentType;
    let decoded = { text: '', detectedEncoding: 'binary', declaredEncoding: null, headerMismatch: false, hadInvalidUtf8: false };
    let cleanedText = '';
    let unicodeRemoved = 0;

    if (isTextLike) {
      decoded = smartDecodeResponse(bytes, contentType);
      if (cleanUnicode) {
        const cleanRes = cleanInvisibleUnicode(decoded.text);
        cleanedText = cleanRes.cleaned;
        unicodeRemoved = cleanRes.removedCount;
      } else {
        cleanedText = decoded.text;
      }
    }

    const classification = classifyResponse({
      status: res.status,
      url: currentUrl,
      initialUrl: url,
      headers: respHeaders,
      body: isTextLike ? decoded.text.slice(0, 8192) : '',
    });

    return {
      ok: res.ok && !timedOut,
      status: res.status,
      url: currentUrl,
      initialUrl: url,
      headers: respHeaders,
      contentType,
      contentDisposition: contentDisp,
      bytes,
      totalBytes,
      truncated,
      timedOut,
      text: decoded.text,
      cleanedText,
      unicodeRemoved,
      encoding: {
        detected: decoded.detectedEncoding,
        declared: decoded.declaredEncoding,
        headerMismatch: decoded.headerMismatch,
        hadInvalidUtf8: decoded.hadInvalidUtf8,
      },
      redirectChain,
      classification,
      rateLimitRetriesUsed: rateLimitAttempts,
    };
  }
}

/**
 * Polite, Standards-Compliant Crawler.
 */
export class AFWCrawler {
  constructor(options = {}) {
    this.options = {
      userAgent: 'AFWScrapingTool/1.0',
      maxPages: 25,
      maxDepth: 3,
      respectRobotsTxt: true,
      respectCrawlDelay: true,
      respectMetaRobots: true,
      allowExternalRedirects: false,
      stayOnOrigin: true,
      upgradeHttpToHttps: true,
      deduplicateContent: true,
      maxBodyBytes: 2 * 1024 * 1024,
      timeoutMs: 12000,
      headers: {},
      basicAuth: null,
      fetchFn: globalThis.fetch.bind(globalThis),
      onProgress: null,
      ...options,
    };

    this.robotsCache = new Map(); // origin -> parsed robots.txt
    this.lastFetchByOrigin = new Map(); // origin -> timestamp
    this.trapDetector = new TrapDetector();
    this.visitedUrls = new Set();
    this.contentHashes = new Map(); // sha256 -> first canonical URL
    this.aborted = false;
  }

  stop() {
    this.aborted = true;
  }

  async _getRobots(origin) {
    if (this.robotsCache.has(origin)) return this.robotsCache.get(origin);
    try {
      const res = await this.options.fetchFn(`${origin}/robots.txt`);
      if (res.ok) {
        const text = await res.text();
        const parsed = parseRobotsTxt(text);
        this.robotsCache.set(origin, parsed);
        return parsed;
      }
    } catch {
      // no robots.txt
    }
    const empty = parseRobotsTxt('');
    this.robotsCache.set(origin, empty);
    return empty;
  }

  async _enforceCrawlDelay(origin, delaySec) {
    if (!this.options.respectCrawlDelay || !delaySec || delaySec <= 0) return;
    const last = this.lastFetchByOrigin.get(origin) || 0;
    const elapsed = Date.now() - last;
    const waitMs = delaySec * 1000 - elapsed;
    if (waitMs > 0) {
      await sleep(waitMs);
    }
  }

  /**
   * Crawl starting from one or more seed URLs.
   * @param {string|string[]} startUrls
   */
  async crawl(startUrls) {
    const seeds = Array.isArray(startUrls) ? startUrls : [startUrls];
    const startOrigin = new URL(seeds[0]).origin;
    const queue = seeds.map((u) => ({ url: u, depth: 0, source: 'seed' }));

    const results = [];
    const skipped = [];

    while (queue.length > 0 && results.length < this.options.maxPages && !this.aborted) {
      const item = queue.shift();
      const normalized = normalizeUrl(item.url, undefined, {
        stripFragment: true,
        stripTracking: true,
        upgradeHttpToHttps: this.options.upgradeHttpToHttps,
      });

      if (!normalized || this.visitedUrls.has(normalized)) continue;

      const uObj = new URL(normalized);
      if (this.options.stayOnOrigin && uObj.origin !== startOrigin) {
        skipped.push({ url: item.url, reason: 'external_origin' });
        continue;
      }

      // Check crawler traps on the raw URL before normalization stripped sid!
      const trap = this.trapDetector.check(item.url);
      if (trap.isTrap) {
        skipped.push({ url: item.url, reason: `trap:${trap.reason}` });
        continue;
      }

      // Check robots.txt compliance
      let crawlDelaySec = 0;
      if (this.options.respectRobotsTxt) {
        const robots = await this._getRobots(uObj.origin);
        const evalRes = evaluateRobots(robots, normalized, this.options.userAgent);
        if (!evalRes.allowed) {
          skipped.push({ url: normalized, reason: 'robots_disallowed' });
          continue;
        }
        crawlDelaySec = evalRes.crawlDelaySec;
      }

      this.visitedUrls.add(normalized);
      await this._enforceCrawlDelay(uObj.origin, crawlDelaySec);
      this.lastFetchByOrigin.set(uObj.origin, Date.now());

      const resp = await resilientFetch(normalized, {
        fetchFn: this.options.fetchFn,
        headers: {
          'User-Agent': this.options.userAgent,
          ...this.options.headers,
        },
        allowExternalRedirects: this.options.allowExternalRedirects,
        maxBodyBytes: this.options.maxBodyBytes,
        timeoutMs: this.options.timeoutMs,
        basicAuth: this.options.basicAuth,
      });

      // Evaluate meta robots & X-Robots-Tag
      const pageRobots = parsePageRobotsDirectives(
        resp.text || '',
        resp.headers?.['x-robots-tag'] || null
      );

      // Discover links & canonical
      const discovery = discoverLinksFromHtml(
        resp.text || '',
        resp.url || normalized,
        resp.headers?.['link'] || null
      );

      // Content deduplication
      let isDuplicateContent = false;
      let duplicateOf = null;
      if (this.options.deduplicateContent && resp.cleanedText) {
        const hash = await sha256Hex(resp.cleanedText.replace(/\s+/g, ' ').trim());
        if (this.contentHashes.has(hash)) {
          isDuplicateContent = true;
          duplicateOf = this.contentHashes.get(hash);
        } else {
          this.contentHashes.set(hash, discovery.canonical || resp.url || normalized);
        }
      }

      const indexed = !(this.options.respectMetaRobots && pageRobots.noindex) && !isDuplicateContent;

      const pageRecord = {
        url: resp.url || normalized,
        requestedUrl: item.url,
        canonicalUrl: discovery.canonical,
        depth: item.depth,
        status: resp.status,
        ok: resp.ok,
        indexed,
        isDuplicateContent,
        duplicateOf,
        robotsDirectives: pageRobots,
        classification: resp.classification,
        encoding: resp.encoding,
        truncated: resp.truncated,
        timedOut: resp.timedOut,
        stoppedReason: resp.stoppedReason || null,
        redirectChain: resp.redirectChain || [],
        linksFound: discovery.links.length,
        hiddenJsonCount: discovery.hiddenJson.length,
        unicodeRemoved: resp.unicodeRemoved || 0,
        title: (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(resp.cleanedText || '')?.[1] || '').trim(),
      };

      results.push(pageRecord);
      if (this.options.onProgress) {
        this.options.onProgress({
          crawled: results.length,
          queued: queue.length,
          skipped: skipped.length,
          lastPage: pageRecord,
        });
      }

      // Enqueue discovered links unless nofollow or maxDepth reached
      const shouldFollow = !(this.options.respectMetaRobots && pageRobots.nofollow) && item.depth < this.options.maxDepth;
      if (shouldFollow && resp.ok) {
        for (const link of discovery.links) {
          queue.push({ url: link.url, depth: item.depth + 1, source: link.source });
        }
      }
    }

    return {
      startUrls: seeds,
      pagesCrawled: results.length,
      pagesSkipped: skipped.length,
      results,
      skipped,
    };
  }

  /**
   * Load seed URLs from a sitemap (supports XML, Sitemap Index, and .xml.gz).
   */
  async loadSitemap(sitemapUrl, opts = {}) {
    return fetchAndExpandSitemap(sitemapUrl, {
      fetchFn: this.options.fetchFn,
      ...opts,
    });
  }
}
