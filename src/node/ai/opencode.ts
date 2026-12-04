import { findModel, isAllowedChoice, type ModelChoice, type WireApi } from '../../core/ai-models';
import { AiError, DEFAULT_AI_SETTINGS, readSettings, type Lane, type RunOptions, type RunResult } from './claude';

/**
 * The OpenCode provider: plain HTTPS to OpenCode's inference gateway with one shared key (`OPENCODE_API_KEY`).
 * No subprocess, so it is the only backend hosted mode uses. Each catalog model takes one of three request shapes
 * (src/core/ai-models.ts); this file builds the right one, reads the reply, and hands back parsed JSON that the
 * callers validate again with zod, exactly as they do for the CLI backends.
 *
 * Request field names (effort, structured output) follow each API's own documentation. Where the gateway turns out
 * to reject the structured-output field, the call steps down once (schema, then json_object, then plain JSON in the
 * prompt) and remembers it. The effort field is never dropped: a silent change would make the picker a lie.
 * Measured behaviour is recorded in docs/decisions.md.
 */

const DEFAULT_BASE = 'https://opencode.ai/inference';
const baseUrl = () => (process.env.OPENCODE_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');

export const opencodeConfigured = () => Boolean(process.env.OPENCODE_API_KEY);

/** Room for the reasoning plus the answer: a full imported resume is a few thousand tokens, and high efforts think at length. */
const MAX_OUTPUT: Record<Lane, number> = { fast: 16_000, deep: 32_000 };
const TIMEOUT_MS: Record<Lane, number> = { fast: 120_000, deep: 300_000 };
const ANTHROPIC_VERSION = '2023-06-01';

type Json = Record<string, any>;
type JsonMode = 'schema' | 'object' | 'none';

// ---- schemas ---------------------------------------------------------------------------------------------

/** Every object closed. (The schemas in tasks.ts already are; this keeps a future one from slipping through.) */
export function closeObjects(schema: Json): Json {
  if (!schema || typeof schema !== 'object') return schema;
  const out: Json = { ...schema };
  if (out.items) out.items = closeObjects(out.items);
  if (out.properties) {
    out.properties = Object.fromEntries(Object.entries<Json>(out.properties).map(([k, v]) => [k, closeObjects(v)]));
    out.additionalProperties = false;
  }
  return out;
}

/** OpenAI's strict structured outputs: every property is required, so an optional one accepts null instead. */
export function strictSchema(schema: Json): Json {
  if (!schema || typeof schema !== 'object') return schema;
  const out: Json = { ...schema };
  if (out.items) out.items = strictSchema(out.items);
  if (out.properties) {
    const required = new Set<string>(out.required ?? []);
    const props: Json = {};
    for (const [k, v] of Object.entries<Json>(out.properties)) {
      const sv = strictSchema(v);
      props[k] = required.has(k) ? sv : { anyOf: [sv, { type: 'null' }] };
    }
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  return out;
}

/** Strict mode answers an absent optional field with null; the callers' schemas expect it absent. */
export function stripNulls(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripNulls);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)]));
  return v;
}

/** The model's text as JSON: whole, or fenced, or the outermost braces. */
export function parseJsonText(text: string): unknown {
  const t = text.trim();
  const tries = [t, t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''), t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)];
  for (const c of tries) {
    if (!c) continue;
    try {
      return JSON.parse(c);
    } catch {
      /* next */
    }
  }
  return undefined;
}

// ---- request shapes --------------------------------------------------------------------------------------

interface Built {
  path: string;
  body: Json;
}

const withSchemaInPrompt = (system: string, schema: object) => `${system}\n\nReply with one JSON object and nothing else. It must match this JSON Schema:\n${JSON.stringify(schema)}`;

/** The three request shapes. `mode` says how hard to ask for JSON; the effort field is always sent. */
export function buildRequest(wire: WireApi, model: string, effort: string, o: RunOptions, mode: JsonMode): Built {
  const max = MAX_OUTPUT[o.lane];
  if (wire === 'messages') {
    // Anthropic Messages. Thinking is left at its default (adaptive); sampling parameters are not accepted by this model.
    const body: Json = {
      model,
      max_tokens: max,
      system: mode === 'schema' ? o.system : withSchemaInPrompt(o.system, o.schema),
      messages: [{ role: 'user', content: o.prompt }],
      output_config: { effort, ...(mode === 'schema' ? { format: { type: 'json_schema', schema: closeObjects(o.schema) } } : {}) },
    };
    return { path: '/anthropic/v1/messages', body };
  }
  const instructions = withSchemaInPrompt(o.system, o.schema);
  if (wire === 'chat-completions') {
    const body: Json = {
      model,
      max_tokens: max,
      reasoning_effort: effort,
      messages: [
        { role: 'system', content: instructions },
        { role: 'user', content: o.prompt },
      ],
    };
    if (mode === 'schema') body.response_format = { type: 'json_schema', json_schema: { name: 'result', strict: true, schema: strictSchema(o.schema) } };
    else if (mode === 'object') body.response_format = { type: 'json_object' };
    return { path: '/openai/v1/chat/completions', body };
  }
  // OpenAI Responses. Nothing is stored on the provider's side.
  const body: Json = { model, max_output_tokens: max, store: false, reasoning: { effort }, instructions, input: o.prompt };
  if (mode === 'schema') body.text = { format: { type: 'json_schema', name: 'result', strict: true, schema: strictSchema(o.schema) } };
  else if (mode === 'object') body.text = { format: { type: 'json_object' } };
  return { path: '/openai/v1/responses', body };
}

