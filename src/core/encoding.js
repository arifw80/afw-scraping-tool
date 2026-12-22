/**
 * AFW Smart Encoding & Non-UTF-8 Header Recovery Engine.
 * Handles mismatched Content-Type charsets (e.g. UTF-8 body with latin-1/ascii/cp1252 header,
 * or raw CP1252/ISO-8859-1 body with utf-8 header, or broken UTF-8 sequences)
 * and recovers non-UTF-8 Content-Disposition filenames without U+FFFD corruption.
 */

// Windows-1252 mapping for bytes 0x80..0x9F (where ISO-8859-1 has C1 control chars)
const CP1252_EXTRA = {
  0x80: '\u20AC', // €
  0x82: '\u201A', // ‚
  0x83: '\u0192', // ƒ
  0x84: '\u201E', // „
  0x85: '\u2026', // …
  0x86: '\u2020', // †
  0x87: '\u2021', // ‡
  0x88: '\u02C6', // ˆ
  0x89: '\u2030', // ‰
  0x8A: '\u0160', // Š
  0x8B: '\u2039', // ‹
  0x8C: '\u0152', // Œ
  0x8E: '\u017D', // Ž
  0x91: '\u2018', // ‘
  0x92: '\u2019', // ’
  0x93: '\u201C', // “
  0x94: '\u201D', // ”
  0x95: '\u2022', // •
  0x96: '\u2013', // –
  0x97: '\u2014', // —
  0x98: '\u02DC', // ˜
  0x99: '\u2122', // ™
  0x9A: '\u0161', // š
  0x9B: '\u203A', // ›
  0x9C: '\u0153', // œ
  0x9E: '\u017E', // ž
  0x9F: '\u0178', // Ÿ
};

/**
 * Decode a Uint8Array using strict UTF-8; returns null if any invalid UTF-8 byte sequence exists.
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
export function tryDecodeStrictUtf8(bytes) {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Decode bytes as Windows-1252 (CP1252), which is a strict superset of printable ISO-8859-1.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodeCp1252(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x80 && b <= 0x9F && CP1252_EXTRA[b]) {
      out += CP1252_EXTRA[b];
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

/**
 * Decode bytes as pure ISO-8859-1 (Latin-1).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodeLatin1(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Inspect bytes to distinguish CP1252 vs ISO-8859-1 vs broken UTF-8.
 */
function hasCp1252SmartBytes(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x80 && b <= 0x9F && CP1252_EXTRA[b]) {
      return true;
    }
  }
  return false;
}

/**
 * Detect if bytes contain valid multi-byte UTF-8 sequences (non-ASCII).
 */
function countMultiByteUtf8Chars(bytes) {
  let validSeqs = 0;
  let invalidSeqs = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) continue;
    if ((b & 0xE0) === 0xC0 && b >= 0xC2 && i + 1 < bytes.length && (bytes[i + 1] & 0xC0) === 0x80) {
      validSeqs++;
      i += 1;
    } else if ((b & 0xF0) === 0xE0 && i + 2 < bytes.length && (bytes[i + 1] & 0xC0) === 0x80 && (bytes[i + 2] & 0xC0) === 0x80) {
      validSeqs++;
      i += 2;
    } else if ((b & 0xF8) === 0xF0 && b <= 0xF4 && i + 3 < bytes.length && (bytes[i + 1] & 0xC0) === 0x80 && (bytes[i + 2] & 0xC0) === 0x80 && (bytes[i + 3] & 0xC0) === 0x80) {
      validSeqs++;
      i += 3;
    } else {
      invalidSeqs++;
    }
  }
  return { validSeqs, invalidSeqs };
}

/**
 * Extract charset from a Content-Type header string.
 * @param {string|null} contentType
 * @returns {string|null}
 */
