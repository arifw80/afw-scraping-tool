/**
 * AFW URL Normalization, Canonicalization, and Crawler Trap Detection.
 * Handles:
 * - Fragment collapsing (#section -> stripped)
 * - Mixed HTTP/HTTPS normalization (prefer HTTPS when canonicalizing)
 * - Tracking parameter stripping (utm_*, session, sid, fbclid, gclid, etc.)
 * - <base href> relative URL resolution
 * - Session ID Vortex trap detection
 * - Infinite Calendar trap detection
 */

const DEFAULT_TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'fbclid', 'gclid', 'msclkid', 'mc_cid', 'mc_eid', 'ref', '_ga', '_gl',
  'session', 'sessionid', 'session_id', 'sid', 'jsessionid', 'phpsessid',
]);

/**
 * Normalize a URL for deduplication and crawling.
 * @param {string} rawUrl
 * @param {string} [baseUrl]
 * @param {{ stripFragment?: boolean, stripTracking?: boolean, upgradeHttpToHttps?: boolean, sortParams?: boolean }} [options]
 * @returns {string|null}
 */
export function normalizeUrl(rawUrl, baseUrl = undefined, options = {}) {
  const {
    stripFragment = true,
    stripTracking = true,
    upgradeHttpToHttps = false,
    sortParams = true,
  } = options;

  try {
    const u = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);

    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return null;
    }

    if (upgradeHttpToHttps && u.protocol === 'http:') {
      u.protocol = 'https:';
    }

    // Lowercase host, remove default ports
    u.hostname = u.hostname.toLowerCase();
    if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
      u.port = '';
    }

    // Collapse fragment
    if (stripFragment) {
      u.hash = '';
    }

    // Strip tracking params
    if (stripTracking) {
      for (const key of [...u.searchParams.keys()]) {
        if (DEFAULT_TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith('utm_')) {
          u.searchParams.delete(key);
        }
      }
    }

    // Sort query parameters for canonical form
    if (sortParams) {
      const entries = [...u.searchParams.entries()].sort((a, b) =>
        a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])
      );
      u.search = '';
      for (const [k, v] of entries) {
        u.searchParams.append(k, v);
      }
    }

    // Normalize trailing slash on non-root paths
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.replace(/\/+$/, '');
    }

    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Resolve a relative URL taking into account an optional HTML <base href="..."> tag.
 */
export function resolveUrlWithBase(href, pageUrl, baseHref = null) {
  try {
    const effectiveBase = baseHref ? new URL(baseHref, pageUrl).toString() : pageUrl;
    return new URL(href, effectiveBase).toString();
  } catch {
    return null;
  }
}

/**
 * Stateful Crawler Trap Detector.
 * Detects:
 * 1. Session ID Vortex: same path generating many distinct session/sid/token query parameter values.
 * 2. Infinite Calendar: repeating date-based path patterns (/YYYY/MM or /calendar/YYYY/MM/DD) exceeding threshold.
 * 3. Path depth explosion / repeating path segments (/a/b/a/b/...).
 */
export class TrapDetector {
  constructor(options = {}) {
    this.maxVariantsPerPath = options.maxVariantsPerPath ?? 5;
    this.maxCalendarPages = options.maxCalendarPages ?? 6;
    this.maxPathDepth = options.maxPathDepth ?? 12;

    // Map<origin+pathname, Set<queryString>>
    this.pathVariants = new Map();
    // Map<calendarPrefix, number>
    this.calendarHits = new Map();
  }

  /**
   * Check whether a URL is a crawler trap.
   * @param {string} urlStr
   * @returns {{ isTrap: boolean, reason: string|null }}
   */
  check(urlStr) {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      return { isTrap: true, reason: 'invalid_url' };
    }

    // 1. Session ID Vortex check (explicit session-like params or exploding query variants on same path)
    const sessionParamKeys = ['sid', 'session', 'sessionid', 'session_id', 'jsessionid', 'phpsessid'];
    for (const k of u.searchParams.keys()) {
      if (sessionParamKeys.includes(k.toLowerCase())) {
        const key = `${u.origin}${u.pathname}`;
        if (!this.pathVariants.has(key)) this.pathVariants.set(key, new Set());
        const set = this.pathVariants.get(key);
        set.add(u.search);
        if (set.size > 1) {
          return { isTrap: true, reason: 'session_id_vortex' };
        }
      }
    }

    // Generic query explosion on same path
    if (u.search) {
      const pathKey = `${u.origin}${u.pathname}`;
      if (!this.pathVariants.has(pathKey)) this.pathVariants.set(pathKey, new Set());
      const variants = this.pathVariants.get(pathKey);
      variants.add(u.search);
      if (variants.size > this.maxVariantsPerPath) {
        return { isTrap: true, reason: 'query_vortex' };
      }
    }

    // 2. Infinite Calendar pattern: /YYYY/MM or /YYYY/MM/DD or ?year=YYYY&month=MM
    const calMatch = /^(.*?)\/(19\d\d|20\d\d|21\d\d)\/(0?[1-9]|1[0-2])(?:\/(0?[1-9]|[12]\d|3[01]))?\/?$/.exec(u.pathname);
    if (calMatch) {
      const prefix = `${u.origin}${calMatch[1] || '/calendar'}`;
      const count = (this.calendarHits.get(prefix) || 0) + 1;
      this.calendarHits.set(prefix, count);
      if (count > this.maxCalendarPages) {
        return { isTrap: true, reason: 'infinite_calendar' };
      }
    }

    // 3. Repeating path segments or excessive depth
    const segments = u.pathname.split('/').filter(Boolean);
    if (segments.length > this.maxPathDepth) {
      return { isTrap: true, reason: 'excessive_depth' };
    }
    const segCounts = new Map();
    for (const s of segments) {
      const c = (segCounts.get(s) || 0) + 1;
      if (c >= 4) {
        return { isTrap: true, reason: 'repeating_path_segments' };
      }
      segCounts.set(s, c);
    }

    return { isTrap: false, reason: null };
  }
}
