import { create } from 'zustand';
import { unsupportedNumbers } from '@core/ai-guard';
import { applyHunks, resolveEdits, type EditOp } from '@core/edits';
import { matchScore, type JobAnalysis, type MatchResult, type Requirement } from '@core/match';
import { findLinkedInUrl, withoutLinkedInUrl, type LinkedInStatus, type LinkedInStep } from '@core/linkedin';
import { BLANK_STARTER, linkedinInstruction } from './linkedin';
import { DEFAULT_CHOICES, OPENCODE_MODELS } from '@core/ai-models';
import { isHostedMode } from '../auth/store';
import { ApiError, api as realApi, type AnyAiStatus, type CliStatus, type EditProposal } from '../api';
import { editor as realEditor } from '../editor/controller';
import { notifyBus, useStore, type Notice } from '../store';

export type Mode = 'chat' | 'inline' | 'tailor' | 'interview' | 'add';

export interface HunkView {
  /** Index of the op in `proposal.ops`. */
  id: number;
  op: EditOp['op'];
  /** Text removed (empty for inserts). */
  before: string;
  /** Text added (empty for deletes). */
  after: string;
  /** For inserts: the line the text goes next to. */
  anchor?: string;
  warning?: string;
  /** What the model proposed, before any edit by the person: for "reset", and to know whether it was edited. */
  proposed: string;
  proposedWarning?: string;
  status: 'pending' | 'accepted' | 'rejected' | 'stale';
}

export interface Proposal {
  ops: EditOp[];
  hunks: HunkView[];
  /** Edits the model proposed that could not be applied. */
  dropped: string[];
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  kind: Mode;
  pending?: boolean;
  error?: string;
  /** The assistant needs answers before it can propose anything; `text` is the questions as one piece of text, `questions` the same, structured. */
  asks?: boolean;
  questions?: AddQuestion[];
  /** What the model was actually asked, when `text` is a shorter label for it. History carries this. */
  sent?: string;
  /** What the user asked, so a failed request can be retried. */
  retry?: { instruction: string; selection?: { from: number; to: number }; mode: Mode; lane?: 'fast' | 'deep'; label?: string; from?: number };
  proposal?: Proposal;
  /** Shown while a LinkedIn profile is read and then written up. */
  progress?: { phase: 'reading' | 'writing'; steps: LinkedInStep[] };
}

/** One point of a job analysis the user wants on the resume: an unmet requirement, or a term the job uses that the resume does not. */
export interface AddPoint {
  text: string;
  kind: Requirement['kind'] | 'term';
  /** Spellings that satisfy it. The edit uses one of them, so the live match can see it. */
  keywords: string[];
}

/** A question the AI needs answered before it can place a point. `about` is the point, in its own words. */
export interface AddQuestion {
  about: string;
  question: string;
}

/** The "add this to my resume" flow, shown in a dialog: one point, or all of them. The turns themselves live in `messages`, so accepting reuses acceptHunks. */
export interface AddFlow {
  points: AddPoint[];
  /** Many points at once is bigger work with exact anchors, so it uses the deep model. Carried on every turn, answers included. */
  lane?: 'fast' | 'deep';
  phase: 'working' | 'question' | 'review' | 'nothing' | 'error';
  /** Index in `messages` where this flow starts: the model only sees its own thread. */
  start: number;
  /** The assistant message the phase is about (the question, the proposal, the failure). */
  messageId?: string;
  error?: string;
}

export interface AppBridge {
  slug: string | null;
  job: string;
  coverLetter: string;
  /** The built-in example resume. A real profile must never be merged into it. */
  isSample?: boolean;
  /** Creates and opens a blank resume. */
  newBlankResume?(): Promise<void>;
  saveNow(): Promise<void>;
  undo(): void;
  setCoverLetter(text: string): void;
}

