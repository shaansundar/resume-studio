import { ArrowDown, ArrowUp, Eye, EyeOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '../ui';
import { inlineToText } from '@core/format/text';
import { useStore } from '../store';
import { moveSection, setHiddenAt } from '../visual/actions';

/** A small icon button for a row. It does not take focus from whatever you were editing. */
function RowButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="press grid size-5 shrink-0 place-items-center rounded-ctl text-ink3 outline-none hover:bg-line hover:text-ink focus-visible:ring-1 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-30"
    >
      {children}
    </button>
  );
}

/**
 * Section/entry navigator. Clicking jumps the editor (and so the preview highlight) to that source line.
 * Hover or focus a section to move it up or down, or to hide it from the resume (it stays in the file, dimmed here, with its eye always showing).
 */
export function Outline() {
  const doc = useStore((s) => s.doc);
  const cursor = useStore((s) => s.cursor);
  const jump = useStore((s) => s.jumpToSource);
  if (!doc) return null;
  const within = (src?: { start: number; end: number }) => !!src && cursor >= src.start && cursor <= src.end;
  const last = doc.sections.length - 1;
  return (
    <nav aria-label="Outline" className="scroll-thin h-full w-[188px] shrink-0 overflow-y-auto border-r border-line bg-panel py-2 text-[12px]">
      <button onClick={() => doc.header.src && jump(doc.header.src.start)} className={cx('press block w-full truncate px-3 py-1 text-left font-medium', within(doc.header.src) ? 'text-accent' : 'text-ink')}>
        {doc.header.name || 'Header'}
      </button>
      {doc.sections.map((s, k) => {
        const name = s.heading || 'Intro';
        return (
          <div key={s.id} className="mt-1">
            <div className="group/sec relative">
              <button
                onClick={() => s.src && jump(s.src.start)}
                title={s.hidden ? `${name} (hidden from the resume)` : undefined}
                className={cx(
                  'press block w-full truncate py-1 pl-3 text-left font-semibold group-focus-within/sec:pr-[68px] group-hover/sec:pr-[68px]',
                  s.hidden ? 'pr-8' : 'pr-3',
                  within(s.src) ? 'bg-accent-soft text-accent' : 'text-ink2 hover:text-ink',
                  s.hidden && 'opacity-50',
                )}
              >
                {name}
              </button>
              {s.heading && (
                <span className="absolute inset-y-0 right-1 flex items-center">
                  <span className="flex opacity-0 transition-opacity group-focus-within/sec:opacity-100 group-hover/sec:opacity-100">
                    <RowButton label={`Move ${name} up`} disabled={k === 0} onClick={() => moveSection(k, k - 1)}>
                      <ArrowUp size={12} />
                    </RowButton>
                    <RowButton label={`Move ${name} down`} disabled={k === last} onClick={() => moveSection(k, k + 1)}>
                      <ArrowDown size={12} />
                    </RowButton>
                  </span>
                  {/* the eye is the one control that stays on screen once a section is hidden, so what is hidden can be seen at a glance */}
                  <span className={cx(!s.hidden && 'opacity-0 transition-opacity group-focus-within/sec:opacity-100 group-hover/sec:opacity-100')}>
                    <RowButton label={s.hidden ? `Show ${name} on the resume` : `Hide ${name} from the resume`} onClick={() => setHiddenAt(k, !s.hidden)}>
                      {s.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                    </RowButton>
                  </span>
                </span>
              )}
            </div>
            {s.items.map((it) =>
              it.type === 'entry' ? (
                <button
                  key={it.id}
                  onClick={() => jump(it.src.start)}
                  className={cx('press block w-full truncate py-0.5 pr-3 pl-6 text-left', within(it.fullSrc ?? it.src) ? 'text-accent' : 'text-ink3 hover:text-ink', s.hidden && 'opacity-50')}
                >
                  {inlineToText(it.title)}
                </button>
              ) : null,
            )}
          </div>
        );
      })}
    </nav>
  );
}
