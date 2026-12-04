import { isHosted } from './mode';

/** What a helper process may inherit in hosted mode. Nothing else from the server's environment goes along. */
const KEEP = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME'];

/**
 * The environment for Chrome and poppler. Hosted: only the variables above, because these processes read documents
 * people wrote and the server's secrets (DATABASE_URL, OPENCODE_API_KEY, the invite code) must not be in their
 * environment. Local mode: undefined, so they inherit as they always did.
 */
export function helperEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv | undefined {
  if (!isHosted()) return undefined;
  return Object.fromEntries(KEEP.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));
}
