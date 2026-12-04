// What the browser reader may do. Plain JavaScript with no imports, because it runs in two places:
//  - the PreToolUse hook (browser-guard.mjs), which blocks a call before Chrome sees it, and
//  - the server, which re-checks every tool call it sees in the reader's output and kills the run on a violation.
//
// Default deny. A tool must be listed, may only use the arguments listed for it, and may only navigate to a URL
// that is in the policy, spelled exactly (query strings, fragments, credentials and other hosts all fail).
// There is no click, typing, scripting, network or console access, and no browser_batch (it hides calls inside one call).

const CHROME = 'mcp__claude-in-chrome__';

/** tool name -> the arguments it may carry */
export const ALLOWED_TOOLS = {
  ToolSearch: ['query', 'max_results'],
  [`${CHROME}tabs_context_mcp`]: ['createIfEmpty'],
  [`${CHROME}tabs_create_mcp`]: [],
  [`${CHROME}navigate`]: ['url', 'tabId'],
  [`${CHROME}get_page_text`]: ['tabId', 'max_chars'],
  [`${CHROME}tabs_close_mcp`]: ['tabId'],
};

export const NAVIGATE = `${CHROME}navigate`;
export const PAGE_TEXT = `${CHROME}get_page_text`;

/** The tools to pass to --allowedTools. Same list, so the permission layer and the guard agree. */
export const ALLOWED_TOOL_NAMES = Object.keys(ALLOWED_TOOLS).filter((n) => n.startsWith(CHROME));

const deny = (reason) => ({ allow: false, reason });

/**
 * Comparable form of a URL: scheme, host, path with a trailing slash, lowercased.
 * Returns null for anything with credentials, a query string or a fragment.
 */
export function normalizeUrl(input) {
  if (typeof input !== 'string') return null;
  let u;
  try {
    u = new URL(input);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash || input.includes('?') || input.includes('#')) return null;
  const path = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
  return `${u.protocol}//${u.host}${path}`.toLowerCase();
}

/**
 * @param {string} toolName
 * @param {unknown} input
 * @param {{ urls?: string[] } | null | undefined} policy
 * @returns {{ allow: true } | { allow: false, reason: string }}
 */
export function decide(toolName, input, policy) {
  const urls = policy && Array.isArray(policy.urls) ? policy.urls.map(normalizeUrl).filter(Boolean) : [];
  if (urls.length === 0) return deny('no browser policy');
  if (typeof toolName !== 'string' || !Object.hasOwn(ALLOWED_TOOLS, toolName)) return deny(`tool not allowed: ${String(toolName).slice(0, 80)}`);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return deny('bad tool input');
  const allowedKeys = ALLOWED_TOOLS[toolName];
  for (const k of Object.keys(input)) if (!allowedKeys.includes(k)) return deny(`argument not allowed: ${k}`);
  if (toolName === NAVIGATE) {
    if (typeof input.url !== 'string') return deny('navigate needs a url');
    const want = normalizeUrl(input.url);
    if (!want || !urls.includes(want)) return deny(`page not allowed: ${input.url.slice(0, 120)}`);
  }
  return { allow: true };
}
