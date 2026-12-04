import { ArrowUp, Check, CircleAlert, Loader2, Minus, RotateCcw, Settings2, Sparkles, Square, Trash2 } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { EFFORT_LABELS, OPENCODE_MODELS } from '@core/ai-models';
import { api, isHostedStatus, type AgyModel, type AiProvider, type AiSettings, type AiStatus, type HostedAiStatus } from '../api';
import { isHostedMode } from '../auth/store';
import { startLinkedInImport } from '../ai/flows';
import { ProposalView } from '../ai/HunkCard';
import { useAi, type Message } from '../ai/store';
import { useStore } from '../store';
import { Button, Segmented, Tip, cx } from '../ui';

const SUGGESTIONS: Array<{ label: string; text: string }> = [
  { label: 'Tighten my bullets', text: 'Make my experience bullets more concise and concrete. Change only where it helps, and do not add any numbers I have not given.' },
  { label: 'Stronger summary', text: 'Rewrite my summary so it opens with my strongest, most relevant fact. Keep it to three sentences.' },
  { label: 'Find the weak spots', text: 'Review my resume and tell me the three weakest spots, with a concrete fix for each. Do not change anything yet.' },
];

export function Elapsed() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="num text-ink3">{s}s</span>;
}

function Progress({ p }: { p: NonNullable<Message['progress']> }) {
  return (
    <div className="space-y-2" role="status">
      <p className="flex items-center gap-2 text-[12.5px] text-ink2">
        <Loader2 size={14} className="animate-spin text-ink3" />
        {p.phase === 'reading' ? 'Reading your LinkedIn profile in Chrome' : 'Writing suggestions from your profile'}
        <Elapsed />
      </p>
      {p.steps.length > 0 && (
        <ul className="space-y-1 pl-0.5 text-[12px]">
          {p.steps.map((s) => (
            <li key={s.label} className={cx('flex items-center gap-2', s.state === 'done' ? 'text-ink2' : 'text-ink3')}>
              <span className="grid size-3.5 place-items-center">
                {s.state === 'done' ? <Check size={12} /> : s.state === 'running' ? <Loader2 size={12} className="animate-spin" /> : s.state === 'skipped' ? <Minus size={12} /> : <span className="size-1 rounded-full bg-line2" />}
              </span>
              {s.label}
              {s.state === 'skipped' && p.phase === 'writing' && <span className="text-ink3">not available</span>}
            </li>
          ))}
        </ul>
      )}
      {p.phase === 'reading' && <p className="text-[11.5px] leading-[1.4] text-ink3">Read-only. Only your profile pages are opened, in your own Chrome. Stop cancels it.</p>}
    </div>
  );
}

function Bubble({ m }: { m: Message }) {
  const retry = useAi((s) => s.retry);
  if (m.role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="max-w-[88%] rounded-card bg-accent-soft px-3 py-2 text-[13px] leading-[1.45] break-words whitespace-pre-wrap text-ink">{m.text}</p>
      </div>
    );
  }
  if (m.pending && m.progress) return <Progress p={m.progress} />;
  if (m.pending) {
    return (
      <p className="flex items-center gap-2 text-[12.5px] text-ink2" role="status">
        <Loader2 size={14} className="animate-spin text-ink3" />
        {m.kind === 'tailor' ? 'Tailoring with the deeper model. This can take a minute.' : 'Working on it'}
        <Elapsed />
      </p>
    );
  }
  if (m.error) {
    return (
      <div className="space-y-2 rounded-card border border-err/40 bg-err/8 px-3 py-2.5" role="alert">
        <p className="flex items-start gap-2 text-[12.5px] text-ink">
          <CircleAlert size={14} className="mt-[2px] shrink-0 text-err" />
          {m.error}
        </p>
        {m.retry && (
          <Button size="sm" variant="outline" onClick={() => void retry(m.id)}>
            <RotateCcw size={12} /> Try again
          </Button>
        )}
      </div>
    );
  }
  return <ProposalView message={m} />;
}

const PROVIDER_NAME = { claude: 'Claude Code', agy: 'Antigravity', opencode: 'OpenCode' } as const;
const FIELD = 'h-8 w-full rounded-ctl border border-line2 bg-bg px-2 text-[13px] outline-none focus:border-accent';

type OpencodeSettings = Pick<AiSettings, 'opencodeFast' | 'opencodeDeep'>;

