import { defaultKeymap, history, historyKeymap, indentWithTab, invertedEffects } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, bracketMatching, syntaxHighlighting } from '@codemirror/language';
import { searchKeymap, search } from '@codemirror/search';
import { Annotation, EditorState, Facet, StateEffect, StateField, type ChangeSpec, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, keymap, placeholder } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { diffChars } from 'diff';
import type { ElementOverrides } from '@core/render/atoms';

/**
 * One undo stack for everything. The document text and the design (chosen design, tweaks, per-element
 * overrides) both live in this EditorState, so typing, slider changes, AI accepts and external edits
 * undo and redo in the order they happened.
 */

export interface MetaState {
  designId: string;
  designOverrides: Record<string, unknown>;
  elementOverrides: ElementOverrides;
}

export const DEFAULT_META: MetaState = { designId: 'classic', designOverrides: {}, elementOverrides: {} };

export const setMeta = StateEffect.define<MetaState>();
/** Marks a transaction that came from disk or the AI rather than the user's own typing (not auto-saved back). */
export const Origin = Annotation.define<'external' | 'ai' | 'load'>();

const initialMeta = Facet.define<MetaState, MetaState>({ combine: (v) => v[0] ?? DEFAULT_META });

export const metaField = StateField.define<MetaState>({
  create: (state) => state.facet(initialMeta),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setMeta)) value = e.value;
    return value;
  },
});

const metaHistory = invertedEffects.of((tr) => {
  const out: StateEffect<MetaState>[] = [];
  for (const e of tr.effects) if (e.is(setMeta)) out.push(setMeta.of(tr.startState.field(metaField)));
  return out;
});

const highlight = HighlightStyle.define([
  { tag: t.heading1, color: 'var(--accent)', fontWeight: '700' },
  { tag: [t.heading2, t.heading3, t.heading4], color: 'var(--accent)', fontWeight: '650' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: 'var(--ink-2)', textDecoration: 'underline' },
  { tag: t.url, color: 'var(--ink-3)' },
  { tag: [t.processingInstruction, t.contentSeparator, t.monospace], color: 'var(--ink-3)' },
  { tag: t.quote, color: 'var(--ink-2)' },
  { tag: t.meta, color: 'var(--ink-3)' },
]);

export function createEditorState(markdownText: string, meta: MetaState, extra: Extension[] = []): EditorState {
  return EditorState.create({
    doc: markdownText,
    extensions: [
      initialMeta.of(meta),
      metaField,
      metaHistory,
      history({ newGroupDelay: 600 }),
      drawSelection(),
      EditorView.lineWrapping,
      bracketMatching(),
      search({ top: true }),
      markdown({ base: markdownLanguage }),
      syntaxHighlighting(highlight),
      placeholder('Start with a name between --- lines, then ## Experience …'),
      keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
      EditorView.contentAttributes.of({ 'aria-label': 'Resume markdown', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
      ...extra,
    ],
  });
}

const MAX_DIFF_CHARS = 60_000;

/** Minimal change set turning `from` into `to`, so the cursor, scroll position and undo survive an external edit. */
export function minimalChanges(from: string, to: string): ChangeSpec[] {
  if (from === to) return [];
  if (from.length + to.length > MAX_DIFF_CHARS) return [{ from: 0, to: from.length, insert: to }];
  const changes: ChangeSpec[] = [];
  let pos = 0;
  for (const part of diffChars(from, to)) {
    if (part.added) changes.push({ from: pos, insert: part.value });
    else if (part.removed) {
      changes.push({ from: pos, to: pos + part.value.length });
      pos += part.value.length;
    } else pos += part.value.length;
  }
  return changes;
}
