import { cx } from '../ui';
import { inlineToText } from '@core/format/text';
import { useStore } from '../store';

/** Section/entry navigator. Clicking jumps the editor (and so the preview highlight) to that source line. */
export function Outline() {
  const doc = useStore((s) => s.doc);
  const cursor = useStore((s) => s.cursor);
  const jump = useStore((s) => s.jumpToSource);
  if (!doc) return null;
  const within = (src?: { start: number; end: number }) => !!src && cursor >= src.start && cursor <= src.end;
  return (
    <nav aria-label="Outline" className="scroll-thin h-full w-[188px] shrink-0 overflow-y-auto border-r border-line bg-panel py-2 text-[12px]">
      <button onClick={() => doc.header.src && jump(doc.header.src.start)} className={cx('press block w-full truncate px-3 py-1 text-left font-medium', within(doc.header.src) ? 'text-accent' : 'text-ink')}>
        {doc.header.name || 'Header'}
      </button>
      {doc.sections.map((s) => (
        <div key={s.id} className="mt-1">
          <button onClick={() => s.src && jump(s.src.start)} className={cx('press block w-full truncate px-3 py-1 text-left font-semibold', within(s.src) ? 'bg-accent-soft text-accent' : 'text-ink2 hover:text-ink')}>
            {s.heading ?? 'Intro'}
          </button>
          {s.items.map((it, i) =>
            it.type === 'entry' ? (
              <button key={it.id} onClick={() => jump(it.src.start)} className={cx('press block w-full truncate py-0.5 pr-3 pl-6 text-left', within(it.fullSrc ?? it.src) ? 'text-accent' : 'text-ink3 hover:text-ink')}>
                {inlineToText(it.title)}
              </button>
            ) : null,
          )}
        </div>
      ))}
    </nav>
  );
}
