/**
 * AFW Text Cleaner & AI Content Obfuscation Neutralizer.
 * Removes invisible Unicode format/control/tag/surrogate/private-use characters
 * (such as zero-width spaces, invisible math operators, bidi overrides, and
 * Unicode Tag prompt-injection blocks U+E0000-U+E007F) while preserving visible text.
 */

// Matches Unicode categories Cf (Format), Cs (Surrogate), Co (Private Use),
// Unicode Tag block (U+E0000..U+E007F), Variation Selectors Supplement,
// and control characters except standard whitespace (\t, \n, \r).
const INVISIBLE_UNICODE_REGEX = /[\p{Cf}\p{Cs}\p{Co}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

/**
 * Clean AI-obfuscated text by stripping invisible Unicode characters.
 * @param {string} input
 * @param {{ preserveNewlines?: boolean, collapseWhitespace?: boolean }} [options]
 * @returns {{ cleaned: string, originalLength: number, cleanedLength: number, removedCount: number, obfuscationRatio: number }}
 */
export function cleanInvisibleUnicode(input, options = {}) {
  const { preserveNewlines = true, collapseWhitespace = false } = options;
  if (typeof input !== 'string') {
    return {
      cleaned: '',
      originalLength: 0,
      cleanedLength: 0,
      removedCount: 0,
      obfuscationRatio: 0,
    };
  }

  const originalLength = input.length;
  let cleaned = input.replace(INVISIBLE_UNICODE_REGEX, '');

  if (!preserveNewlines) {
    cleaned = cleaned.replace(/[\r\n\t]+/g, ' ');
  }
  if (collapseWhitespace) {
    cleaned = cleaned.replace(/[ \t]+/g, ' ').trim();
  }

  const cleanedLength = cleaned.length;
  const removedCount = originalLength - cleanedLength;
  const obfuscationRatio = originalLength > 0 ? removedCount / originalLength : 0;

  return {
    cleaned,
    originalLength,
    cleanedLength,
    removedCount,
    obfuscationRatio,
  };
}

/**
 * Detect whether a string contains significant invisible Unicode obfuscation.
 */
export function detectObfuscation(input) {
  const stats = cleanInvisibleUnicode(input);
  return {
    isObfuscated: stats.removedCount > 0,
    ...stats,
  };
}
