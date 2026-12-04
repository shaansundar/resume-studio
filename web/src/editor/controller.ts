import { isolateHistory, redo, undo, undoDepth, redoDepth } from '@codemirror/commands';
import { EditorSelection, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Origin, createEditorState, metaField, minimalChanges, setMeta, type MetaState } from './state';

export interface EditorChange {
  markdown: string;
  meta: MetaState;
  docChanged: boolean;
  metaChanged: boolean;
  origin?: 'external' | 'ai' | 'load';
}

type Listener = (c: EditorChange) => void;

/**
 * The single EditorView, shared by the markdown editor, the form view and typist mode (they all edit
 * through transactions on this state). React components never hold the view directly.
 */
class EditorController {
  view: EditorView | null = null;
  private onChange: Listener = () => {};
  private onSelect: (head: number) => void = () => {};
  private onHistory: (d: { undo: number; redo: number }) => void = () => {};
  private pending: { markdown: string; meta: MetaState } | null = null;
  /** Extensions the UI layer adds (the AI selection menu). Passed in so this module never imports React code. */
  private extra: Extension[] = [];

  subscribe(fns: { change?: Listener; select?: (head: number) => void; history?: (d: { undo: number; redo: number }) => void }) {
    if (fns.change) this.onChange = fns.change;
    if (fns.select) this.onSelect = fns.select;
    if (fns.history) this.onHistory = fns.history;
  }

  attach(parent: HTMLElement, extra: Extension[] = []): EditorView {
    this.view?.destroy();
    this.extra = extra;
    this.view = new EditorView({ parent, state: this.makeState(this.pending?.markdown ?? '', this.pending?.meta ?? { designId: 'classic', designOverrides: {}, elementOverrides: {} }) });
    return this.view;
  }

  detach() {
    if (this.view) this.pending = { markdown: this.markdown, meta: this.meta }; // survive a remount (StrictMode, HMR)
    this.view?.destroy();
    this.view = null;
  }

  private makeState(markdown: string, meta: MetaState) {
    return createEditorState(markdown, meta, [
      ...this.extra,
      EditorView.updateListener.of((u) => {
        const metaChanged = u.transactions.some((tr) => tr.effects.some((e) => e.is(setMeta)));
        if (u.docChanged || metaChanged) {
          const origin = u.transactions.map((tr) => tr.annotation(Origin)).find(Boolean);
          this.onChange({ markdown: u.state.doc.toString(), meta: u.state.field(metaField), docChanged: u.docChanged, metaChanged, origin });
        }
        if (u.selectionSet || u.docChanged) this.onSelect(u.state.selection.main.head);
        if (u.docChanged || metaChanged || u.transactions.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'))) {
          this.onHistory({ undo: undoDepth(u.state), redo: redoDepth(u.state) });
        }
      }),
    ]);
  }

  /** Replace the whole editor state (switching resumes). History starts fresh. */
  load(markdown: string, meta: MetaState) {
    this.pending = { markdown, meta };
    this.view?.setState(this.makeState(markdown, meta));
    this.onHistory({ undo: 0, redo: 0 });
  }

  get markdown(): string {
    return this.view?.state.doc.toString() ?? this.pending?.markdown ?? '';
  }
  get meta(): MetaState {
    return this.view ? this.view.state.field(metaField) : (this.pending?.meta ?? { designId: 'classic', designOverrides: {}, elementOverrides: {} });
  }

  /** One undoable design change. */
  dispatchMeta(meta: MetaState, userEvent = 'design') {
    this.view?.dispatch({ effects: setMeta.of(meta), userEvent });
  }

  /** Apply text/meta from disk or the AI as a minimal, undoable change (cursor and scroll survive). */
  applyExternal(markdown: string, meta: MetaState | null, origin: 'external' | 'ai' = 'external') {
    const v = this.view;
    if (!v) return;
    const changes = minimalChanges(v.state.doc.toString(), markdown);
    const metaDiffers = meta && JSON.stringify(meta) !== JSON.stringify(v.state.field(metaField));
    if (!changes.length && !metaDiffers) return;
    v.dispatch({ changes, effects: metaDiffers ? setMeta.of(meta) : [], annotations: [Origin.of(origin), isolateHistory.of('full')], userEvent: origin === 'ai' ? 'ai.accept' : 'external' });
  }

  /**
   * A user-style edit from the typist view: several field-level changes as ONE transaction (one undo step).
   * `userEvent` decides undo grouping: CodeMirror only merges consecutive edits whose event starts with
   * `input.type` or `delete`, so typing uses 'input.type.form' and structural edits use anything else.
   * The view must stay mounted (it is hidden, not removed, while the typist view is open), so a missing view is a bug, not a no-op.
   */
  applyChanges(changes: Array<{ from: number; to: number; insert: string }>, userEvent = 'input.form') {
    if (!this.view) throw new Error('The markdown editor is not mounted, so the edit would be lost.');
    // CodeMirror joins an edit into the previous undo step when it is typing-like, adjacent and under 500 ms later,
    // whatever the previous edit was. Typing right after Enter would otherwise undo together with the new bullet.
    const typing = userEvent.startsWith('input.type');
    this.view.dispatch({ changes, userEvent, annotations: typing ? [] : isolateHistory.of('full') });
  }

  /** Call after the editor pane becomes visible again (it is measured while hidden otherwise). */
  requestMeasure() {
    this.view?.requestMeasure();
  }

  undo() {
    return this.view ? undo(this.view) : false;
  }
  redo() {
    return this.view ? redo(this.view) : false;
  }
  focus() {
    this.view?.focus();
  }

  jumpTo(pos: number, opts: { focus?: boolean; end?: number } = {}) {
    const v = this.view;
    if (!v) return;
    const head = Math.min(pos, v.state.doc.length);
    v.dispatch({ selection: EditorSelection.range(head, Math.min(opts.end ?? head, v.state.doc.length)), effects: EditorView.scrollIntoView(head, { y: 'center' }) });
    if (opts.focus !== false) v.focus();
  }
}

export const editor = new EditorController();