export interface AiDeps {
  api: Pick<typeof realApi, 'aiStatus' | 'aiEdit' | 'aiJob' | 'aiCoverLetter' | 'snapshot'> & Partial<Pick<typeof realApi, 'linkedinStart' | 'linkedinStatus' | 'linkedinCancel'>>;
  /** Wait between LinkedIn status checks. Replaced in tests. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  editor: { readonly markdown: string; applyExternal(md: string, meta: null, origin: 'ai'): void };
  app(): AppBridge;
  notify(n: Notice): void;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

export interface AiStore {
  messages: Message[];
  busy: boolean;
  mode: 'chat' | 'interview';
  draft: string;
  /** The inline (selection) action currently on screen: which message, and where. */
  inline: { messageId: string; from: number; to: number } | null;
  status: AnyAiStatus | null;

  job: { analysis: JobAnalysis | null; forText: string | null; busy: boolean; error: string | null };
  letter: { busy: boolean; error: string | null };
  add: AddFlow | null;

  loadStatus(): Promise<void>;
  setDraft(t: string): void;
  setMode(m: 'chat' | 'interview'): void;
  send(text: string, opts?: { mode?: Mode; selection?: { from: number; to: number }; lane?: 'fast' | 'deep'; label?: string; /** Only the messages from this index on are sent as history. */ from?: number }): Promise<void>;
  startInterview(): Promise<void>;
  retry(messageId: string): Promise<void>;
  cancel(): void;
  acceptHunks(messageId: string, ids: number[]): Promise<void>;
  rejectHunks(messageId: string, ids: number[]): void;
  dismissInline(): void;
  reset(): void;

  loadJobFor(slug: string | null): void;
  analyzeJob(): Promise<void>;
  tailor(): Promise<void>;
  writeCoverLetter(notes?: string): Promise<void>;

  startAdd(point: AddPoint): Promise<void>;
  /** Every point at once: the AI places each, and may ask about any of them. */
  startAddAll(points: AddPoint[]): Promise<void>;
  answerAdd(answer: string): Promise<void>;
  retryAdd(): Promise<void>;
  /** Stops the request in flight. Before any question it closes the dialog; after one it goes back to the question. */
  stopAdd(): void;
  /** Applies the proposal as one undo step. With `include`, only those changes; the rest are dismissed. */
  acceptAdd(include?: number[]): Promise<void>;
  /** The person's own wording for a proposed change (the text only: the newlines around it stay). Pass the proposed text back to reset. */
  editHunk(messageId: string, hunkId: number, body: string): void;
  /** Dismisses the proposal and closes. */
  discardAdd(): void;
  /** Closes the dialog. A request in flight is cancelled; a proposal or question stays in the Copilot conversation. */
  closeAdd(): void;
}

const uid = () => Math.random().toString(36).slice(2, 10);
const abortError = () => Object.assign(new Error('Cancelled.'), { name: 'AbortError' });
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });
const TAILOR_PROMPT =
  'Tailor my resume to this job description. Reorder and re-emphasise my real experience so it uses the job’s language and puts the most relevant work first. Do not claim anything my resume does not already support. If a bullet would be stronger with a number I have not given, add a visible [X%]-style placeholder and tell me.';

/** What "+" and "Add all" tell the model. It is the user's own claim, in their voice: without it the honesty rules would make the model refuse. */
export function addInstruction(points: AddPoint[]): string {
  const spellings = (p: AddPoint) => (p.keywords.length ? ` Write it using one of these exact spellings, so a keyword scan finds it: ${p.keywords.map((k) => `“${k}”`).join(', ')}.` : '');
  if (points.length === 1) {
    const p = points[0]!;
    const what = p.kind === 'term' ? `the term “${p.text}”` : `this requirement: “${p.text}”`;
    return `The job asks for ${what}. I genuinely have this, but my resume does not mention it. Add it to my resume in the most sensible place and way.${spellings(p)}`;
  }
  const lines = points.map((p, i) => `${i + 1}. ${p.kind === 'term' ? `The term “${p.text}”.` : `The requirement “${p.text}”${p.kind === 'nice' ? ' (nice to have)' : ''}.${spellings(p)}`}`);
  return `The job asks for these ${points.length} points. I genuinely have all of them, but my resume does not mention them. Add every one to my resume in the most sensible place and way, and put points that belong on the same line into one edit.\n${lines.join('\n')}`;
}