/** Each lane: a model from the catalog and an effort level that model accepts. The catalog is the only source, so nothing else can be picked. */
function OpencodeFields({ settings, save }: { settings: OpencodeSettings; save: (patch: Partial<AiSettings>) => Promise<void> }) {
  const lane = (key: 'opencodeFast' | 'opencodeDeep', label: string) => {
    const choice = settings[key];
    const model = OPENCODE_MODELS.find((m) => m.id === choice.model) ?? OPENCODE_MODELS[0];
    return (
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-[12px] font-medium">{label}</legend>
        <select
          aria-label={`${label}: model`}
          className={FIELD}
          value={model.id}
          onChange={(e) => {
            const next = OPENCODE_MODELS.find((m) => m.id === e.target.value)!;
            const effort = (next.efforts as readonly string[]).includes(choice.effort) ? choice.effort : next.defaultEffort;
            void save({ [key]: { model: next.id, effort } });
          }}
        >
          {OPENCODE_MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <select aria-label={`${label}: effort`} className={FIELD} value={choice.effort} onChange={(e) => void save({ [key]: { model: model.id, effort: e.target.value } })}>
          {model.efforts.map((e) => (
            <option key={e} value={e}>
              {`Effort: ${EFFORT_LABELS[e] ?? e}`}
            </option>
          ))}
        </select>
      </fieldset>
    );
  };
  return (
    <>
      {lane('opencodeFast', 'Quick edits and chat')}
      {lane('opencodeDeep', 'Tailoring, import, cover letters')}
      <p className="text-[11.5px] text-ink3">Higher effort thinks longer: slower, and more thorough on hard requests.</p>
    </>
  );
}

function useSaveSettings() {
  const load = useAi((s) => s.loadStatus);
  return async (patch: Partial<AiSettings>) => {
    try {
      await api.aiSettings(patch);
    } finally {
      await load();
    }
  };
}

const SettingsTrigger = ({ label }: { label: string }) => (
  <Tip label={label}>
    <Popover.Trigger asChild>
      <Button size="icon" className="size-7" aria-label={label}>
        <Settings2 size={14} />
      </Button>
    </Popover.Trigger>
  </Tip>
);

const popoverClass = 'pop z-50 w-[296px] space-y-3 rounded-card border border-line2 bg-panel p-3.5 shadow-xl';

/** Hosted: one provider. The person picks the models and efforts, and sees what is left of today's allowance. */
function HostedModelSettings({ status }: { status: HostedAiStatus }) {
  const save = useSaveSettings();
  const { allowance } = status;
  return (
    <Popover.Root>
      <SettingsTrigger label="AI models" />
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={popoverClass}>
          <p className="text-[12px] text-ink2">Requests run on OpenCode with the model you pick. The text of your request and your resume is sent there to write the answer.</p>
          <OpencodeFields settings={status.settings} save={save} />
          {allowance.limit > 0 && (
            <p className="num text-[11.5px] text-ink3">
              {allowance.remaining} of {allowance.limit} AI requests left today
            </p>
          )}
          {!status.available && <p className="text-[11.5px] text-warn">The AI is not set up on this site yet.</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function LocalModelSettings({ status }: { status: AiStatus | null }) {
  const save = useSaveSettings();
  const [fast, setFast] = useState('');
  const [deep, setDeep] = useState('');
  const [models, setModels] = useState<AgyModel[] | null>(null);
  const provider = status?.settings.provider ?? 'claude';
  const cli = provider === 'opencode' ? null : provider;
  const fastKey = cli === 'agy' ? 'agyFastModel' : 'fastModel';
  const deepKey = cli === 'agy' ? 'agyDeepModel' : 'deepModel';
  useEffect(() => {
    if (status) {
      setFast(status.settings[fastKey]);
      setDeep(status.settings[deepKey]);
    }
  }, [status?.settings[fastKey], status?.settings[deepKey], provider]);
  // `agy models` takes a few seconds, so it is only asked for when the popover opens on Antigravity
  const opened = (open: boolean) => {
    if (open && provider === 'agy' && !models) void api.aiModels().then((m) => setModels(m.agy), () => setModels([]));
  };
  const switchTo = (p: AiProvider) => {
    void save({ provider: p });
    if (p === 'agy' && !models) void api.aiModels().then((m) => setModels(m.agy), () => setModels([]));
  };
  const picker = (value: string, set: (v: string) => void, key: 'agyFastModel' | 'agyDeepModel' | 'fastModel' | 'deepModel') => {
    const list = provider === 'agy' && models && models.length > 0 ? (models.some((m) => m.id === value) ? models : [{ id: value, label: value }, ...models]) : null;
    return list ? (
      <select className={FIELD} value={value} onChange={(e) => (set(e.target.value), void save({ [key]: e.target.value }))}>
        {list.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    ) : (
      <input className={FIELD} value={value} onChange={(e) => set(e.target.value)} onBlur={() => void save({ [key]: value.trim() || undefined })} />
    );
  };
  const other = status?.providers && !status.providers[provider].available;
  // OpenCode is offered once a key is set on this Mac (OPENCODE_API_KEY), or while it is the chosen provider
  const options: Array<{ value: AiProvider; label: string }> = [{ value: 'claude', label: 'Claude Code' }, { value: 'agy', label: 'Antigravity' }];
  if (status && (status.providers.opencode.available || provider === 'opencode')) options.push({ value: 'opencode', label: 'OpenCode' });
  return (
    <Popover.Root onOpenChange={opened}>
      <SettingsTrigger label="AI provider and models" />
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={popoverClass}>
          <Segmented<AiProvider> label="AI provider" value={provider} onChange={switchTo} options={options} />
          {provider === 'claude' ? (
            <p className="text-[12px] text-ink2">Runs on your own Claude Code login, so these count against your Claude plan. Use any alias or model id.</p>
          ) : provider === 'agy' ? (
            <p className="text-[12px] text-ink2">
              Runs through the <code className="font-mono">agy</code> command on your Antigravity login. Its command, file and browser tools are switched off; its web search cannot be. Replies take longer than Claude Code. Resume Studio deletes agy&apos;s copy of each request afterwards.
            </p>
          ) : (
            <p className="text-[12px] text-ink2">Runs on OpenCode&apos;s cloud models with the <code className="font-mono">OPENCODE_API_KEY</code> this app was started with. The text of your request and your resume is sent to OpenCode.</p>
          )}
          {status && provider === 'opencode' ? (
            <OpencodeFields settings={status.settings} save={save} />
          ) : (
            <>
              <label className="block space-y-1 text-[12px] font-medium">
                Quick edits and chat
                {picker(fast, setFast, fastKey)}
              </label>
              <label className="block space-y-1 text-[12px] font-medium">
                Tailoring, import, cover letters
                {picker(deep, setDeep, deepKey)}
              </label>
            </>
          )}
          {other && <p className="text-[11.5px] text-warn">{provider === 'opencode' ? 'OPENCODE_API_KEY is not set.' : `${PROVIDER_NAME[provider]} was not found on this Mac.`}</p>}
          {status && cli && status.providers[cli].version && (
            <p className="num text-[11.5px] text-ink3">
              {PROVIDER_NAME[cli]} {status.providers[cli].version!.replace(/\s*\(.*\)\s*$/, '')}
            </p>
          )}
          {provider === 'agy' && <p className="text-[11.5px] text-ink3">Reading a LinkedIn profile still uses Claude Code and Chrome. Antigravity writes the resume from what was read.</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ModelSettings() {
  const status = useAi((s) => s.status);
  return status && isHostedStatus(status) ? <HostedModelSettings status={status} /> : <LocalModelSettings status={status} />;
}

export function Copilot() {
  const messages = useAi((s) => s.messages);
  const busy = useAi((s) => s.busy);
  const mode = useAi((s) => s.mode);
  const draft = useAi((s) => s.draft);
  const status = useAi((s) => s.status);
  const { send, cancel, setDraft, setMode, reset, loadStatus, startInterview } = useAi.getState();
  const slug = useStore((s) => s.slug);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages.length, messages.at(-1)?.pending]);
  useEffect(() => {
    // "Ask about a missing keyword" from the Job tab lands here with text ready
    if (draft) inputRef.current?.focus();
  }, [draft === '' ? 0 : 1]);

  const submit = () => {
    const t = draft.trim();
    if (!t || busy) return;
    void send(t);
  };
  const unavailable = status && !status.available;
  const hosted = isHostedMode();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <Segmented
          label="Mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'chat', label: 'Edit' },
            { value: 'interview', label: 'Interview', title: 'The AI asks questions and writes down your answers' },
          ]}
        />
        <div className="flex items-center">
          {messages.length > 0 && (
            <Tip label="Clear conversation">
              <Button size="icon" className="size-7" aria-label="Clear conversation" onClick={reset} disabled={busy}>
                <Trash2 size={14} />
              </Button>
            </Tip>
          )}
          <ModelSettings />
        </div>
      </div>

      {unavailable && (
        <div role="alert" className="border-b border-warn/40 bg-warn/10 px-4 py-3 text-[12.5px]">
          {hosted ? (
            <>
              <p className="font-medium">The AI is not set up on this site yet.</p>
              <p className="mt-0.5 text-ink2">Everything else works. Ask whoever runs this site to add the OpenCode key.</p>
            </>
          ) : status?.provider === 'opencode' ? (
            <>
              <p className="font-medium">OpenCode is not set up.</p>
              <p className="mt-0.5 text-ink2">Start Resume Studio with <code className="font-mono">OPENCODE_API_KEY</code> set, or switch to another provider in the settings next to this message.</p>
            </>
          ) : status?.provider === 'agy' ? (
            <>
              <p className="font-medium">Antigravity was not found.</p>
              <p className="mt-0.5 text-ink2">The AI runs through the <code className="font-mono">agy</code> command. Install it, run <code className="font-mono">agy</code> once to sign in, then reload. Or switch to Claude Code in the settings next to this message.</p>
            </>
          ) : (
            <>
              <p className="font-medium">Claude Code was not found.</p>
              <p className="mt-0.5 text-ink2">The AI runs through the <code className="font-mono">claude</code> command, so there is no API key to manage. Install it, run <code className="font-mono">claude</code> once to sign in, then reload.</p>
            </>
          )}
        </div>
      )}

      <div ref={listRef} className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
        {messages.length === 0 ? (
          <div className="flex flex-col items-start gap-3 pt-4">
            <div className="flex items-center gap-2 text-ink2">
              <Sparkles size={15} />
              <span className="font-serif text-[16px] text-ink">What should we improve?</span>
            </div>
            <p className="text-[12.5px] text-ink2">Ask for an edit or a critique. Every change arrives as a suggestion you accept or dismiss, and accepting is one undo step. Select text in the editor for quick actions.</p>
            <div className="flex w-full flex-col gap-1.5">
              {SUGGESTIONS.map((s) => (
                <button key={s.label} disabled={!!unavailable} onClick={() => void send(s.text, { label: s.label })} className="press rounded-ctl border border-line2 bg-panel px-3 py-2 text-left text-[12.5px] hover:bg-panel2 disabled:opacity-50">
                  {s.label}
                </button>
              ))}
              {!hosted && (
                <button disabled={!!unavailable} onClick={startLinkedInImport} className="press rounded-ctl border border-line2 bg-panel px-3 py-2 text-left text-[12.5px] hover:bg-panel2 disabled:opacity-50">
                  Fill this in from my LinkedIn profile
                </button>
              )}
              <button disabled={!!unavailable} onClick={() => void startInterview()} className="press rounded-ctl border border-line2 bg-panel px-3 py-2 text-left text-[12.5px] hover:bg-panel2 disabled:opacity-50">
                Interview me to fill in what is missing
              </button>
            </div>
          </div>
        ) : (
          messages.map((m) => <Bubble key={m.id} m={m} />)
        )}
      </div>

      <form
        className="border-t border-line p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-end gap-2 rounded-card border border-line2 bg-bg p-1.5 focus-within:border-accent">
          <textarea
            ref={inputRef}
            value={draft}
            rows={1}
            disabled={!slug || !!unavailable}
            aria-label="Message the AI editor"
            placeholder={mode === 'interview' ? 'Your answer…' : hosted ? 'Ask for an edit…' : 'Ask for an edit, or paste your LinkedIn link…'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            className="scroll-thin max-h-32 min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 text-[13px] outline-none placeholder:text-ink3"
            style={{ fieldSizing: 'content' } as React.CSSProperties}
          />
          {busy ? (
            <Tip label="Stop">
              <Button type="button" size="icon" variant="outline" className="size-8" aria-label="Stop" onClick={cancel}>
                <Square size={12} fill="currentColor" />
              </Button>
            </Tip>
          ) : (
            <Button type="submit" size="icon" variant="primary" className={cx('size-8')} aria-label="Send" disabled={!draft.trim()}>
              <ArrowUp size={15} />
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
