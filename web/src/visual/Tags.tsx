import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { inlineToMarkdown, inlineToText } from '@core/format/text';
import type { Inline } from '@core/model';
import { replaceTag, splitTags, tagSource, tagsFromEdit } from '@core/rich';
import { useStore } from '../store';
import { cx } from '../ui';
import { useFocus } from './actions';

/** What the parent does with the group's current tags: it is given the tags as they are in the document right now. */
export type TagEdit = (tags: Inline[][]) => Inline[][];

const text = (v: string): Inline[] => [{ t: 'text', v }];

/** Two tags are the same tag when they read the same, formatting included. */
const same = (a: Inline[] | undefined, b: Inline[]) => !!a && inlineToMarkdown(a) === inlineToMarkdown(b);

/** One tag turned into a text box, sized to what is in it. Enter or leaving the box saves, Escape puts everything back. */
function TagEditor({ tag, onSave, onCancel }: { tag: Inline[]; onSave(raw: string, markdown: boolean, viaKey: boolean): void; onCancel(): void }) {
  const [initial] = useState(() => tagSource(tag));
  const [draft, setDraft] = useState(initial.text);
  const input = useRef<HTMLInputElement>(null);
  // An Enter, Escape or blur settles the edit once; the blur that follows the box closing must not save it again.
  const settled = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const finish = (save: boolean, viaKey = false) => {
    if (settled.current) return;
    settled.current = true;
    if (save && draft !== initial.text) onSave(draft, initial.markdown, viaKey);
    else onCancel();
  };

  return (
    <span className="inline-grid h-6 max-w-full min-w-[3ch] rounded-ctl bg-panel2 ring-1 ring-accent">
      {/* the hidden copy gives the box exactly the width of its text, so nothing around it jumps while typing */}
      <span aria-hidden className="invisible col-start-1 row-start-1 overflow-hidden px-2 text-[12.5px] leading-6 whitespace-pre">
        {draft || ' '}
      </span>
      <input
        ref={input}
        value={draft}
        aria-label={`Edit ${inlineToText(tag)}`}
        spellCheck={false}
        className="col-start-1 row-start-1 h-6 w-full min-w-0 bg-transparent px-2 text-[12.5px] text-ink outline-none"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          const mod = e.metaKey || e.ctrlKey;
          if (mod && e.key.toLowerCase() === 'z' && draft === initial.text) {
            // nothing typed yet: undo means the document's undo, as in the add box
            e.preventDefault();
            finish(false);
            const st = useStore.getState();
            e.shiftKey ? st.redo() : st.undo();
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            finish(true, true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }
        }}
      />
    </span>
  );
}

/**
 * A skill list as tags with a box to add more. Click a tag to edit it: Enter or leaving the box saves, Escape cancels, and
 * clearing it removes the tag. Typing a comma while editing splits it into several tags. In the add box, Enter or a comma
 * adds what you typed (a pasted list is split into tags), the x on a tag removes just that one, and Backspace in the empty
 * box removes the last tag. Nothing is written while you type; a tag is written when it is added or an edit is saved.
 */
export function TagInput({ tags, onEdit, label, path }: { tags: Inline[][]; onEdit(edit: TagEdit, event: string): void; label: string; path: string }) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ index: number; tag: Inline[] } | null>(null);
  const box = useRef<HTMLInputElement>(null);

  const wanted = useFocus((s) => s.path === path);
  useEffect(() => {
    if (!wanted) return;
    box.current?.focus();
    useFocus.getState().clear();
  }, [wanted]);

  // the document can change under an open edit (undo, an external change); an edit of a tag that is gone just closes
  const active = editing && same(tags[editing.index], editing.tag) ? editing : null;
  useEffect(() => {
    if (editing && !active) setEditing(null);
  }, [editing, active]);

  const commit = (raw: string) => {
    const added = splitTags(text(raw));
    setDraft('');
    if (added.length) onEdit((cur) => [...cur, ...added], 'input.form.add');
  };

  const saveEdit = (index: number, original: Inline[], raw: string, markdown: boolean, viaKey: boolean) => {
    const next = tagsFromEdit(raw, markdown);
    setEditing(null);
    // only if the tag at that place is still the one that was clicked
    onEdit((cur) => (same(cur[index], original) ? replaceTag(cur, index, next) : cur), next.length ? 'input.form.edit' : 'delete.form');
    if (viaKey) box.current?.focus();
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
        if (active?.index === i) {
          return <TagEditor key={`edit:${i}`} tag={t} onSave={(raw, markdown, viaKey) => saveEdit(i, t, raw, markdown, viaKey)} onCancel={() => setEditing(null)} />;
        }
        return (
          <span key={`${i}:${inlineToMarkdown(t)}`} className="inline-flex h-6 max-w-full items-center gap-0.5 rounded-ctl bg-panel2 pr-0.5 pl-2 text-[12.5px] text-ink">
            <button
              type="button"
              aria-label={`Edit ${name}`}
              onClick={() => setEditing({ index: i, tag: t })}
              className="min-w-0 cursor-text truncate rounded-ctl text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              {name}
            </button>
            <button
              type="button"
              aria-label={`Remove ${name}`}
              // with an edit open, let the box lose focus first so its text is saved before this tag goes
              onMouseDown={(e) => !active && e.preventDefault()}
              onClick={() => {
                onEdit((cur) => (same(cur[i], t) ? cur.filter((_, j) => j !== i) : cur), 'delete.form');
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
