import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { Inline } from '@core/model';
import { inlineKey } from '@core/patch';
import { domToInline, inlineToHtml, plainPaste } from '@core/rich';
import { useStore } from '../store';
import { cx } from '../ui';
import { useFocus } from './actions';

const input = 'h-8 w-full rounded-ctl border border-line2 bg-bg px-2 text-[13px] outline-none placeholder:text-ink3 focus:border-accent';

/**
 * A one-line field. It keeps its own draft while focused: the document normalizes what you type (a trailing
 * space is trimmed), and pushing that back into the box would eat the space and jump the caret.
 */
export function PlainField({ value, onCommit, onClear, label, placeholder, className, style, path, serif }: { value: string; onCommit(v: string): void; /** Called when the field is left empty (not while typing, so clearing and retyping never drops it). */ onClear?(): void; label: string; placeholder?: string; className?: string; /** Width goes here: an inline width always beats the base `w-full`. */ style?: CSSProperties; /** Lets other code move focus here (and select the text) through useFocus. */ path?: string; serif?: boolean }) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  const wanted = useFocus((s) => !!path && s.path === path);
  useEffect(() => {
    if (!wanted) return;
    ref.current?.focus();
    ref.current?.select();
    useFocus.getState().clear();
  }, [wanted]);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  return (
    <input
      ref={ref}
      value={draft}
      style={style}
      aria-label={label}
      placeholder={placeholder ?? label}
      spellCheck={false}
      className={cx(input, serif && 'font-serif text-[15px] font-medium', className)}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        if (!draft.trim() && value && onClear) onClear();
        else setDraft(value);
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        onCommit(e.target.value);
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
          // one undo stack for everything: the browser's own per-field undo would fork it
          e.preventDefault();
          const st = useStore.getState();
          e.shiftKey ? st.redo() : st.undo();
        }
      }}
    />
  );
}

/**
 * The block the toolbar acts on: the last one focused. It is kept after blur on purpose, because using the
 * link box moves focus out of the block, and the toolbar still has to know where to apply the link.
 */
let activeRich: HTMLElement | null = null;

export const richCommand = (cmd: 'bold' | 'italic') => {
  if (!activeRich) return;
  activeRich.focus();
  document.execCommand(cmd);
};

/** A selection as character offsets. A DOM Range would not survive the block re-rendering when it loses focus. */
export interface RichSelection {
  el: HTMLElement;
  start: number;
  end: number;
}

export function richSelection(): RichSelection | null {
  const sel = getSelection();
  const el = activeRich;
  if (!el || !sel?.rangeCount || !el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) return null;
  const r = sel.getRangeAt(0);
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(r.startContainer, r.startOffset);
  const start = before.toString().length;
  return { el, start, end: start + r.toString().length };
}

function rangeFromOffsets(el: HTMLElement, start: number, end: number): Range {
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let setStart = false;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const len = n.textContent!.length;
    if (!setStart && start <= pos + len) (range.setStart(n, start - pos), (setStart = true));
    if (setStart && end <= pos + len) return (range.setEnd(n, end - pos), range);
    pos += len;
  }
  range.selectNodeContents(el);
  range.collapse(false);
  return range;
}

/** Link the saved selection. Returns false when nothing was selected, so the caller can say so. */
export function richLink(url: string, saved: RichSelection | null): boolean {
  if (!saved || saved.start === saved.end || !saved.el.isConnected) return false;
  saved.el.focus();
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(rangeFromOffsets(saved.el, saved.start, saved.end));
  return document.execCommand('createLink', false, url);
}

function placeCaret(el: HTMLElement, at: 'start' | 'end') {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(at === 'start');
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/**
 * Formatted text you type into. The DOM is the source while you are typing; the document is the source for
 * everything else. They are compared as the reader sees them, so the box is only rewritten when the document
 * changed from outside (undo, an AI edit, a file change), never in response to your own typing.
 */
export function RichText({ value, onChange, onEnter, onBackspaceEmpty, placeholder, label, path, className }: { value: Inline[]; onChange(i: Inline[]): void; onEnter?(): void; onBackspaceEmpty?(): void; placeholder: string; label: string; path: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef('');
  const [empty, setEmpty] = useState(value.length === 0);

  useLayoutEffect(() => {
    const el = ref.current!;
    const key = inlineKey(value);
    if (key !== shown.current) {
      const focus = document.activeElement === el;
      el.innerHTML = inlineToHtml(value);
      shown.current = key;
      if (focus) placeCaret(el, 'end');
    }
    setEmpty(!el.textContent);
  }, [value]);

  useEffect(() => () => {
    if (activeRich === ref.current) activeRich = null;
  }, []);

  const wanted = useFocus((s) => s.path === path);
  useEffect(() => {
    if (!wanted) return;
    const { at, clear } = useFocus.getState();
    ref.current?.focus();
    if (ref.current) placeCaret(ref.current, at);
    clear();
  }, [wanted]);

  return (
    <div className="relative">
      <div
        ref={ref}
        role="textbox"
        aria-multiline="false"
        aria-label={label}
        data-path={path}
        contentEditable
        suppressContentEditableWarning
        spellCheck
        className={cx('min-h-[1.6em] rounded-ctl px-1.5 py-[3px] text-[13px] leading-[1.5] break-words outline-none focus:bg-bg focus:ring-1 focus:ring-accent/60 [&_a]:text-accent [&_a]:underline', className)}
        onFocus={(e) => (activeRich = e.currentTarget)}
        onBlur={(e) => {
          // settle on the document's version (e.g. <b> becomes <strong>)
          const el = e.currentTarget;
          el.innerHTML = inlineToHtml(value);
          shown.current = inlineKey(value);
          setEmpty(!el.textContent);
        }}
        onInput={(e) => {
          const inline = domToInline(e.currentTarget);
          shown.current = inlineKey(inline);
          setEmpty(!e.currentTarget.textContent);
          onChange(inline);
        }}
        onPaste={(e) => {
          e.preventDefault(); // Word and web pages bring spans, fonts and colors; only the text is wanted
          document.execCommand('insertText', false, plainPaste(e.clipboardData.getData('text/plain')));
        }}
        onDrop={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          const mod = e.metaKey || e.ctrlKey;
          const k = e.key.toLowerCase();
          if (mod && k === 'z') {
            e.preventDefault();
            const st = useStore.getState();
            e.shiftKey ? st.redo() : st.undo();
          } else if (mod && k === 'b') (e.preventDefault(), document.execCommand('bold'));
          else if (mod && k === 'i') (e.preventDefault(), document.execCommand('italic'));
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onEnter?.();
          } else if (e.key === 'Backspace' && !e.currentTarget.textContent && onBackspaceEmpty) {
            e.preventDefault();
            onBackspaceEmpty();
          }
        }}
      />
      {empty && <span className="pointer-events-none absolute top-[3px] left-1.5 text-[13px] text-ink3 select-none">{placeholder}</span>}
    </div>
  );
}
