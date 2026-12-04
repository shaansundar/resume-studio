import type { ModelChoice, OpencodeModel } from '@core/ai-models';
import type { Design, DesignRecord } from '@core/design/schema';
import type { EditOp } from '@core/edits';
import type { Finding } from '@core/design/bounds';
import type { LinkedInStatus } from '@core/linkedin';
import type { JobAnalysis } from '@core/match';
import type { EditProposal } from '../../src/node/ai/tasks';
import type { ResumeBundle, ResumeMeta, ResumeSummary, VersionInfo } from '../../src/node/store';

declare global {
  interface Window {
    __RS__?: { token: string };
  }
}

/** Local mode: the per-launch token the server put in the page. Hosted mode has none; the session cookie does the work. */
const token = () => window.__RS__?.token ?? '';

let onUnauthorized: (() => void) | null = null;
/** Called when the server says the session is gone (any /api call except the sign-in forms themselves). */
export const setUnauthorizedHandler = (fn: (() => void) | null) => void (onUnauthorized = fn);

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: any,
  ) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(path, {
    ...init,
    headers: { ...(token() ? { 'x-rs-token': token() } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) onUnauthorized?.();
    throw new ApiError(res.status, await res.json().catch(() => ({})));
  }
  return res;
}

const json = async <T,>(path: string, init?: RequestInit) => (await request(path, init)).json() as Promise<T>;
const body = (b: unknown) => ({ body: JSON.stringify(b) });

export interface AppState {
  /** Where the files live on this Mac. Absent when hosted: a server path means nothing to the person. */
  home?: string;
  resumes: ResumeSummary[];
  designs: DesignRecord[];
}
export interface AtsReportView {
  pass: boolean;
  score: number;
  pageCount?: number;
  missing?: string[];
  extra?: string[];
  findings: Finding[];
  extractedText?: string;
}
export type AiProvider = 'claude' | 'agy' | 'opencode';
export interface AiSettings {
  provider: AiProvider;
  fastModel: string;
  deepModel: string;
  agyFastModel: string;
  agyDeepModel: string;
  opencodeFast: ModelChoice;
  opencodeDeep: ModelChoice;
}
export interface CliStatus {
  available: boolean;
  version?: string;
  error?: string;
}
export interface AiStatus extends CliStatus {
  /** The provider in use. `available`, `version` and `error` describe this one. */
  provider: AiProvider;
  providers: Record<AiProvider, CliStatus>;
  settings: AiSettings;
}
/** What a hosted deployment reports: one provider, a model catalog, and today's allowance. */
export interface HostedAiStatus {
  hosted: true;
  provider: 'opencode';
  available: boolean;
  error?: string;
  settings: Pick<AiSettings, 'opencodeFast' | 'opencodeDeep'>;
  catalog: OpencodeModel[];
  allowance: { used: number; limit: number; remaining: number; resetsAt: string };
}
export type AnyAiStatus = AiStatus | HostedAiStatus;
export const isHostedStatus = (s: AnyAiStatus): s is HostedAiStatus => 'hosted' in s;

export interface AgyModel {
  id: string;
  label: string;
}
export interface AiEditRequest {
  markdown: string;
  instruction: string;
  job?: string;
  selection?: { from: number; to: number };
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  mode?: 'chat' | 'inline' | 'tailor' | 'interview' | 'add';
  lane?: 'fast' | 'deep';
  /** A finished LinkedIn read (see linkedinStart). The server holds the text; it never passes through the page. */
  sourceId?: string;
}
export type { EditProposal, JobAnalysis, LinkedInStatus };
export type SavePatch = { markdown?: string; meta?: Partial<ResumeMeta>; job?: string; coverLetter?: string };

export const api = {
  state: () => json<AppState>('/api/state'),
  getResume: (slug: string) => json<{ bundle: ResumeBundle; design: Design }>(`/api/resumes/${slug}`),
  createResume: (b: { title?: string; markdown?: string; designId?: string; job?: string }) => json<{ bundle: ResumeBundle }>('/api/resumes', { method: 'POST', ...body(b) }),
  save: (slug: string, patch: SavePatch, baseHash: string, snapshot?: 'auto' | 'ai' | 'external' | 'named' | 'restore') =>
    json<{ bundle: ResumeBundle }>(`/api/resumes/${slug}`, { method: 'PUT', ...body({ ...patch, baseHash, snapshot }) }),
  remove: (slug: string) => json<{ ok: true }>(`/api/resumes/${slug}`, { method: 'DELETE' }),
  fork: (slug: string, b: { title: string; job?: string }) => json<{ bundle: ResumeBundle }>(`/api/resumes/${slug}/fork`, { method: 'POST', ...body(b) }),
  edit: (slug: string, ops: EditOp[], baseHash?: string) => json<{ ok: boolean; bundle: ResumeBundle }>(`/api/resumes/${slug}/edit`, { method: 'POST', ...body({ ops, baseHash }) }),
  versions: (slug: string) => json<{ versions: VersionInfo[] }>(`/api/resumes/${slug}/versions`),
  version: (slug: string, id: string) => json<{ markdown: string; meta: ResumeMeta; at: string; reason: string; name?: string }>(`/api/resumes/${slug}/versions/${id}`),
  snapshot: (slug: string, name?: string, reason?: 'named' | 'ai') => json<{ version: VersionInfo | null }>(`/api/resumes/${slug}/versions`, { method: 'POST', ...body({ name, reason }) }),
  restore: (slug: string, id: string) => json<{ bundle: ResumeBundle }>(`/api/resumes/${slug}/versions/${id}/restore`, { method: 'POST' }),
  saveDesign: (id: string, design: unknown) => json<{ id: string; design: Design; findings: Finding[]; clamped: unknown[] }>(`/api/designs/${id}`, { method: 'PUT', ...body({ design }) }),
  deleteDesign: (id: string) => json<{ ok: true }>(`/api/designs/${id}`, { method: 'DELETE' }),
  aiStatus: () => json<AnyAiStatus>('/api/ai/status'),
  aiSettings: (b: Partial<AiSettings>) => json<unknown>('/api/ai/settings', { method: 'PUT', ...body(b) }),
  aiModels: () => json<{ agy: AgyModel[] }>('/api/ai/models'),
  aiEdit: (b: AiEditRequest, signal?: AbortSignal) => json<EditProposal>('/api/ai/edit', { method: 'POST', signal, ...body(b) }),
  aiJob: (job: string, signal?: AbortSignal) => json<{ analysis: JobAnalysis }>('/api/ai/job', { method: 'POST', signal, ...body({ job }) }),
  aiImport: (b: { kind: 'text' | 'pdf' | 'docx'; text?: string; dataBase64?: string }, signal?: AbortSignal) =>
    json<{ markdown: string; notes: string[]; chars: number }>('/api/ai/import', { method: 'POST', signal, ...body(b) }),
  linkedinStart: (url: string) => json<LinkedInStatus>('/api/ai/linkedin', { method: 'POST', ...body({ url }) }),
  linkedinStatus: (id: string) => json<LinkedInStatus>(`/api/ai/linkedin/${id}`),
  linkedinCancel: (id: string) => json<{ ok: true }>(`/api/ai/linkedin/${id}`, { method: 'DELETE' }),
  aiCoverLetter: (slug: string, notes?: string, signal?: AbortSignal) => json<{ letter: string }>(`/api/resumes/${slug}/cover-letter/generate`, { method: 'POST', signal, ...body({ notes }) }),
  ats: (slug: string, format: 'pdf' | 'docx') => json<AtsReportView>(`/api/resumes/${slug}/ats?format=${format}`, { method: 'POST' }),

  /** Download an export. Resolves with the file and the ATS report the server attached. */
  async export(slug: string, format: string, force = false): Promise<{ blob: Blob; filename: string; report: AtsReportView | null }> {
    const res = await request(`/api/export/${slug}/${format}${force ? '?force=1' : ''}`, { method: 'POST' });
    const cd = res.headers.get('content-disposition') ?? '';
    const filename = /filename="([^"]+)"/.exec(cd)?.[1] ?? `resume.${format}`;
    const rep = res.headers.get('x-rs-report');
    return { blob: await res.blob(), filename, report: rep ? (JSON.parse(atob(rep)) as AtsReportView) : null };
  },
};

