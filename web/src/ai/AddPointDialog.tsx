import { AlertTriangle, Check, CircleAlert, Loader2, Minus, Pencil } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useMemo, useState } from 'react';
import { Elapsed } from '../panels/Copilot';
import { useStore } from '../store';
import { Button, cx } from '../ui';
import type { JobAnalysis } from '@core/match';
import { Diff } from './HunkCard';
import { coverageAfter, formatAnswers, hunkBody, useAi, type AddFlow, type AddPoint, type AddQuestion, type HunkView, type Message } from './store';

const BODY = 'scroll-thin mt-4 min-h-[132px] flex-1 overflow-y-auto';
const FOOTER = 'mt-5 flex items-center justify-end gap-2';
const FIELD = 'scroll-thin w-full resize-none rounded-ctl border border-line2 bg-bg px-2.5 py-2 text-[13px] leading-[1.5] outline-none placeholder:text-ink3 focus:border-accent';

/** The point being added, or the list of them. It stays put across every phase. */
function Points({ points }: { points: AddPoint[] }) {
  const nice = <span className="ml-1.5 text-[11px] text-ink3">nice to have</span>;
  if (points.length === 1) {
    return (
      <p className="mt-3 rounded-ctl bg-panel2 px-2.5 py-2 text-[12.5px] leading-[1.45]">
        “{points[0]!.text}”{points[0]!.kind === 'nice' && nice}
      </p>
    );
  }
  return (
    <div className="mt-3 rounded-ctl bg-panel2 px-2.5 py-2">
      <p className="mb-1 text-[11.5px] font-medium text-ink2">All {points.length} points</p>
      <ul className="scroll-thin max-h-[84px] list-disc space-y-0.5 overflow-y-auto pl-4 text-[12.5px] leading-[1.4] marker:text-ink3">
        {points.map((p) => (
          <li key={`${p.kind}:${p.text}`}>
            {p.text}
            {p.kind === 'nice' && nice}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The AI's questions, one box each, about whichever points it could not place on its own. Keyed by message, so a new round starts empty. */
export function Questions({ questions }: { questions: AddQuestion[] }) {
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ''));
  const { answerAdd, closeAdd } = useAi.getState();
  const many = questions.length > 1;
  const any = answers.some((a) => a.trim());
  const send = () => any && void answerAdd(formatAnswers(questions, answers));
  return (
    <>
      <div className={cx(BODY, 'space-y-4')}>
        {many && <p className="text-[12px] text-ink3">A few questions, so each point goes in the right place. Leave one blank to skip it.</p>}
        {questions.map((q, i) => (
          <div key={i} className="space-y-1.5">
            {many && q.about && <p className="truncate text-[11.5px] font-medium text-ink3">{q.about}</p>}
            <label htmlFor={`add-q-${i}`} className="block text-[13px] leading-[1.5] text-ink">
              {q.question}
            </label>
            <textarea
              id={`add-q-${i}`}
              autoFocus={i === 0}
              rows={many ? 2 : 3}
              value={answers[i]}
              placeholder="Your answer"
              onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (i < questions.length - 1) document.getElementById(`add-q-${i + 1}`)?.focus();
                else send();
              }}
              className={FIELD}
            />
          </div>
        ))}
      </div>
      <div className={FOOTER}>
        <Button variant="ghost" className="mr-auto" onClick={closeAdd}>
          Cancel
        </Button>
        <Button variant="ghost" onClick={() => void answerAdd(formatAnswers(questions, []))}>
          Skip, use your best guess
        </Button>
        <Button variant="primary" disabled={!any} onClick={send}>
          {many ? 'Send answers' : 'Send answer'}
        </Button>
      </div>
    </>
  );
}

/** One proposed change: the diff, and the person's own wording instead if they want it. */
export function Change({ messageId, hunk, many, included, editing, onInclude, onEditing }: { messageId: string; hunk: HunkView; many: boolean; included: boolean; editing: boolean; onInclude: (on: boolean) => void; onEditing: (on: boolean) => void }) {
  const editHunk = useAi.getState().editHunk;
  const canEdit = hunk.op !== 'delete';
  const body = hunkBody(hunk);
  const edited = hunk.after !== hunk.proposed;
  return (
    <div className={cx('space-y-1.5', !included && 'opacity-50')}>
      {(many || canEdit) && (
        <div className="flex min-h-5 items-center justify-between gap-2">
          {many ? (
            <label className="flex items-center gap-1.5 text-[12px] text-ink2">
              <input type="checkbox" checked={included} onChange={(e) => onInclude(e.target.checked)} className="size-3.5 accent-accent" />
              Include
            </label>
          ) : (
            <span />
          )}
          <span className="flex items-center gap-2.5">
            {edited && <span className="text-[11.5px] text-ink3">Edited</span>}
            {canEdit && included && (
              <button type="button" onClick={() => onEditing(!editing)} className="press inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
                {editing ? <Check size={12} /> : <Pencil size={12} />}
                {editing ? 'Done' : 'Edit'}
              </button>
            )}
          </span>
        </div>
      )}
      <Diff before={hunk.before} after={hunk.after} anchor={hunk.anchor} />
      {editing && included && (
        <div className="space-y-1">
          <textarea
            autoFocus
            rows={2}
            value={body}
            aria-label="Edit the suggested text"
            onChange={(e) => editHunk(messageId, hunk.id, e.target.value)}
            className={cx(FIELD, 'max-h-48 font-mono text-[12.5px]')}
            style={{ fieldSizing: 'content' } as React.CSSProperties}
          />
          <p className="flex items-center gap-3 text-[11.5px] text-ink3">
            Your wording replaces the suggestion. Enter starts a new line.
            {edited && (
              <button type="button" className="press text-accent hover:underline" onClick={() => editHunk(messageId, hunk.id, hunkBody({ after: hunk.proposed, proposed: hunk.proposed }))}>
                Reset to the suggestion
              </button>
            )}
          </p>
        </div>
      )}
      {included && hunk.warning && (
        <p className="flex items-start gap-1.5 text-[12px] text-warn">
          <AlertTriangle size={13} className="mt-[2px] shrink-0" />
          {hunk.warning}
        </p>
      )}
      {included && canEdit && body.trim() === '' && <p className="text-[12px] text-warn">Write something, or leave this change out.</p>}
    </div>
  );
}

/** The proposal: every change with a switch and an editor, and what the resume would cover if they were all applied. Keyed by message. */
export function Review({ msg, flow, markdown, analysis }: { msg: Message; flow: AddFlow; markdown: string; analysis: JobAnalysis | null }) {
  const { acceptAdd, discardAdd } = useAi.getState();
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState<ReadonlySet<number>>(new Set());
  const proposal = msg.proposal!;
  const hunks = proposal.hunks.filter((h) => h.status === 'pending');
  const many = hunks.length > 1;
  const included = hunks.filter((h) => !excluded.has(h.id));
  const empty = included.some((h) => h.op !== 'delete' && hunkBody(h).trim() === '');
  const coverage = useMemo(
    () =>
      coverageAfter(
        markdown,
        included.map((h) => proposal.ops[h.id]!),
        analysis,
        flow.points,
      ),
    [markdown, proposal, analysis, flow.points, excluded],
  );
  const toggle = (set: ReadonlySet<number>, id: number, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  const missed = coverage?.filter((c) => !c.covered) ?? [];
  return (
    <>
      <div className={cx(BODY, 'space-y-3')}>
        {msg.text && <p className="text-[13px] leading-[1.5] whitespace-pre-wrap">{msg.text}</p>}
        {hunks.map((h) => (
          <Change
            key={h.id}
            messageId={msg.id}
            hunk={h}
            many={many}
            included={!excluded.has(h.id)}
            editing={editing.has(h.id)}
            onInclude={(on) => setExcluded((s) => toggle(s, h.id, !on))}
            onEditing={(on) => setEditing((s) => toggle(s, h.id, on))}
          />
        ))}
        {coverage && flow.points.length > 1 && (
          <div className="rounded-ctl border border-line px-2.5 py-2">
            <p className="mb-1 text-[11.5px] font-medium text-ink2">With these changes</p>
            <ul className="space-y-1">
              {coverage.map((c) => (
                <li key={`${c.point.kind}:${c.point.text}`} className="flex items-start gap-2 text-[12px]">
                  {c.covered ? <Check size={13} className="mt-[2px] shrink-0 text-ok" /> : <Minus size={13} className="mt-[2px] shrink-0 text-ink3" />}
                  <span className={cx(!c.covered && 'text-ink2')}>
                    {c.point.text}
                    {!c.covered && <span className="ml-1.5 text-[11px] text-ink3">not counted</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {coverage && flow.points.length === 1 && missed.length > 0 && included.length > 0 && (
          <p className="flex items-start gap-1.5 text-[12px] text-warn">
            <AlertTriangle size={13} className="mt-[2px] shrink-0" />
            The match checker will not count “{flow.points[0]!.text}” with this wording.
          </p>
        )}
        {proposal.dropped.length > 0 && <p className="text-[11.5px] text-ink3">{proposal.dropped.join(' ')}</p>}
      </div>
      <div className={FOOTER}>
        <Button variant="ghost" onClick={discardAdd}>
          Discard
        </Button>
        <Button
          variant="primary"
          disabled={!included.length || empty}
          onClick={() =>
            void acceptAdd(
              included.map((h) => h.id),
            )
          }
        >
          <Check size={14} /> {many ? `Add ${included.length} change${included.length === 1 ? '' : 's'}` : 'Add to resume'}
        </Button>
      </div>
    </>
  );
}

/**
 * "+" and "Add all" on the Job tab land here. One panel with a fixed top edge: the AI works, may ask questions, and proposes the
 * changes, all in the same place. Nothing is applied until it is accepted; accepting is one undo step, and the match score on the
 * Job tab (computed live from the resume text) updates by itself when this closes.
 */
export function AddPointDialog() {
  const add = useAi((s) => s.add);
  const markdown = useStore((s) => s.markdown);
  const analysis = useAi((s) => s.job.analysis);
  const msg = useAi((s) => (s.add?.messageId ? s.messages.find((m) => m.id === s.add!.messageId) : undefined));
  const { closeAdd, stopAdd, retryAdd } = useAi.getState();
  const dropped = msg?.proposal?.dropped ?? [];
  const many = (add?.points.length ?? 0) > 1;

  return (
    <Dialog.Root open={!!add} onOpenChange={(o) => !o && closeAdd()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade fixed inset-0 z-40 bg-black/30 backdrop-blur-[1px]" />
        <Dialog.Content className="pop fixed top-[12%] left-1/2 z-50 flex max-h-[80vh] w-[500px] max-w-[94vw] -translate-x-1/2 flex-col rounded-card border border-line2 bg-panel p-5 shadow-2xl">
          <Dialog.Title className="font-serif text-[18px] font-medium">{many ? 'Add all to your resume' : 'Add to your resume'}</Dialog.Title>
          <Dialog.Description className="mt-1 text-[12.5px] text-ink2">The AI picks the place. Nothing changes until you accept, and you can reword anything first.</Dialog.Description>
          {add && (
            <>
              <Points points={add.points} />

              {add.phase === 'question' && msg ? (
                <Questions key={msg.id} questions={msg.questions ?? [{ about: '', question: msg.text }]} />
              ) : add.phase === 'review' && msg?.proposal ? (
                <Review key={msg.id} msg={msg} flow={add} markdown={markdown} analysis={analysis} />
              ) : (
                <>
                  <div className={BODY} aria-live="polite">
                    {add.phase === 'working' && (
                      <div role="status" className="space-y-1.5">
                        <p className="flex items-center gap-2 text-[12.5px] text-ink2">
                          <Loader2 size={14} className="animate-spin text-ink3" />
                          {many ? `Placing all ${add.points.length} points` : 'Finding the best place for it'}
                          <Elapsed />
                        </p>
                        <p className="text-[11.5px] text-ink3">{many ? 'This can take a minute. It may ask you a few short questions first.' : 'It may ask you one short question first.'}</p>
                      </div>
                    )}
                    {add.phase === 'nothing' && (
                      <div className="space-y-2">
                        <p className="text-[13px] leading-[1.5] whitespace-pre-wrap">{msg?.text || 'The AI did not find an edit to make.'}</p>
                        {dropped.length > 0 && <p className="text-[11.5px] text-ink3">{dropped.join(' ')}</p>}
                      </div>
                    )}
                    {add.phase === 'error' && (
                      <p role="alert" className="flex items-start gap-2 text-[12.5px] text-ink">
                        <CircleAlert size={14} className="mt-[2px] shrink-0 text-err" />
                        {add.error}
                      </p>
                    )}
                  </div>

                  <div className={FOOTER}>
                    {add.phase === 'working' && (
                      <Button variant="ghost" onClick={stopAdd}>
                        Stop
                      </Button>
                    )}
                    {add.phase === 'nothing' && (
                      <Button variant="outline" onClick={closeAdd}>
                        Close
                      </Button>
                    )}
                    {add.phase === 'error' && (
                      <>
                        <Button variant="ghost" onClick={closeAdd}>
                          Close
                        </Button>
                        <Button variant="primary" onClick={() => void retryAdd()}>
                          Try again
                        </Button>
                      </>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
