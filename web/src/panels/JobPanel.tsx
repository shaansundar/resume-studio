import { Check, ClipboardCopy, Download, Loader2, Minus, Plus, Sparkles, Wand2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { hashText, liveMatch, missingPoints, useAi, type AddPoint } from '../ai/store';
import { useStore } from '../store';
import { useUi } from '../ui-state';
import { Button, Tip, cx } from '../ui';

const area = 'scroll-thin w-full resize-y rounded-ctl border border-line2 bg-bg px-2.5 py-2 text-[13px] leading-[1.5] outline-none placeholder:text-ink3 focus:border-accent';

function Score({ value }: { value: number }) {
  const tone = value >= 75 ? 'bg-ok' : value >= 45 ? 'bg-warn' : 'bg-err';
  return (
    <div className="flex items-center gap-3">
      <span className="num font-serif text-[30px] leading-none" aria-label={`Match ${value} percent`}>
        {value}
        <span className="text-[16px] text-ink3">%</span>
      </span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel2" role="presentation">
        <div className={cx('h-full rounded-full transition-[width] duration-300 ease-out', tone)} style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}

/** "+": tells the AI the person has this and asks it to put it on the resume. The dialog takes over from here; nothing moves on the page. */
function AddButton({ point, disabled, className }: { point: AddPoint; disabled: boolean; className?: string }) {
  return (
    <Tip label="I have this: add it to my resume" side="top">
      <button
        type="button"
        aria-label={`Add “${point.text}” to my resume`}
        disabled={disabled}
        onClick={() => void useAi.getState().startAdd(point)}
        className={cx('press grid shrink-0 place-items-center text-ink2 hover:bg-panel2 hover:text-ink disabled:pointer-events-none disabled:opacity-40', className)}
      >
        <Plus size={12} strokeWidth={2.25} />
      </button>
    </Tip>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function JobPanel() {
  const job = useStore((s) => s.job);
  const setJob = useStore((s) => s.setJob);
  const coverLetter = useStore((s) => s.coverLetter);
  const setCoverLetter = useStore((s) => s.setCoverLetter);
  const markdown = useStore((s) => s.markdown);
  const slug = useStore((s) => s.slug);
  const title = useStore((s) => s.resumes.find((r) => r.slug === s.slug)?.title ?? 'resume');
  const analysis = useAi((s) => s.job.analysis);
  const forText = useAi((s) => s.job.forText);
  const analyzing = useAi((s) => s.job.busy);
  const analyzeError = useAi((s) => s.job.error);
  const busy = useAi((s) => s.busy);
  const letter = useAi((s) => s.letter);
  const status = useAi((s) => s.status);
  const [notes, setNotes] = useState('');
  const addOpen = useAi((s) => s.add !== null);

  const match = useMemo(() => liveMatch(markdown, analysis), [markdown, analysis]);
  const stale = !!analysis && forText !== hashText(job.trim());
  const canAnalyze = job.trim().length >= 20;
  const aiDown = !!status && !status.available;
  const goCopilot = () => useUi.getState().set({ inspectorOpen: true, inspectorTab: 'copilot' });
  const cantAdd = busy || aiDown || addOpen;
  const points = useMemo(() => (match ? missingPoints(match) : []), [match]);

  return (
    <div className="scroll-thin min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4">
      <section className="space-y-2.5">
        <label htmlFor="job-text" className="block text-[12px] font-semibold text-ink2">
          Job description
        </label>
        <textarea id="job-text" className={cx(area, 'min-h-[120px]')} rows={6} value={job} onChange={(e) => setJob(e.target.value)} placeholder="Paste the posting here. It stays with this resume and is only sent to the AI when you ask." />
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant={analysis && !stale ? 'outline' : 'primary'} disabled={!canAnalyze || analyzing || aiDown} onClick={() => void useAi.getState().analyzeJob()}>
            {analyzing ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            {analysis ? (stale ? 'Re-analyze' : 'Analyzed') : 'Analyze'}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!canAnalyze || busy || aiDown}
            onClick={() => {
              goCopilot();
              void useAi.getState().tailor();
            }}
          >
            <Wand2 size={13} /> Tailor my resume
          </Button>
        </div>
        {analyzeError && (
          <p role="alert" className="text-[12px] text-err">
            {analyzeError}
          </p>
        )}
        {stale && <p className="text-[12px] text-ink3">The description changed since it was analyzed.</p>}
      </section>

      {analysis && match && (
        <section className="space-y-4" aria-label="Match">
          {(analysis.title || analysis.company) && <p className="text-[12.5px] text-ink2">{[analysis.title, analysis.company].filter(Boolean).join(' at ')}</p>}
          <Score value={match.score} />
          <p className="text-[11.5px] text-ink3">Counts how many of the job’s requirements your resume text covers. It updates as you edit. It is a guide, not a promise about any one ATS.</p>

          {/* Always shown, so the list below does not jump when the last point is covered. */}
          <div className="flex min-h-[54px] items-center gap-3 rounded-card border border-line2 bg-panel2 px-3 py-2" aria-label="Add all">
            {points.length > 0 ? (
              <>
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-semibold">
                    {points.length} point{points.length > 1 ? 's' : ''} not on your resume
                  </div>
                  <div className="text-[11.5px] leading-[1.4] text-ink3">Tell the AI you have them all. It places each one, and asks about any it needs.</div>
                </div>
                <Button size="sm" variant="primary" disabled={cantAdd} onClick={() => void useAi.getState().startAddAll(points)}>
                  <Plus size={13} strokeWidth={2.25} /> Add all
                </Button>
              </>
            ) : (
              <p className="flex items-center gap-2 text-[12.5px] text-ink2">
                <Check size={14} className="shrink-0 text-ok" /> Everything the job asks for is on your resume.
              </p>
            )}
          </div>

          <ul className="space-y-1.5">
            {match.results.map((r, i) => (
              <li key={i} className="flex items-start gap-2 text-[12.5px]">
                {r.hit ? <Check size={14} className="mt-[2px] shrink-0 text-ok" /> : <Minus size={14} className="mt-[2px] shrink-0 text-ink3" />}
                <span className={cx('min-w-0 flex-1', !r.hit && 'text-ink2')}>
                  {r.requirement.text}
                  {r.requirement.kind === 'nice' && <span className="ml-1.5 text-[11px] text-ink3">nice to have</span>}
                </span>
                {/* The slot stays when a row is covered, so the text never re-wraps as the list updates. */}
                <span className="-my-px grid size-5 shrink-0 place-items-center">{!r.hit && <AddButton point={{ text: r.requirement.text, kind: r.requirement.kind, keywords: r.requirement.keywords }} disabled={cantAdd} className="size-5 rounded-full border border-line2" />}</span>
              </li>
            ))}
          </ul>

          {match.missingKeywords.length > 0 && (
            <div className="space-y-1.5">
              <h3 className="text-[12px] font-semibold text-ink2">Terms the job uses that your resume does not</h3>
              <div className="flex flex-wrap gap-1.5">
                {match.missingKeywords.map((k) => (
                  <span key={k} className="inline-flex items-stretch overflow-hidden rounded-full border border-line2">
                    <button
                      className="press py-0.5 pr-2 pl-2.5 text-[12px] hover:bg-panel2"
                      title="Ask the AI whether your experience supports this"
                      onClick={() => {
                        useAi.getState().setDraft(`Where could I truthfully mention “${k}”? Only suggest an edit if my existing experience supports it. Otherwise tell me it is a gap.`);
                        goCopilot();
                      }}
                    >
                      {k}
                    </button>
                    <AddButton point={{ text: k, kind: 'term', keywords: [k] }} disabled={cantAdd} className="w-6 border-l border-line2" />
                  </span>
                ))}
              </div>
              <p className="text-[11.5px] text-ink3">Click a term to ask where it honestly fits. Press + if you have the skill and want it added. Do not add skills you do not have.</p>
            </div>
          )}
        </section>
      )}

      <section className="space-y-2.5 border-t border-line pt-5">
        <label htmlFor="letter-text" className="block text-[12px] font-semibold text-ink2">
          Cover letter
        </label>
        <textarea id="letter-text" className={cx(area, 'min-h-[160px] font-serif text-[14px]')} rows={8} value={coverLetter} onChange={(e) => setCoverLetter(e.target.value)} placeholder="Write one yourself, or draft it from your resume and the job description." />
        <input value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Notes for the letter" placeholder="Optional: what to emphasise" className="h-8 w-full rounded-ctl border border-line2 bg-bg px-2.5 text-[13px] outline-none placeholder:text-ink3 focus:border-accent" />
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" disabled={letter.busy || !job.trim() || aiDown} onClick={() => void useAi.getState().writeCoverLetter(notes.trim() || undefined)}>
            {letter.busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            {coverLetter.trim() ? 'Redraft' : 'Draft with AI'}
          </Button>
          <Button size="sm" variant="ghost" disabled={!coverLetter.trim()} onClick={() => void navigator.clipboard.writeText(coverLetter)}>
            <ClipboardCopy size={13} /> Copy
          </Button>
          <Button size="sm" variant="ghost" disabled={!coverLetter.trim()} onClick={() => download(`${(slug ?? title).replace(/[^\w-]+/g, '-')}-cover-letter.txt`, coverLetter)}>
            <Download size={13} /> Download
          </Button>
        </div>
        {!job.trim() && <p className="text-[11.5px] text-ink3">Add the job description above to draft a letter.</p>}
        {letter.error && (
          <p role="alert" className="text-[12px] text-err">
            {letter.error}
          </p>
        )}
      </section>
    </div>
  );
}
