import { lintDesign, type Finding } from '@core/design/bounds';
import { lintResume } from '@core/ats/lint';
import { CircleAlert, CircleCheck, Info, ScanSearch, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useStore } from '../store';
import { Button, Group, cx } from '../ui';

const ICON = { error: CircleAlert, warning: TriangleAlert, info: Info } as const;
const TONE = { error: 'text-err', warning: 'text-warn', info: 'text-ink3' } as const;

function FindingList({ findings }: { findings: Finding[] }) {
  if (!findings.length) return <p className="flex items-center gap-1.5 py-1 text-[12px] text-ok"><CircleCheck size={14} />Nothing to flag.</p>;
  return (
    <ul className="space-y-1.5">
      {findings.map((f, i) => {
        const Icon = ICON[f.severity];
        return (
          <li key={`${f.code}-${i}`} className="flex gap-2 text-[12px] leading-snug">
            <Icon size={14} className={cx('mt-px shrink-0', TONE[f.severity])} />
            <span className="text-ink2">{f.message}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function AtsPanel() {
  const doc = useStore((s) => s.doc);
  const design = useStore((s) => s.design);
  const pageCount = useStore((s) => s.pageCount);
  const report = useStore((s) => s.lastReport);
  const busy = useStore((s) => s.busy);
  const run = useStore((s) => s.runAtsCheck);
  const [showText, setShowText] = useState(false);

  const content = useMemo(() => (doc && design ? lintResume(doc, design, { isCv: design.runningHeader.enabled, pageCount }) : []), [doc, design, pageCount]);
  const designFindings = useMemo(() => (design ? lintDesign(design) : []), [design]);
  const errors = content.filter((f) => f.severity === 'error').length + designFindings.filter((f) => f.severity === 'error').length;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scroll-thin">
      <div className="border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          {errors ? <CircleAlert size={18} className="text-err" /> : <CircleCheck size={18} className="text-ok" />}
          <div>
            <div className="text-[13px] font-semibold">{errors ? `${errors} thing${errors > 1 ? 's' : ''} to fix before sending` : 'Looks ATS-safe'}</div>
            <div className="text-[11.5px] text-ink3">Single column, real text, standard headings. The check below proves it on the actual file.</div>
          </div>
        </div>
      </div>

      <Group title="Text extraction check" aside={report && <span className={cx('num text-[11.5px] font-semibold', report.pass ? 'text-ok' : 'text-err')}>{report.pass ? 'Passed' : 'Failed'} · {Math.round(report.score * 100)}%</span>}>
        <p className="mb-2 text-[11.5px] text-ink3">Renders your PDF, reads the text back out the way an applicant tracking system does, and compares it with what you wrote.</p>
        <Button variant="outline" size="sm" disabled={busy === 'ats'} onClick={() => void run('pdf')}>
          <ScanSearch size={14} />
          {busy === 'ats' ? 'Checking…' : report ? 'Run again' : 'Run check'}
        </Button>
        {report && (
          <div className="mt-3 space-y-2">
            {report.pageCount !== undefined && <p className="num text-[12px] text-ink2">{report.pageCount} page{report.pageCount > 1 ? 's' : ''}</p>}
            {!!report.missing?.length && <p className="text-[12px] text-err">Missing from the file: {report.missing.join(', ')}</p>}
            {!!report.extra?.length && <p className="text-[12px] text-warn">Extra words read: {report.extra.join(', ')}</p>}
            <FindingList findings={report.findings.filter((f) => f.severity !== 'info')} />
            {report.extractedText && (
              <>
                <button className="press text-[12px] text-accent hover:underline" onClick={() => setShowText(!showText)}>
                  {showText ? 'Hide' : 'Show'} what an ATS reads
                </button>
                {showText && <pre className="scroll-thin max-h-72 overflow-auto rounded-ctl bg-panel2 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-ink2">{report.extractedText}</pre>}
              </>
            )}
          </div>
        )}
      </Group>

      <Group title="Content" aside={<span className="num text-[11.5px] text-ink3">{content.length}</span>}>
        <FindingList findings={content} />
      </Group>

      <Group title="Design" defaultOpen={designFindings.length > 0} aside={<span className="num text-[11.5px] text-ink3">{designFindings.length}</span>}>
        <FindingList findings={designFindings} />
      </Group>
    </div>
  );
}
