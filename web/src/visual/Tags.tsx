import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { inlineToText } from '@core/format/text';
import type { Inline } from '@core/model';
import { splitTags } from '@core/rich';
import { useStore } from '../store';
import { cx } from '../ui';
import { useFocus } from './actions';

/** What the parent does with the group's current tags: it is given the tags as they are in the document right now. */
export type TagEdit = (tags: Inline[][]) => Inline[][];

const text = (v: string): Inline[] => [{ t: 'text', v }];

/**
 * A skill list as removable tags with a box to add more. Enter or a comma adds what you typed (a pasted list is
 * split into tags), the x on a tag removes just that one, and Backspace in the empty box removes the last tag.
 * Nothing is written while you type; a tag is written when it is added.
 */
export function TagInput({ tags, onEdit, label, path }: { tags: Inline[][]; onEdit(edit: TagEdit, event: string): void; label: string; path: string }) {
  const [draft, setDraft] = useState('');
  const box = useRef<HTMLInputElement>(null);

  const wanted = useFocus((s) => s.path === path);
  useEffect(() => {
    if (!wanted) return;
    box.current?.focus();
    useFocus.getState().clear();
  }, [wanted]);

  const commit = (raw: string) => {
    const added = splitTags(text(raw));
    setDraft('');
    if (added.length) onEdit((cur) => [...cur, ...added], 'input.form.add');
  };

  return (
    <div
      className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1 rounded-ctl border border-line2 bg-bg px-1.5 py-1 focus-within:border-accent"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) (e.preventDefault(), box.current?.focus());
      }}
    >
      {tags.map((t, i) => {
        const name = inlineToText(t);
        return (
          <span key={`${i}:${name}`} className="inline-flex h-6 max-w-full items-center gap-0.5 rounded-ctl bg-panel2 pr-0.5 pl-2 text-[12.5px] text-ink">
            <span className="truncate">{name}</span>
            <button
              type="button"
              aria-label={`Remove ${name}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onEdit((cur) => cur.filter((_, j) => j !== i), 'delete.form');
                box.current?.focus();
              }}
              className="press grid size-5 shrink-0 place-items-center rounded-ctl text-ink3 hover:bg-line hover:text-ink"
            >
              <X size={11} />
            </button>
          </span>
        );
      })}
      <input
        ref={box}
        value={draft}
        aria-label={label}
        placeholder={tags.length ? 'Add' : 'Add a skill'}
        spellCheck={false}
        className={cx('h-6 min-w-[72px] flex-1 bg-transparent px-1 text-[13px] outline-none placeholder:text-ink3')}
        onChange={(e) => {
          // typing a comma ends the tag
          const v = e.target.value;
          if (v.includes(',')) {
            const last = v.trimEnd().endsWith(',');
            const parts = splitTags(text(v));
            if (last || parts.length > 1) {
              const open = last ? [] : parts.splice(-1);
              if (parts.length) onEdit((cur) => [...cur, ...parts], 'input.form.add');
              setDraft(open.length ? inlineToText(open[0]!) : '');
              return;
            }
          }
          setDraft(v);
        }}
        onBlur={() => draft.trim() && commit(draft)}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData('text/plain');
          if (!pasted.includes(',') && !/[\r\n]/.test(pasted)) return;
          e.preventDefault();
          commit(draft + pasted.replace(/[\r\n]+/g, ','));
        }}
        onKeyDown={(e) => {
          const mod = e.metaKey || e.ctrlKey;
          if (mod && e.key.toLowerCase() === 'z' && !draft) {
            // one undo stack: with nothing pending in the box, undo means the document's undo
            e.preventDefault();
            const st = useStore.getState();
            e.shiftKey ? st.redo() : st.undo();
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (draft.trim()) commit(draft);
          } else if (e.key === 'Backspace' && !draft && tags.length) {
            e.preventDefault();
            onEdit((cur) => cur.slice(0, -1), 'delete.form');
          }
        }}
      />
    </div>
  );
}
