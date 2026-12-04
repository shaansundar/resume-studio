import { z } from 'zod';

/**
 * The cloud models the OpenCode provider may use, and the effort levels each one accepts.
 * This is the only list: the server validates settings against it, and the web app builds its pickers from it,
 * so nobody can select a model or effort that is not here.
 *
 * Effort sets and wire APIs come from OpenCode's live model list (https://opencode.ai/inference/v1/models), see docs/decisions.md.
 */

/** Which request shape a model takes (OpenCode serves each model through one of these). */
export type WireApi = 'messages' | 'chat-completions' | 'responses';

export interface OpencodeModel {
  id: string;
  label: string;
  wire: WireApi;
  /** In order, lowest first. */
  efforts: readonly string[];
  defaultEffort: string;
}

export const OPENCODE_MODELS = [
  { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', wire: 'chat-completions', efforts: ['low', 'high', 'max'], defaultEffort: 'low' },
  { id: 'muse-ember-1.0', label: 'Muse Ember 1.0', wire: 'responses', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', wire: 'responses', efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', wire: 'messages', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
] as const satisfies readonly OpencodeModel[];

export type OpencodeModelId = (typeof OPENCODE_MODELS)[number]['id'];

export const OPENCODE_MODEL_IDS = OPENCODE_MODELS.map((m) => m.id) as [OpencodeModelId, ...OpencodeModelId[]];

export const EFFORT_LABELS: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export const findModel = (id: unknown): OpencodeModel | undefined => OPENCODE_MODELS.find((m) => m.id === id);

/** A model and an effort level that model accepts. */
export interface ModelChoice {
  model: OpencodeModelId;
  effort: string;
}

export function isAllowedChoice(model: unknown, effort: unknown): boolean {
  const m = findModel(model);
  return !!m && typeof effort === 'string' && m.efforts.includes(effort);
}

/** Strict: unknown keys are rejected, and the pair must be one the catalog lists. */
export const ModelChoiceSchema = z
  .object({ model: z.enum(OPENCODE_MODEL_IDS), effort: z.string().max(20) })
  .strict()
  .refine((c) => isAllowedChoice(c.model, c.effort), { message: 'That effort level is not available for this model.', path: ['effort'] });

/** What a lane (fast: analysis and quick edits; deep: tailoring, import, letters) uses until the user picks. */
export const DEFAULT_CHOICES: { fast: ModelChoice; deep: ModelChoice } = {
  fast: { model: 'deepseek-v4.1-flash', effort: 'low' },
  deep: { model: 'claude-haiku-5-5', effort: 'high' },
};