export function parseCharsetFromHeader(contentType) {
  if (!contentType) return null;
  const match = /charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Smartly decode an HTTP response body, detecting lying Content-Type headers.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {string|null} contentTypeHeader
 * @returns {{ text: string, detectedEncoding: string, declaredEncoding: string|null, headerMismatch: boolean, hadInvalidUtf8: boolean }}
 */
export function smartDecodeResponse(buffer, contentTypeHeader = null) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const declared = parseCharsetFromHeader(contentTypeHeader);

  // 1. Check for UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      text,
      detectedEncoding: 'utf-8',
      declaredEncoding: declared,
      headerMismatch: Boolean(declared && declared !== 'utf-8' && declared !== 'utf8'),
      hadInvalidUtf8: false,
    };
  }

  // 2. Try strict UTF-8 first — if the entire payload is valid UTF-8 and contains
  // multi-byte UTF-8 characters (or is pure ASCII), UTF-8 is almost certainly the true encoding
  // even if the header claims latin-1, ascii, or windows-1252.
  const strictUtf8 = tryDecodeStrictUtf8(bytes);
  if (strictUtf8 !== null) {
    const hasHighBytes = bytes.some((b) => b >= 0x80);
    const detected = 'utf-8';
    const mismatch = Boolean(
      hasHighBytes &&
      declared &&
      !['utf-8', 'utf8'].includes(declared)
    );
    return {
      text: strictUtf8,
      detectedEncoding: detected,
      declaredEncoding: declared,
      headerMismatch: mismatch,
      hadInvalidUtf8: false,
    };
  }

  // 3. Not valid strict UTF-8!
  // Check whether it's predominantly UTF-8 with some intentionally broken/truncated sequences,
  // OR if it's legacy CP1252 / ISO-8859-1 raw bytes.
  const { validSeqs, invalidSeqs } = countMultiByteUtf8Chars(bytes);
  const hasCp1252 = hasCp1252SmartBytes(bytes);

  // If there are valid multi-byte UTF-8 sequences AND it's not CP1252 smart bytes,
  // or valid UTF-8 sequences outnumber invalid ones significantly, decode as lossy UTF-8.
  if (validSeqs > 0 && validSeqs >= invalidSeqs && !hasCp1252) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      text,
      detectedEncoding: 'utf-8-lossy',
      declaredEncoding: declared,
      headerMismatch: false,
      hadInvalidUtf8: true,
    };
  }

  // Otherwise, recover legacy single-byte encoding (CP1252 if 0x80-0x9F smart chars present, else ISO-8859-1)
  if (hasCp1252) {
    return {
      text: decodeCp1252(bytes),
      detectedEncoding: 'windows-1252',
      declaredEncoding: declared,
      headerMismatch: Boolean(declared && !['windows-1252', 'cp1252'].includes(declared)),
      hadInvalidUtf8: true,
    };
  }

  return {
    text: decodeLatin1(bytes),
    detectedEncoding: 'iso-8859-1',
    declaredEncoding: declared,
    headerMismatch: Boolean(declared && !['iso-8859-1', 'latin1', 'latin-1'].includes(declared)),
    hadInvalidUtf8: true,
  };
}

/**
 * Recover non-UTF-8 filename from a Content-Disposition header value.
 * In Fetch API, HTTP header values are decoded as ISO-8859-1 (byte-for-byte into U+0000..U+00FF),
 * so raw CP1252 bytes like 0x92 appear as charCode 0x92 instead of U+2019 (’).
 * This function recovers RFC 5987 filename*, UTF-8 bytes, CP1252 bytes, and Latin-1 bytes cleanly.
 *
 * @param {string|null} headerValue
 * @returns {{ filename: string|null, disposition: string|null, recoveredEncoding: string|null }}
 */
export function parseContentDispositionFilename(headerValue) {
  if (!headerValue) {
    return { filename: null, disposition: null, recoveredEncoding: null };
  }

  const dispMatch = /^\s*([^;]+)/.exec(headerValue);
  const disposition = dispMatch ? dispMatch[1].trim().toLowerCase() : null;

  // 1. Check RFC 5987 filename*=charset'lang'encoded
  const extMatch = /filename\*\s*=\s*([^;\r\n]+)/i.exec(headerValue);
  if (extMatch) {
    const raw = extMatch[1].trim().replace(/^["']|["']$/g, '');
    const parts = raw.split("'");
    if (parts.length >= 3) {
      const encoded = parts.slice(2).join("'");
      try {
        return {
          filename: decodeURIComponent(encoded),
          disposition,
          recoveredEncoding: parts[0].toLowerCase() || 'utf-8',
        };
      } catch {
        // fall through
      }
    }
  }

  // 2. Standard filename="..." or filename=...
  const stdMatch = /filename\s*=\s*(?:"([^"]*)"|([^;\r\n]+))/i.exec(headerValue);
  if (!stdMatch) {
    return { filename: null, disposition, recoveredEncoding: null };
  }

  const rawName = (stdMatch[1] !== undefined ? stdMatch[1] : stdMatch[2]).trim();

  // Check if all code points fit in 0..255 (Fetch API ISO-8859-1 byte string)
  let allByteRange = true;
  const bytes = new Uint8Array(rawName.length);
  for (let i = 0; i < rawName.length; i++) {
    const code = rawName.charCodeAt(i);
    if (code > 0xFF) {
      allByteRange = false;
      break;
    }
    bytes[i] = code;
  }

  if (!allByteRange) {
    // Already decoded to Unicode (e.g. from browser UI)
    return { filename: rawName, disposition, recoveredEncoding: 'unicode' };
  }

  // Try strict UTF-8 first
  const utf8 = tryDecodeStrictUtf8(bytes);
  if (utf8 !== null && bytes.some((b) => b >= 0x80)) {
    return { filename: utf8, disposition, recoveredEncoding: 'utf-8' };
  }

  // If it contains CP1252 smart bytes (0x80..0x9F), recover via CP1252
  if (hasCp1252SmartBytes(bytes)) {
    return { filename: decodeCp1252(bytes), disposition, recoveredEncoding: 'windows-1252' };
  }

  // Pure ASCII or Latin-1
  const hasHigh = bytes.some((b) => b >= 0x80);
  return {
    filename: decodeLatin1(bytes),
    disposition,
    recoveredEncoding: hasHigh ? 'iso-8859-1' : 'ascii',
  };
}
