/**
 * AFW LocalStorage / SessionStorage Safe Merge & Bomb-Protection Engine.
 * Implements session storage merge across rescrapes:
 * - Enforces a configurable per-key size cap (default 500KB) to reject storage bombs.
 * - Merges new/updated keys into the persisted snapshot.
 * - Propagates key deletions (tombstones) when keys present in baseline are removed.
 */

export const DEFAULT_MAX_VALUE_BYTES = 500 * 1024; // 500 KB

/**
 * Compute UTF-8 byte length of a string.
 */
export function utf8ByteLength(str) {
  if (typeof str !== 'string') return 0;
  return new TextEncoder().encode(str).length;
}

export class StorageSessionManager {
  /**
   * @param {{ maxValueBytes?: number }} [options]
   */
  constructor(options = {}) {
    this.maxValueBytes = options.maxValueBytes ?? DEFAULT_MAX_VALUE_BYTES;
    /** @type {Map<string, Map<string, string>>} origin -> (key -> value) */
    this.store = new Map();
  }

  /**
   * Get stored snapshot object for an origin.
   */
  getSnapshot(origin) {
    const map = this.store.get(origin);
    return map ? Object.fromEntries(map.entries()) : {};
  }

  /**
   * Merge an incoming storage state observed after a page scrape.
   * - Rejects any key whose value exceeds maxValueBytes (bomb protection).
   * - Removes keys that were in the baseline (injected before scrape) but deleted by the page.
   * - Preserves previously stored keys that weren't deleted and adds/updates new keys.
   *
   * @param {string} origin
   * @param {Record<string, string>} observedState - Current localStorage after scrape
   * @param {string[]} [seededKeys] - Keys that were seeded into the page before scrape
   */
  merge(origin, observedState, seededKeys = null) {
    if (!this.store.has(origin)) {
      this.store.set(origin, new Map());
    }
    const current = this.store.get(origin);
    const baselineKeys = seededKeys ?? [...current.keys()];

    const rejected = [];
    const deleted = [];
    const updated = [];

    // 1. Propagate deletions: keys that existed before scrape and are now absent
    for (const key of baselineKeys) {
      if (!(key in observedState)) {
        if (current.has(key)) {
          current.delete(key);
          deleted.push(key);
        }
      }
    }

    // 2. Apply additions / updates with per-key 500KB cap
    for (const [key, val] of Object.entries(observedState || {})) {
      const strVal = String(val);
      const size = utf8ByteLength(strVal);
      if (size > this.maxValueBytes) {
        rejected.push({ key, bytes: size, reason: 'exceeds_cap' });
        continue;
      }
      if (current.get(key) !== strVal) {
        current.set(key, strVal);
        updated.push(key);
      }
    }

    return {
      origin,
      snapshot: this.getSnapshot(origin),
      updated,
      deleted,
      rejected,
    };
  }
}
