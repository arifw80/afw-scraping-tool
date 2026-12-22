/**
 * AFW Robots.txt, Meta Robots, and X-Robots-Tag Compliance Engine.
 */

/**
 * Parse a robots.txt file into structured rules.
 * @param {string} content
 */
export function parseRobotsTxt(content) {
  const groups = [];
  const sitemaps = [];
  let currentGroup = null;

  const lines = (content || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) {
      currentGroup = null;
      continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;

    const field = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (field === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }

    if (field === 'user-agent') {
      if (!currentGroup || currentGroup.rules.length > 0 || currentGroup.crawlDelay !== null) {
        currentGroup = { agents: [], rules: [], crawlDelay: null };
        groups.push(currentGroup);
      }
      currentGroup.agents.push(value.toLowerCase());
    } else if (currentGroup) {
      if (field === 'disallow' || field === 'allow') {
        if (value !== '') {
          currentGroup.rules.push({ type: field, pattern: value });
        }
      } else if (field === 'crawl-delay') {
        const delay = parseFloat(value);
        if (!Number.isNaN(delay) && delay >= 0) {
          currentGroup.crawlDelay = delay;
        }
      }
    }
  }

  return { groups, sitemaps };
}

/**
 * Match a URL path against a robots.txt pattern (supports * and $ wildcards).
 */
function matchRobotsPattern(path, pattern) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const endAnchored = pattern.endsWith('$');
  const regexStr = endAnchored
    ? '^' + escaped.slice(0, -2) + '$'
    : '^' + escaped;
  try {
    return new RegExp(regexStr).test(path);
  } catch {
    return path.startsWith(pattern);
  }
}

/**
 * Select the most specific matching User-Agent group from parsed robots.txt.
 */
function selectGroup(parsed, userAgent = '*') {
  const ua = userAgent.toLowerCase();
  let best = null;
  let bestLen = -1;

  for (const group of parsed.groups) {
    for (const agent of group.agents) {
      if (agent === '*') {
        if (bestLen < 0) {
          best = group;
          bestLen = 0;
        }
      } else if (ua.includes(agent) && agent.length > bestLen) {
        best = group;
        bestLen = agent.length;
      }
    }
  }
  return best;
}

/**
 * Check if a URL path is allowed by robots.txt and return applicable Crawl-delay (in seconds).
 * @param {ReturnType<typeof parseRobotsTxt>} parsed
 * @param {string} urlOrPath
 * @param {string} [userAgent]
 * @returns {{ allowed: boolean, crawlDelaySec: number, matchedRule: object|null }}
 */
export function evaluateRobots(parsed, urlOrPath, userAgent = 'AFWScrapingTool') {
  let path = urlOrPath;
  try {
    if (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://')) {
      const u = new URL(urlOrPath);
      path = u.pathname + u.search;
    }
  } catch {
    // treat as path
  }

  const group = selectGroup(parsed, userAgent);
  if (!group) {
    return { allowed: true, crawlDelaySec: 0, matchedRule: null };
  }

  // RFC 9309: longest matching rule wins; Allow wins over Disallow on tie.
  let bestRule = null;
  for (const rule of group.rules) {
    if (matchRobotsPattern(path, rule.pattern)) {
      if (
        !bestRule ||
        rule.pattern.length > bestRule.pattern.length ||
        (rule.pattern.length === bestRule.pattern.length && rule.type === 'allow')
      ) {
        bestRule = rule;
      }
    }
  }

  return {
    allowed: bestRule ? bestRule.type === 'allow' : true,
    crawlDelaySec: group.crawlDelay || 0,
    matchedRule: bestRule,
  };
}

/**
 * Parse robots directives from HTML <meta name="robots"> and HTTP X-Robots-Tag headers.
 * @param {string} html
 * @param {string|null} xRobotsTagHeader
 * @returns {{ noindex: boolean, nofollow: boolean, directives: string[] }}
 */
export function parsePageRobotsDirectives(html = '', xRobotsTagHeader = null) {
  const directives = new Set();

  // Extract from HTML <meta name="robots" content="...">
  const metaRegex = /<meta\b[^>]*\bname\s*=\s*["']?robots["']?[^>]*>/gi;
  let match;
  while ((match = metaRegex.exec(html)) !== null) {
    const tag = match[0];
    const contentMatch = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (contentMatch) {
      for (const token of contentMatch[1].split(/[,\s]+/)) {
        if (token) directives.add(token.trim().toLowerCase());
      }
    }
  }

  // Extract from X-Robots-Tag header
  if (xRobotsTagHeader) {
    for (const part of xRobotsTagHeader.split(/[,;\s]+/)) {
      const token = part.trim().toLowerCase();
      if (token) directives.add(token);
    }
  }

  const none = directives.has('none');
  return {
    noindex: none || directives.has('noindex'),
    nofollow: none || directives.has('nofollow'),
    directives: [...directives],
  };
}
