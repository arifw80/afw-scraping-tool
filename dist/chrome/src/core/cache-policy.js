/**
 * AFW Origin-Aware HTTP Cache & Byte-Range Fragment Policy Engine.
 * Correctly handles:
 * - Vary: Origin (keys cache entries by request Origin)
 * - Concrete Access-Control-Allow-Origin without Vary: Origin (still keys by Origin!)
 * - Byte-Range fragments: only stores fragments when response has a STRONG ETag
 *   (refuses weak ETags like W/"..." per RFC 9110 §14.2)
 * - CORS Byte-Range fragments: keys stored byte-range slices by Origin as well as URL + ETag
 */

export function isStrongEtag(etag) {
  if (!etag || typeof etag !== 'string') return false;
  const trimmed = etag.trim();
  if (trimmed.startsWith('W/') || trimmed.startsWith('w/')) return false;
  return trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2;
}

export class OriginAwareCache {
  constructor() {
    /** @type {Map<string, { body: Uint8Array, headers: Record<string, string>, originKey: string|null }>} */
    this.entries = new Map();
    /** @type {Map<string, { etag: string, originKey: string|null, ranges: Map<string, Uint8Array> }>} */
    this.rangeEntries = new Map();
  }

  /**
   * Determine if a response must be keyed by request Origin.
   */
  requiresOriginKey(headers = {}) {
    const lower = {};
    for (const [k, v] of Object.entries(headers)) {
      lower[k.toLowerCase()] = String(v);
    }

    const vary = (lower['vary'] || '').toLowerCase();
    if (vary.split(',').some((t) => t.trim() === 'origin' || t.trim() === '*')) {
      return true;
    }

    // Concrete ACAO (not '*') makes the response origin-specific even without Vary: Origin!
    const acao = (lower['access-control-allow-origin'] || '').trim();
    if (acao && acao !== '*') {
      return true;
    }

    return false;
  }

  _makeKey(url, origin, originScoped) {
    return originScoped ? `${url}::origin=${origin || 'null'}` : `${url}::origin=*`;
  }

  /**
   * Store a full response in cache.
   */
  put(url, requestOrigin, responseHeaders, bodyBytes) {
    const originScoped = this.requiresOriginKey(responseHeaders);
    const key = this._makeKey(url, requestOrigin, originScoped);
    this.entries.set(key, {
      body: bodyBytes instanceof Uint8Array ? bodyBytes : new Uint8Array(bodyBytes),
      headers: { ...responseHeaders },
      originScoped,
      originKey: originScoped ? requestOrigin : '*',
    });
    return { stored: true, originScoped, key };
  }

  /**
   * Retrieve a full response from cache for a given URL and requesting Origin.
   */
  get(url, requestOrigin) {
    // Check origin-scoped entry first, then wildcard entry
    const scopedKey = this._makeKey(url, requestOrigin, true);
    if (this.entries.has(scopedKey)) {
      return this.entries.get(scopedKey);
    }
    const sharedKey = this._makeKey(url, requestOrigin, false);
    if (this.entries.has(sharedKey)) {
      return this.entries.get(sharedKey);
    }
    return null;
  }

  /**
   * Store a 206 Partial Content byte-range fragment.
   * Refuses storage if ETag is missing or weak (W/"...").
   * Keys by Origin whenever CORS / Vary: Origin / concrete ACAO applies.
   */
  putRangeFragment(url, requestOrigin, rangeHeader, responseHeaders, sliceBytes) {
    const lower = {};
    for (const [k, v] of Object.entries(responseHeaders || {})) {
      lower[k.toLowerCase()] = String(v);
    }

    const etag = lower['etag'];
    if (!isStrongEtag(etag)) {
      return { stored: false, reason: 'weak_or_missing_etag' };
    }

    const originScoped = this.requiresOriginKey(responseHeaders) || Boolean(requestOrigin);
    const key = this._makeKey(url, requestOrigin, originScoped);

    let entry = this.rangeEntries.get(key);
    if (!entry || entry.etag !== etag) {
      entry = { etag, originKey: originScoped ? requestOrigin : '*', ranges: new Map() };
      this.rangeEntries.set(key, entry);
    }

    entry.ranges.set(rangeHeader, sliceBytes instanceof Uint8Array ? sliceBytes : new Uint8Array(sliceBytes));
    return { stored: true, originScoped, key, etag };
  }

  /**
   * Retrieve a stored byte-range fragment.
   */
  getRangeFragment(url, requestOrigin, rangeHeader) {
    const scopedKey = this._makeKey(url, requestOrigin, true);
    const scoped = this.rangeEntries.get(scopedKey);
    if (scoped && scoped.ranges.has(rangeHeader)) {
      return { bytes: scoped.ranges.get(rangeHeader), etag: scoped.etag, originKey: scoped.originKey };
    }
    const sharedKey = this._makeKey(url, requestOrigin, false);
    const shared = this.rangeEntries.get(sharedKey);
    if (shared && shared.ranges.has(rangeHeader)) {
      return { bytes: shared.ranges.get(rangeHeader), etag: shared.etag, originKey: shared.originKey };
    }
    return null;
  }
}