interface Reply {
  text: string;
  truncated?: boolean;
  refused?: boolean;
  usage?: unknown;
}

/** Reads the model's answer out of each reply shape. Reasoning blocks are ignored. */
export function readReply(wire: WireApi, j: any): Reply {
  if (wire === 'messages') {
    const text = (Array.isArray(j?.content) ? j.content : []).filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('');
    return { text, truncated: j?.stop_reason === 'max_tokens', refused: j?.stop_reason === 'refusal', usage: j?.usage };
  }
  if (wire === 'chat-completions') {
    const c = j?.choices?.[0];
    return { text: typeof c?.message?.content === 'string' ? c.message.content : '', truncated: c?.finish_reason === 'length', refused: c?.finish_reason === 'content_filter' || !!c?.message?.refusal, usage: j?.usage };
  }
  let text = '';
  let refused = false;
  for (const item of Array.isArray(j?.output) ? j.output : []) {
    if (item?.type !== 'message') continue;
    for (const part of Array.isArray(item.content) ? item.content : []) {
      if (part?.type === 'output_text' && typeof part.text === 'string') text += part.text;
      else if (part?.type === 'refusal') refused = true;
    }
  }
  if (!text && typeof j?.output_text === 'string') text = j.output_text;
  return { text, truncated: j?.status === 'incomplete' && j?.incomplete_details?.reason === 'max_output_tokens', refused, usage: j?.usage };
}

// ---- transport -------------------------------------------------------------------------------------------

/** What the person sees. The upstream wording stays in the server log. */
function httpError(status: number): { error: AiError; retry: boolean } {
  if (status === 401 || status === 403) return { error: new AiError('The AI service is not available right now. Try again later.', 'failed'), retry: false };
  if (status === 402) return { error: new AiError('The AI service is out of credit right now. Try again later.', 'failed'), retry: false };
  if (status === 404) return { error: new AiError('That model is not available right now. Pick another one in the AI settings.', 'failed'), retry: false };
  if (status === 408 || status === 429) return { error: new AiError('The AI service is busy. Try again in a minute.', 'busy'), retry: true };
  if (status >= 500) return { error: new AiError('The AI service had a problem. Try again.', 'failed'), retry: true };
  return { error: new AiError('The AI service could not handle this request.', 'failed'), retry: false };
}

function headersFor(wire: WireApi, key: string): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json', authorization: `Bearer ${key}` };
  if (wire === 'messages') Object.assign(headers, { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION });
  return headers;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/** Remembered per model: the gentlest way of asking for JSON that the gateway has accepted. */
const learnedMode = new Map<string, JsonMode>();
/** Tests only: forget what the gateway has accepted. */
export const resetLearnedModes = () => learnedMode.clear();
const NEXT_MODE: Record<WireApi, Partial<Record<JsonMode, JsonMode>>> = {
  messages: { schema: 'none' },
  'chat-completions': { schema: 'object', object: 'none' },
  responses: { schema: 'object', object: 'none' },
};

/** The upstream error text for the log, without the key and without any user content. */
const logLine = (j: any, key: string) =>
  String(j?.error?.message ?? j?.message ?? '')
    .replaceAll(key, '[key]')
    .slice(0, 200);

export interface OpencodeResult<T> extends RunResult<T> {
  /** How JSON was asked for in the call that worked. */
  jsonMode: JsonMode;
  /** The provider's own `usage` object, as sent (token counts; reasoning tokens show up here when effort is read). */
  usage?: unknown;
}

/** One structured request on the calling person's model and effort for this lane. */
export function runOpencodeJson<T>(o: RunOptions): Promise<OpencodeResult<T>> {
  const { ai } = readSettings();
  let choice = o.lane === 'deep' ? ai.opencodeDeep : ai.opencodeFast;
  if (!isAllowedChoice(choice.model, choice.effort)) choice = o.lane === 'deep' ? DEFAULT_AI_SETTINGS.opencodeDeep : DEFAULT_AI_SETTINGS.opencodeFast;
  return runOpencodeWith<T>(choice, o);
}

