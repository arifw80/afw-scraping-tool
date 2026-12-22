/**
 * AFW Block, Anti-Bot, Challenge & Redirect Classifier.
 * Detects:
 * - HTTP 403/429/503 block responses (Cloudflare, DataDome, Akamai, custom challenges)
 * - Soft-200 block pages (e.g., redirected to /blocked or "You have been blocked")
 * - Invalid Referer redirects (/credentials -> /blocked)
 * - Persistent block cookies (e.g. blocked=true)
 * - Basic Auth walls (401 + WWW-Authenticate: Basic)
 * - Cookie consent walls (/needs-consent)
 */

const BLOCK_BODY_PATTERNS = [
  /you have been blocked/i,
  /access denied/i,
  /attention required!\s*\|\s*cloudflare/i,
  /cf-browser-verification|cf-challenge|challenge-platform/i,
  /just a moment\.\.\./i,
  /verify you are human/i,
  /bot\s+detected|antibot|anti-bot/i,
  /request\s+blocked/i,
  /too many requests/i,
];

const BLOCK_URL_PATTERNS = [
  /\/blocked\b/i,
  /\/captcha\b/i,
  /\/challenge\b/i,
  /\/access-denied\b/i,
];

/**
 * Classify an HTTP response to determine if it is blocked, rate-limited, auth-gated, or clean.
 * @param {{
 *   status: number,
 *   url?: string,
 *   initialUrl?: string,
 *   headers?: Record<string, string>,
 *   body?: string,
 *   cookies?: string[]
 * }} response
 */
export function classifyResponse(response) {
  const {
    status = 200,
    url = '',
    initialUrl = '',
    headers = {},
    body = '',
    cookies = [],
  } = response;

  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    lowerHeaders[k.toLowerCase()] = String(v);
  }

  const reasons = [];
  let category = 'clean';
  let blocked = false;

  // 1. Rate Limit (429)
  if (status === 429) {
    blocked = true;
    category = 'rate_limited';
    reasons.push('http_429');
    if (lowerHeaders['retry-after']) {
      reasons.push(`retry_after:${lowerHeaders['retry-after']}`);
    }
  }

  // 2. Basic Auth Wall (401)
  if (status === 401 && /basic/i.test(lowerHeaders['www-authenticate'] || '')) {
    blocked = true;
    category = 'basic_auth_required';
    reasons.push('http_401_basic_auth');
  }

  // 3. Hard Block (403 / 503 with challenge)
  if (status === 403 || status === 503) {
    blocked = true;
    category = 'http_block';
    reasons.push(`http_${status}`);
  }

  // 4. Redirect to block URL (soft-200 block or invalid referer)
  const redirected = Boolean(initialUrl && url && initialUrl !== url);
  if (BLOCK_URL_PATTERNS.some((re) => re.test(url))) {
    blocked = true;
    category = redirected ? 'blocking_redirect' : 'block_page';
    reasons.push('block_url_pattern');
  }

  // 5. Cloudflare / Anti-bot headers
  if (lowerHeaders['cf-mitigated'] === 'challenge' || lowerHeaders['x-antibot']) {
    blocked = true;
    category = 'antibot_challenge';
    reasons.push('antibot_header');
  }

  // 6. Persistent block cookies
  const setCookie = lowerHeaders['set-cookie'] || '';
  const allCookies = [...cookies, ...(setCookie ? [setCookie] : [])].join('; ');
  if (/\b(?:blocked|is_blocked|ban|banned)\s*=\s*(?:1|true|yes)/i.test(allCookies)) {
    blocked = true;
    if (category === 'clean') category = 'persistent_cookie_block';
    reasons.push('persistent_block_cookie');
  }

  // 7. Body text inspection (for soft-200 blocks & Cloudflare HTML fixtures)
  const contentType = (lowerHeaders['content-type'] || '').toLowerCase();
  const isJsonClean = status === 200 && contentType.includes('application/json') && !BLOCK_URL_PATTERNS.some((re) => re.test(url));
  if (!isJsonClean && body) {
    for (const pattern of BLOCK_BODY_PATTERNS) {
      if (pattern.test(body)) {
        blocked = true;
        if (category === 'clean') category = 'soft_block_body';
        reasons.push(`body_match:${pattern.source.slice(0, 30)}`);
        break;
      }
    }
  }

  // 8. Cookie consent redirect check
  if (!blocked && /consent/i.test(url) && redirected) {
    category = 'cookie_consent_required';
    reasons.push('consent_redirect');
  }

  return {
    blocked,
    category,
    status,
    url,
    redirected,
    retryAfterSec: lowerHeaders['retry-after'] ? parseInt(lowerHeaders['retry-after'], 10) || 0 : 0,
    reasons,
  };
}
