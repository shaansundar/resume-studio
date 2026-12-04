import { agyStatus, runAgyJson } from './agy';
import { claudeStatus, readSettings, runClaudeJson, type AiSettings, type Provider, type RunOptions, type RunResult } from './claude';
import { opencodeStatus, runOpencodeJson } from './opencode';

/**
 * Every Copilot task goes through here, so the provider in settings decides which command answers.
 * Both backends take the same system prompt, prompt and JSON schema and return parsed JSON; the callers validate it again.
 */
export function runAiJson<T>(o: RunOptions): Promise<RunResult<T>> {
  const { provider } = readSettings().ai; // hosted mode always reads 'opencode': no subprocess is ever started there
  if (provider === 'opencode') return runOpencodeJson<T>(o);
  return provider === 'agy' ? runAgyJson<T>(o) : runClaudeJson<T>(o);
}

export interface CliStatus {
  available: boolean;
  version?: string;
  error?: string;
}
export interface AiStatusReport extends CliStatus {
  /** The provider in use. `available`, `version` and `error` describe this one. */
  provider: Provider;
  providers: Record<Provider, CliStatus>;
  settings: AiSettings;
}

export async function aiStatus(): Promise<AiStatusReport> {
  const [claude, agy] = await Promise.all([claudeStatus(), agyStatus()]);
  const opencode = opencodeStatus();
  const { ai } = readSettings();
  const current = ai.provider === 'agy' ? agy : ai.provider === 'opencode' ? opencode : claude;
  return { ...current, provider: ai.provider, providers: { claude, agy, opencode }, settings: ai };
}