/** One structured request on an explicit catalog choice (used by `resume opencode check`; no per-person settings involved). */
export async function runOpencodeWith<T>(choice: ModelChoice, o: RunOptions): Promise<OpencodeResult<T>> {
  const key = process.env.OPENCODE_API_KEY;
  if (!key) throw new AiError('The AI service is not set up. Ask the site owner to add its API key.', 'not-found');
  const model = findModel(choice.model);
  if (!model || !isAllowedChoice(choice.model, choice.effort)) throw new AiError('That model and effort are not available.', 'failed');

  const total = o.timeoutMs ?? TIMEOUT_MS[o.lane];
  const started = Date.now();
  if (o.signal?.aborted) throw new AiError('Cancelled.', 'aborted');
  const deadline = AbortSignal.timeout(total);
  const signal = o.signal ? AbortSignal.any([o.signal, deadline]) : deadline;

  const modeKey = `${model.wire}:${model.id}`;
  let mode: JsonMode = learnedMode.get(modeKey) ?? 'schema';
  let transientRetries = 0;
  let lastError: AiError | null = null;

  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt > 0 && Date.now() - started > total - 15_000) break; // not enough time left to try again
    const { path, body } = buildRequest(model.wire, model.id, choice.effort, o, mode);
    const headers = headersFor(model.wire, key);

    let res: Response;
    try {
      res = await fetch(baseUrl() + path, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error' });
    } catch {
      if (o.signal?.aborted) throw new AiError('Cancelled.', 'aborted');
      if (deadline.aborted) throw new AiError(`The AI took longer than ${Math.round(total / 1000)} seconds. Try again, or pick a faster model or a lower effort level.`, 'timeout');
      lastError = new AiError('Could not reach the AI service. Try again.', 'failed');
      if (transientRetries++ < 1) {
        await sleep(Number(process.env.OPENCODE_RETRY_DELAY_MS ?? 1000), signal);
        continue;
      }
      throw lastError;
    }

    const text = await res.text().catch(() => '');
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }

    if (!res.ok) {
      console.error(`[opencode] ${model.id} (${model.wire}, effort ${choice.effort}, json ${mode}) -> HTTP ${res.status} ${logLine(json, key)}`);
      // A 400 may be the structured-output field: ask for JSON more gently. It is remembered only if that attempt succeeds.
      const next = NEXT_MODE[model.wire][mode];
      if ((res.status === 400 || res.status === 422) && next) {
        mode = next;
        continue;
      }
      const { error, retry } = httpError(res.status);
      lastError = error;
      if (retry && transientRetries++ < 1) {
        const wait = Math.min(Number(res.headers.get('retry-after')) * 1000 || Number(process.env.OPENCODE_RETRY_DELAY_MS ?? 1000), 5000);
        await sleep(wait, signal);
        continue;
      }
      throw error;
    }

    const reply = readReply(model.wire, json);
    if (reply.refused) throw new AiError('The AI declined this request. Rephrase it and try again.', 'failed');
    if (reply.truncated) throw new AiError('The AI ran out of room before it finished. Try a lower effort level, or a shorter request.', 'bad-output');
    const parsed = parseJsonText(reply.text);
    if (parsed === undefined || parsed === null || typeof parsed !== 'object') {
      lastError = new AiError('The AI answered, but not in the expected format. Try again.', 'bad-output');
      if (transientRetries++ < 1) continue;
      throw lastError;
    }
    if (mode !== (learnedMode.get(modeKey) ?? 'schema')) learnedMode.set(modeKey, mode);
    return { data: stripNulls(parsed) as T, ms: Date.now() - started, jsonMode: mode, usage: reply.usage };
  }
  throw lastError ?? new AiError('The AI request did not complete. Try again.', 'failed');
}

export interface EffortProbe {
  /** The HTTP status the gateway answered an invalid effort with. */
  status: number;
  /** True when the gateway refused the value (400 or 422): the field is read. A 200 means the field is probably ignored. */
  read: boolean;
  /** The provider's own words, redacted, for the operator. */
  detail: string;
}

/**
 * One raw request per model with an effort value that cannot be valid, bypassing the catalog and the step-down logic.
 * A gateway that reads the field refuses it; one that silently drops it answers 200 and the effort picker would do nothing.
 * Used by `resume opencode check`. Costs at most one small request.
 */
export async function probeEffortField(modelId: string, timeoutMs = 60_000): Promise<EffortProbe> {
  const key = process.env.OPENCODE_API_KEY;
  if (!key) throw new AiError('The AI service is not set up. Ask the site owner to add its API key.', 'not-found');
  const model = findModel(modelId);
  if (!model) throw new AiError('That model is not in the catalog.', 'failed');
  const { path, body } = buildRequest(model.wire, model.id, 'zz-not-an-effort', { system: 'Answer with JSON only.', prompt: 'Return {"word":"pong"}.', lane: 'fast', schema: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] } }, 'none');
  const res = await fetch(baseUrl() + path, { method: 'POST', headers: headersFor(model.wire, key), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  const text = await res.text().catch(() => '');
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, read: res.status === 400 || res.status === 422, detail: logLine(json, key) };
}

/** For the settings screen and `resume` status output: is the key there? */
export function opencodeStatus(): { available: boolean; error?: string } {
  return opencodeConfigured() ? { available: true } : { available: false, error: 'OPENCODE_API_KEY is not set.' };
}