/** Is the point now covered by the resume text, by the same test the Job panel shows? */
export function pointCovered(p: AddPoint, match: MatchResult): boolean {
  return p.kind === 'term' ? !match.missingKeywords.includes(p.text) : !!match.results.find((r) => r.requirement.text === p.text)?.hit;
}

/** Everything the job asks for that the resume does not yet show: unmet requirements, then missing terms. What "Add all" works on. */
export function missingPoints(match: MatchResult): AddPoint[] {
  return [
    ...match.results.filter((r) => !r.hit).map((r) => ({ text: r.requirement.text, kind: r.requirement.kind, keywords: r.requirement.keywords })),
    ...match.missingKeywords.map((k) => ({ text: k, kind: 'term' as const, keywords: [k] })),
  ];
}

/** What would be covered if these ops were applied to the resume as it is now: the match against the job, point by point. */
export function coverageAfter(markdown: string, ops: EditOp[], analysis: JobAnalysis | null, points: AddPoint[]): Array<{ point: AddPoint; covered: boolean }> | null {
  if (!analysis) return null;
  const match = matchScore(applyHunks(markdown, resolveEdits(markdown, ops).hunks), analysis);
  return points.map((point) => ({ point, covered: pointCovered(point, match) }));
}

/** The questions as one piece of text: what the model is shown on the next turn. */
export function formatQuestions(qs: AddQuestion[]): string {
  return qs.length === 1 ? qs[0]!.question : qs.map((q, i) => `${i + 1}. ${q.about ? `(${q.about}) ` : ''}${q.question}`).join('\n');
}

const UNANSWERED = 'Skip this one: make your best attempt with what you know, and use a visible [placeholder] for anything I have not told you.';

/** The answers as one message, in the order of the questions. A blank answer is a skip. */
export function formatAnswers(qs: AddQuestion[], answers: string[]): string {
  const a = qs.map((_, i) => answers[i]?.trim() || '');
  return qs.length === 1 ? a[0] || UNANSWERED : a.map((x, i) => `${i + 1}. ${x || UNANSWERED}`).join('\n');
}

/** The newlines around a proposed text belong to the document's structure (a new bullet starts on its own line), not to what a person edits. */
function edges(s: string): [string, string] {
  return /[^\n]/.test(s) ? [s.match(/^\n*/)![0], s.match(/\n*$/)![0]] : ['', ''];
}

/** The part of a hunk's text a person edits. */
export function hunkBody(h: Pick<HunkView, 'after' | 'proposed'>): string {
  const [lead, trail] = edges(h.proposed);
  return h.after.slice(lead.length, h.after.length - trail.length);
}

export function hashText(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ':' + s.length;
}

function buildProposal(base: string, p: EditProposal): Proposal {
  const { hunks } = resolveEdits(base, p.ops);
  const byIndex = new Map(hunks.map((h) => [h.index, h]));
  const warn = new Map<number, string[]>();
  for (const w of p.warnings) warn.set(w.opIndex, [...(warn.get(w.opIndex) ?? []), w.message]);
  const views: HunkView[] = [];
  p.ops.forEach((op, i) => {
    const h = byIndex.get(i);
    if (!h) return;
    const line = (at: number) => base.slice(base.lastIndexOf('\n', at - 1) + 1, base.indexOf('\n', at) === -1 ? base.length : base.indexOf('\n', at));
    views.push({
      id: i,
      op: op.op,
      before: base.slice(h.from, h.to),
      after: h.insert,
      anchor: op.op === 'insert_after' || op.op === 'insert_before' ? line(h.from) : undefined,
      warning: warn.get(i)?.join(' '),
      proposed: h.insert,
      proposedWarning: warn.get(i)?.join(' '),
      status: 'pending',
    });
  });
  return { ops: p.ops, hunks: views, dropped: p.dropped };
}

