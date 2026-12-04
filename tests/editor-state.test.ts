// @vitest-environment node
import { undo, redo, undoDepth } from '@codemirror/commands';
import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { Origin, createEditorState, metaField, minimalChanges, setMeta, type MetaState } from '../web/src/editor/state';

const META: MetaState = { designId: 'classic', designOverrides: {}, elementOverrides: {} };

/** A headless stand-in for EditorView: apply transactions and run history commands against it. */
function harness(text = 'hello', meta = META) {
  let state = createEditorState(text, meta);
  const view = { get state() { return state; }, dispatch(...specs: any[]) { state = state.update(...specs).state; } };
  const run = (cmd: (t: any) => boolean) => cmd({ state, dispatch: (tr: any) => (state = tr.state) });
  return { view, run, get state() { return state; } };
}

describe('unified undo (text + design in one history)', () => {
  it('undoes a design change without touching text, and redoes it', () => {
    const h = harness();
    h.view.dispatch({ effects: setMeta.of({ ...META, designOverrides: { sizes: { body: 11 } } }) });
    expect(h.state.field(metaField).designOverrides).toEqual({ sizes: { body: 11 } });
    expect(h.run(undo)).toBe(true);
    expect(h.state.field(metaField).designOverrides).toEqual({});
    expect(h.state.doc.toString()).toBe('hello');
    expect(h.run(redo)).toBe(true);
    expect(h.state.field(metaField).designOverrides).toEqual({ sizes: { body: 11 } });
  });

  it('interleaves typing and design edits in the order they happened', () => {
    const h = harness('a');
    h.view.dispatch({ changes: { from: 1, insert: 'b' }, userEvent: 'input.type' });
    h.view.dispatch({ effects: setMeta.of({ ...META, designId: 'modern' }) });
    h.view.dispatch({ changes: { from: 2, insert: 'c' }, annotations: Origin.of('ai') });
    expect(h.state.doc.toString()).toBe('abc');
    h.run(undo); // the AI edit
    expect(h.state.doc.toString()).toBe('ab');
    expect(h.state.field(metaField).designId).toBe('modern');
    h.run(undo); // the design change
    expect(h.state.field(metaField).designId).toBe('classic');
    expect(h.state.doc.toString()).toBe('ab');
    h.run(undo); // the typing
    expect(h.state.doc.toString()).toBe('a');
    expect(undoDepth(h.state)).toBe(0);
  });

  it('an effect-only transaction is recorded as its own history entry', () => {
    const h = harness();
    h.view.dispatch({ effects: setMeta.of({ ...META, designId: 'compact' }) });
    h.view.dispatch({ effects: setMeta.of({ ...META, designId: 'executive' }) });
    expect(undoDepth(h.state)).toBe(2);
    h.run(undo);
    expect(h.state.field(metaField).designId).toBe('compact');
  });
});

describe('minimalChanges', () => {
  const apply = (from: string, to: string) => {
    const s = EditorState.create({ doc: from });
    return s.update({ changes: minimalChanges(from, to) }).state.doc.toString();
  };
  it('reproduces the target text', () => {
    for (const [a, b] of [['', 'x'], ['x', ''], ['abc', 'abc'], ['- one\n- two\n', '- one\n- 2\n- three\n'], ['aXbXc', 'abc']] as const) expect(apply(a, b)).toBe(b);
  });
  it('keeps the cursor when text changes after it', () => {
    const from = 'line one\nline two\n';
    const to = 'line one\nline TWO\n';
    let s = EditorState.create({ doc: from, selection: { anchor: 4 } });
    s = s.update({ changes: minimalChanges(from, to) }).state;
    expect(s.selection.main.head).toBe(4);
  });
});