export interface AuthMe {
  mode: 'local' | 'hosted';
  user: { id: string; email: string } | null;
}

/** Sign-in and account calls. They do not trigger the "session ended" handler: a 401 here means a wrong password. */
export const authApi = {
  me: () => json<AuthMe>('/api/auth/me'),
  signUp: (b: { email: string; password: string; inviteCode: string }) => json<{ user: { id: string; email: string } }>('/api/auth/signup', { method: 'POST', ...body(b) }),
  signIn: (b: { email: string; password: string }) => json<{ user: { id: string; email: string } }>('/api/auth/login', { method: 'POST', ...body(b) }),
  signOut: () => json<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (b: { current: string; next: string }) => json<{ ok: true }>('/api/auth/password', { method: 'POST', ...body(b) }),
  deleteAccount: (password: string) => json<{ ok: true }>('/api/auth/account', { method: 'DELETE', ...body({ password }) }),
};

export type ServerEvent = { kind: 'resume'; slug: string; hash: string | null } | { kind: 'design'; id: string } | { kind: 'library' };

export function subscribeEvents(onEvent: (e: ServerEvent) => void, onStatus?: (open: boolean) => void): () => void {
  const es = new EventSource(token() ? `/api/events?t=${encodeURIComponent(token())}` : '/api/events');
  for (const kind of ['resume', 'design', 'library']) es.addEventListener(kind, (m) => onEvent(JSON.parse((m as MessageEvent).data)));
  es.onopen = () => onStatus?.(true);
  es.onerror = () => onStatus?.(false);
  return () => es.close();
}