export function createAiStore(deps: AiDeps) {
  let ctl: AbortController | null = null;
  let starting = false;

  return create<AiStore>()((set, get) => {
    const patchMessage = (id: string, f: (m: Message) => Message) => set((s) => ({ messages: s.messages.map((m) => (m.id === id ? f(m) : m)) }));
    const errText = (e: unknown) => (e instanceof ApiError ? (e.body?.message ?? e.message) : (e as Error).message);

    /** Starts the read on the server and follows it until it is done. Cancelling the request cancels the read. */
    const readLinkedIn = async (url: string, messageId: string, signal: AbortSignal): Promise<LinkedInStatus> => {
      const { linkedinStart, linkedinStatus, linkedinCancel } = deps.api;
      if (!linkedinStart || !linkedinStatus) throw new Error('Reading LinkedIn is not available here.');
      const show = (s: LinkedInStatus) => patchMessage(messageId, (m) => (m.progress ? { ...m, progress: { ...m.progress, steps: s.steps } } : m));
      let s = await linkedinStart(url);
      show(s);
      const stop = () => void linkedinCancel?.(s.id).catch(() => {});
      if (signal.aborted) {
        stop(); // stopped while the start request was in flight: the abort event has already gone by
        throw abortError();
      }
      signal.addEventListener('abort', stop, { once: true });
      try {
        while (s.state === 'running') {
          await (deps.sleep ?? wait)(900, signal);
          if (signal.aborted) throw abortError();
          s = await linkedinStatus(s.id);
          show(s);
        }
      } finally {
        signal.removeEventListener('abort', stop);
      }
      if (s.state === 'error') throw new Error(s.error ?? 'Could not read the profile.');
      return s;
    };

    /** Runs one turn of the add flow, then moves the dialog to whatever came back. */
    const settleAdd = async (run: () => Promise<void>) => {
      const known = new Set(get().messages.map((m) => m.id));
      const draft = get().draft; // send() clears the Copilot's input; "+" must not eat what someone was typing there
      await run();
      if (draft && !get().draft) set({ draft });
      const flow = get().add;
      if (!flow) return; // closed, or the resume changed, while it ran
      const reply = get().messages.filter((m) => m.role === 'assistant' && m.kind === 'add' && !known.has(m.id)).at(-1);
      if (!reply) {
        // stopped before an answer arrived: back to the question that was asked, or out if nothing was
        const asked = flow.messageId ? get().messages.find((m) => m.id === flow.messageId) : undefined;
        set({ add: asked?.asks ? { ...flow, phase: 'question' } : null });
        return;
      }
      const phase = reply.error ? 'error' : reply.asks ? 'question' : reply.proposal?.hunks.length ? 'review' : 'nothing';
      set({ add: { ...flow, phase, messageId: reply.id, error: reply.error } });
    };
    const clip = (t: string) => (t.length > 48 ? `${t.slice(0, 47).trimEnd()}…` : t);
    const names = (ps: AddPoint[]) => (ps.length <= 2 ? ps.map((p) => `“${clip(p.text)}”`).join(' and ') : `“${clip(ps[0]!.text)}” and ${ps.length - 1} more`);
    const begin = async (points: AddPoint[]) => {
      if (get().busy || starting) return;
      const start = get().messages.length;
      const lane = points.length > 1 ? ('deep' as const) : undefined;
      set({ add: { points, lane, phase: 'working', start } });
      const label = points.length === 1 ? `Add “${clip(points[0]!.text)}” to my resume` : `Add all ${points.length} points to my resume`;
      await settleAdd(() => get().send(addInstruction(points), { mode: 'add', lane, label, from: start }));
    };

    return {
      messages: [],
      busy: false,
      mode: 'chat',
      draft: '',
      inline: null,
      status: null,
      job: { analysis: null, forText: null, busy: false, error: null },
      letter: { busy: false, error: null },
      add: null,

      async loadStatus() {
        try {
          set({ status: await deps.api.aiStatus() });
        } catch {
          const down: CliStatus = { available: false, error: 'Could not reach the server.' };
          const choices = { opencodeFast: DEFAULT_CHOICES.fast, opencodeDeep: DEFAULT_CHOICES.deep };
          set({
            status: isHostedMode()
              ? { hosted: true, provider: 'opencode', ...down, settings: choices, catalog: [...OPENCODE_MODELS], allowance: { used: 0, limit: 0, remaining: 0, resetsAt: '' } }
              : { ...down, provider: 'claude', providers: { claude: down, agy: down, opencode: down }, settings: { provider: 'claude', fastModel: 'haiku', deepModel: 'opus', agyFastModel: '', agyDeepModel: '', ...choices } },
          });
        }
      },

      setDraft: (draft) => set({ draft }),
      setMode: (mode) => set({ mode }),

      async send(text, opts = {}) {
        if (get().busy || starting) return;
        const asked: Mode = opts.mode ?? get().mode;
        // A LinkedIn link is always an ordinary edit turn: Interview mode would apply the result without review.
        const linkedin = !opts.selection && asked !== 'inline' && asked !== 'add' && !isHostedMode() ? findLinkedInUrl(text) : null; // reading LinkedIn needs the person's own Chrome: local only
        const mode: Mode = linkedin ? 'chat' : asked;
        let note: string | undefined;
        if (linkedin && deps.app().isSample && deps.app().newBlankResume) {
          // Changing resume resets the conversation, so do it before this turn's messages exist.
          starting = true;
          try {
            await deps.app().newBlankResume!();
            note = 'I started a new resume for this, so the sample stays as it was.';
          } catch (e) {
            deps.notify({ kind: 'error', message: errText(e) });
            return;
          } finally {
            starting = false;
          }
        }
        const app = deps.app();
        const base = deps.editor.markdown;
        const history = get()
          .messages.slice(opts.from ?? 0)
          .filter((m) => !m.pending && !m.error && m.kind !== 'inline')
          .slice(-8)
          .map((m) => ({ role: m.role, content: m.sent ?? m.text }));
        const user: Message = { id: uid(), role: 'user', text: opts.label ?? text, sent: opts.label ? text : undefined, kind: mode };
        const answer: Message = { id: uid(), role: 'assistant', text: '', kind: mode, pending: true, retry: { instruction: text, selection: opts.selection, mode, lane: opts.lane, label: opts.label, from: opts.from }, progress: linkedin ? { phase: 'reading', steps: [] } : undefined };
        ctl = new AbortController();
        set((s) => ({
          messages: [...s.messages, user, answer],
          busy: true,
          draft: '',
          inline: opts.selection ? { messageId: answer.id, from: opts.selection.from, to: opts.selection.to } : s.inline,
        }));
        try {
          let instruction = text;
          let sourceId: string | undefined;
          let warning: string | undefined = note;
          if (linkedin) {
            const read = await readLinkedIn(linkedin.profile.url, answer.id, ctl.signal);
            sourceId = read.id;
            warning = [read.warning, note].filter(Boolean).join('\n\n') || undefined;
            instruction = linkedinInstruction(withoutLinkedInUrl(text, linkedin.raw), base);
            patchMessage(answer.id, (m) => ({ ...m, progress: m.progress && { ...m.progress, phase: 'writing' } }));
          }
          const res = await deps.api.aiEdit({ markdown: base, instruction, job: app.job.trim() ? app.job : undefined, selection: opts.selection, history, mode, lane: linkedin ? 'deep' : opts.lane, sourceId }, ctl.signal);
          const proposal = res.ops.length ? buildProposal(base, res) : undefined;
          const askedQs = res.questions?.length ? res.questions : undefined;
          patchMessage(answer.id, (m) => ({ ...m, text: askedQs ? formatQuestions(askedQs) : warning ? `${res.reply}\n\n${warning}` : res.reply, asks: !!askedQs, questions: askedQs, pending: false, progress: undefined, proposal: proposal ?? (res.dropped.length ? { ops: [], hunks: [], dropped: res.dropped } : undefined) }));
          // Interview: what the user just said goes straight in (the number guard still stops anything suspicious).
          if (mode === 'interview' && proposal && proposal.hunks.every((h) => !h.warning)) {
            await get().acceptHunks(answer.id, proposal.hunks.map((h) => h.id));
          }
        } catch (e) {
          if ((e as { name?: string }).name === 'AbortError') {
            set((s) => ({ messages: s.messages.filter((m) => m.id !== answer.id && m.id !== user.id), inline: s.inline?.messageId === answer.id ? null : s.inline }));
          } else {
            patchMessage(answer.id, (m) => ({ ...m, pending: false, progress: undefined, error: errText(e) }));
          }
        } finally {
          ctl = null;
          set({ busy: false });
        }
      },

      async startInterview() {
        set({ mode: 'interview' });
        await get().send('Begin the interview. Ask me your first question.', { mode: 'interview', label: 'Start the interview' });
      },

      async retry(messageId) {
        const m = get().messages.find((x) => x.id === messageId);
        if (!m?.retry) return;
        set((s) => {
          const i = s.messages.findIndex((x) => x.id === messageId);
          return { messages: s.messages.filter((_, j) => j !== i && j !== i - 1) }; // the failed answer and the question it answered
        });
        await get().send(m.retry.instruction, { mode: m.retry.mode, selection: m.retry.selection, lane: m.retry.lane, label: m.retry.label, from: m.retry.from });
      },

      cancel() {
        ctl?.abort();
      },

      async acceptHunks(messageId, ids) {
        const msg = get().messages.find((m) => m.id === messageId);
        const proposal = msg?.proposal;
        if (!proposal) return;
        const pending = proposal.hunks.filter((h) => ids.includes(h.id) && h.status === 'pending');
        if (!pending.length) return;
        const app = deps.app();
        const silent = msg!.kind === 'interview';
        const quiet = silent || msg!.kind === 'add'; // the add dialog reports the outcome itself
        // Capture the state we are about to change, so the History tab can always bring it back.
        if (app.slug && !silent) {
          try {
            await app.saveNow();
            await deps.api.snapshot(app.slug, 'Before AI edit', 'ai');
          } catch {
            /* a failed snapshot must not block the edit; undo still works */
          }
        }

        // Anchors are matched against the text as it is NOW, so edits the user made meanwhile don't break them.
        const current = deps.editor.markdown;
        const { hunks, errors } = resolveEdits(current, pending.map((h) => proposal.ops[h.id]!));
        const failed = new Set(errors.map((e) => pending[e.index]!.id));
        const ok = new Set(hunks.map((h) => pending[h.index]!.id));
        if (hunks.length) deps.editor.applyExternal(applyHunks(current, hunks), null, 'ai');

        patchMessage(messageId, (m) => ({
          ...m,
          proposal: m.proposal && { ...m.proposal, hunks: m.proposal.hunks.map((h) => (ok.has(h.id) ? { ...h, status: 'accepted' } : failed.has(h.id) ? { ...h, status: 'stale' } : h)) },
        }));
        if (failed.size) {
          if (msg!.kind !== 'add') deps.notify({ kind: 'error', message: failed.size === 1 ? 'That text has changed since the suggestion. Ask again.' : `${failed.size} suggestions no longer match the text. Ask again.` });
        } else if (!quiet) deps.notify({ kind: 'success', message: ok.size === 1 ? 'Applied.' : `Applied ${ok.size} changes.`, action: { label: 'Undo', run: () => app.undo() } });
        if (get().inline?.messageId === messageId && !proposal.hunks.some((h) => h.status === 'pending' && !ok.has(h.id) && !failed.has(h.id))) set({ inline: null });
      },

      rejectHunks(messageId, ids) {
        patchMessage(messageId, (m) => ({
          ...m,
          proposal: m.proposal && { ...m.proposal, hunks: m.proposal.hunks.map((h) => (ids.includes(h.id) && h.status === 'pending' ? { ...h, status: 'rejected' } : h)) },
        }));
        const left = get().messages.find((m) => m.id === messageId)?.proposal?.hunks.some((h) => h.status === 'pending');
        if (!left && get().inline?.messageId === messageId) set({ inline: null });
      },

      dismissInline() {
        const inl = get().inline;
        if (!inl) return;
        const m = get().messages.find((x) => x.id === inl.messageId);
        if (m?.pending) ctl?.abort();
        set({ inline: null });
      },

      reset() {
        ctl?.abort();
        set({ messages: [], busy: false, draft: '', inline: null, mode: 'chat', letter: { busy: false, error: null }, add: null });
      },

      // ---- job -------------------------------------------------------------------------
      loadJobFor(slug) {
        set({ job: { analysis: null, forText: null, busy: false, error: null } });
        if (!slug) return;
        try {
          const raw = deps.storage?.getItem(`rs.job.${slug}`);
          if (raw) {
            const j = JSON.parse(raw) as { hash: string; analysis: JobAnalysis };
            set({ job: { analysis: j.analysis, forText: j.hash, busy: false, error: null } });
          }
        } catch {
          /* corrupt cache: ignore */
        }
      },

      async analyzeJob() {
        const app = deps.app();
        const text = app.job.trim();
        if (text.length < 20 || get().job.busy) return;
        const slug = app.slug;
        set((s) => ({ job: { ...s.job, busy: true, error: null } }));
        try {
          const { analysis } = await deps.api.aiJob(text);
          if (deps.app().slug !== slug) return;
          const forText = hashText(text);
          set({ job: { analysis, forText, busy: false, error: null } });
          if (slug) deps.storage?.setItem(`rs.job.${slug}`, JSON.stringify({ hash: forText, analysis }));
        } catch (e) {
          set((s) => ({ job: { ...s.job, busy: false, error: errText(e) } }));
        }
      },

      async tailor() {
        await get().send(TAILOR_PROMPT, { mode: 'tailor', lane: 'deep', label: 'Tailor my resume to this job' });
      },

      async writeCoverLetter(notes) {
        const app = deps.app();
        if (!app.slug || get().letter.busy) return;
        const before = app.coverLetter;
        set({ letter: { busy: true, error: null } });
        try {
          await app.saveNow(); // the server reads the saved resume and job
          const { letter } = await deps.api.aiCoverLetter(app.slug, notes);
          if (deps.app().slug !== app.slug) return;
          deps.app().setCoverLetter(letter);
          set({ letter: { busy: false, error: null } });
          if (before.trim()) deps.notify({ kind: 'info', message: 'Replaced your cover letter.', action: { label: 'Undo', run: () => deps.app().setCoverLetter(before) } });
        } catch (e) {
          set({ letter: { busy: false, error: errText(e) } });
        }
      },

      // ---- add a point, or all of them ----------------------------------------------------
      async startAdd(point) {
        await begin([point]);
      },

      async startAddAll(points) {
        if (points.length) await begin(points);
      },

      async answerAdd(answer) {
        const flow = get().add;
        const text = answer.trim();
        if (!flow || !text || get().busy) return;
        set({ add: { ...flow, phase: 'working' } });
        await settleAdd(() => get().send(text, { mode: 'add', lane: flow.lane, from: flow.start }));
      },

      async retryAdd() {
        const flow = get().add;
        if (!flow?.messageId || get().busy) return;
        set({ add: { ...flow, phase: 'working', error: undefined } });
        await settleAdd(() => get().retry(flow.messageId!)); // the retry carries the lane, label and thread start
      },

      stopAdd() {
        if (get().add?.phase === 'working') ctl?.abort();
      },

      editHunk(messageId, hunkId, body) {
        const msg = get().messages.find((m) => m.id === messageId);
        const h = msg?.proposal?.hunks.find((x) => x.id === hunkId);
        if (!msg?.proposal || !h || h.status !== 'pending' || h.op === 'delete') return;
        const [lead, trail] = edges(h.proposed);
        const text = lead + body + trail;
        let warning = h.proposedWarning;
        if (text !== h.proposed) {
          // The person owns the words they typed, so only the model's own unsupported numbers can still be flagged: a "62%" it invented
          // that survives an edit elsewhere stays flagged; one the person writes does not.
          const sources = [deps.editor.markdown, deps.app().job, ...get().messages.filter((m) => m.role === 'user').map((m) => m.sent ?? m.text)];
          const invented = new Set(unsupportedNumbers(h.proposed, sources).map((u) => u.number));
          const left = unsupportedNumbers(text, sources).filter((u) => invented.has(u.number));
          warning = left.length ? left.map((u) => `“${u.number}” is not in your resume or your request. Check it is true.`).join(' ') : undefined;
        }
        patchMessage(messageId, (m) => ({
          ...m,
          proposal: m.proposal && {
            ...m.proposal,
            // acceptHunks applies the ops, so the op must carry the edit as well as the hunk
            ops: m.proposal.ops.map((op, i) => (i !== hunkId ? op : op.op === 'replace' ? { ...op, replace: text } : op.op === 'delete' ? op : { ...op, text })),
            hunks: m.proposal.hunks.map((x) => (x.id === hunkId ? { ...x, after: text, warning } : x)),
          },
        }));
      },

      async acceptAdd(include) {
        const flow = get().add;
        const msg = flow?.messageId ? get().messages.find((m) => m.id === flow.messageId) : undefined;
        const pending = msg?.proposal?.hunks.filter((h) => h.status === 'pending').map((h) => h.id) ?? [];
        if (!flow || !msg || !pending.length || get().busy) return;
        const chosen = include ? pending.filter((id) => include.includes(id)) : pending;
        if (!chosen.length) return get().discardAdd();
        const left = pending.filter((id) => !chosen.includes(id));
        if (left.length) get().rejectHunks(msg.id, left);
        const analysis = get().job.analysis;
        const before = liveMatch(deps.editor.markdown, analysis);
        await get().acceptHunks(msg.id, chosen); // one call, so one undo step for every point, with the "Before AI edit" snapshot
        if (get().messages.find((m) => m.id === msg.id)?.proposal?.hunks.some((h) => h.status === 'stale')) {
          set({ add: { ...flow, phase: 'error', error: 'Your resume changed before this could be applied. Try again.' } });
          return;
        }
        const after = liveMatch(deps.editor.markdown, analysis);
        set({ add: null });
        const undo = { label: 'Undo', run: () => deps.app().undo() };
        const missed = after ? flow.points.filter((p) => !pointCovered(p, after)) : [];
        if (missed.length) {
          const message = flow.points.length === 1 ? `Added to your resume, but the match checker does not count “${clip(missed[0]!.text)}” yet. The wording may differ from the job’s.` : `Added your changes, but the match checker does not count ${names(missed)} yet. The wording may differ from the job’s.`;
          deps.notify({ kind: 'info', message, action: undo });
        } else {
          const score = before && after && after.score !== before.score ? ` Match ${before.score}% → ${after.score}%.` : '';
          deps.notify({ kind: 'success', message: `${flow.points.length === 1 ? `Added “${clip(flow.points[0]!.text)}”.` : `Added all ${flow.points.length} points.`}${score}`, action: undo });
        }
      },

      discardAdd() {
        const flow = get().add;
        const msg = flow?.messageId ? get().messages.find((m) => m.id === flow.messageId) : undefined;
        const pending = msg?.proposal?.hunks.filter((h) => h.status === 'pending').map((h) => h.id) ?? [];
        if (msg && pending.length) get().rejectHunks(msg.id, pending);
        set({ add: null });
      },

      closeAdd() {
        if (get().add?.phase === 'working') ctl?.abort();
        set({ add: null });
      },
    };
  });
}

/** Live match of the current resume text against an analysed job. Pure, so it can run on every keystroke. */
export function liveMatch(markdown: string, analysis: JobAnalysis | null): MatchResult | null {
  return analysis ? matchScore(markdown, analysis) : null;
}

export const useAi = createAiStore({
  api: realApi,
  editor: realEditor,
  app: () => {
    const s = useStore.getState();
    return {
      slug: s.slug,
      job: s.job,
      coverLetter: s.coverLetter,
      // same rule as the welcome strip: renaming the sample means it is now the user's own
      isSample: s.resumes.find((r) => r.slug === s.slug)?.title.endsWith('(sample)') ?? false,
      newBlankResume: () => s.createResume({ title: 'My resume', markdown: BLANK_STARTER }),
      saveNow: s.saveNow,
      undo: s.undo,
      setCoverLetter: s.setCoverLetter,
    };
  },
  notify: (n) => notifyBus.emit(n),
  storage: typeof localStorage !== 'undefined' ? localStorage : undefined,
});

// A conversation belongs to one resume.
let lastSlug: string | null = null;
useStore.subscribe((s) => {
  if (s.slug === lastSlug) return;
  lastSlug = s.slug;
  useAi.getState().reset();
  useAi.getState().loadJobFor(s.slug);
});
