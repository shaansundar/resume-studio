import { StateEffect, StateField } from '@codemirror/state';
import { EditorView, ViewPlugin, showTooltip, type Tooltip } from '@codemirror/view';
import { CircleAlert, CornerDownLeft, Loader2, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from '../ui';
import { ProposalView } from './HunkCard';
import { useAi } from './store';

/**
 * Quick actions on selected text. A CodeMirror tooltip (so positioning, scrolling and wrapping are handled)
 * with a small React bar inside. The result is a normal proposal, shown here as one hunk to accept or dismiss,
 * and also kept in the Copilot conversation.
 */

const ACTIONS: Array<{ label: string; prompt: string }> = [
  { label: 'Tighten', prompt: 'Rewrite the selected text to be tighter and more concrete. Keep every fact and number exactly as it is.' },
  { label: 'Punchier', prompt: 'Rewrite the selection so each bullet opens with a strong, specific action verb. Keep every fact and number exactly as it is.' },
  { label: 'Quantify', prompt: 'Make the selected text more measurable. Where a result has no number, add a visible placeholder like [X%] or [N users]. Never invent a number.' },
  { label: 'Shorter', prompt: 'Shorten the selected text by about a third without losing its key fact.' },
];

const arm = StateEffect.define<boolean>();
const pin = StateEffect.define<{ from: number; to: number } | null>();

/** True after a finished selection gesture; any later selection or text change disarms until the next one. */
const armed = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(arm)) return e.value;
    return tr.docChanged || tr.selection ? false : v;
  },
});

/** The range an in-flight or finished inline suggestion belongs to. Follows edits. */
const pinned = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(pin)) return e.value;
    return v ? { from: tr.changes.mapPos(v.from, -1), to: tr.changes.mapPos(v.to, 1) } : null;
  },
});

const tooltipField = showTooltip.compute([armed, pinned, 'selection'], (state): Tooltip | null => {
    const pinnedRange = state.field(pinned);
    const sel = state.selection.main;
    const range = pinnedRange ?? (state.field(armed) && sel.to - sel.from >= 3 ? { from: sel.from, to: sel.to } : null);
    if (!range) return null;
    return {
      pos: range.from,
      end: range.to,
      above: true,
      strictSide: false,
      arrow: false,
      create: (view) => {
        const dom = document.createElement('div');
        dom.className = 'rs-inline-tip';
        const root = createRoot(dom);
        root.render(<InlineBar view={view} />);
        return { dom, destroy: () => queueMicrotask(() => root.unmount()) };
      },
    };
  });

const theme = EditorView.baseTheme({
  '.cm-tooltip.cm-tooltip-above': { border: 'none', background: 'transparent', zIndex: '30' },
});

/** Unpins the tooltip when the AI store says the inline suggestion is decided (accepted, dismissed, cancelled). */
const syncPin = ViewPlugin.define((view) => {
  const off = useAi.subscribe((s, prev) => {
    if (prev.inline && !s.inline && view.state.field(pinned)) view.dispatch({ effects: [pin.of(null), arm.of(false)] });
  });
  return { destroy: off };
});

export function inlineMenu(): import('@codemirror/state').Extension {
  return [
    armed,
    pinned,
    theme,
    tooltipField,
    syncPin,
    EditorView.domEventHandlers({
      mouseup: (_e, view) => {
        setTimeout(() => !view.state.selection.main.empty && view.dispatch({ effects: arm.of(true) }), 0);
      },
      keyup: (e, view) => {
        if (e.shiftKey || e.key === 'Shift' || (e.key === 'a' && (e.metaKey || e.ctrlKey))) setTimeout(() => !view.state.selection.main.empty && view.dispatch({ effects: arm.of(true) }), 0);
      },
    }),
  ];
}

/** Called by the bar when an action starts: pins the tooltip to the selection so it survives a click elsewhere. */
function pinSelection(v: EditorView) {
  const { from, to } = v.state.selection.main;
  v.dispatch({ effects: pin.of({ from, to }) });
  return { from, to };
}

function InlineBar({ view }: { view: EditorView }) {
  const inline = useAi((s) => s.inline);
  const message = useAi((s) => (s.inline ? s.messages.find((m) => m.id === s.inline!.messageId) : undefined));
  const busy = useAi((s) => s.busy);
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState('');

  const run = (instruction: string, label?: string) => {
    const sel = pinSelection(view);
    setAsking(false);
    setText('');
    void useAi.getState().send(instruction, { mode: 'inline', selection: sel, lane: 'fast', label });
  };
  const close = () => {
    useAi.getState().dismissInline();
    view.dispatch({ effects: [pin.of(null), arm.of(false)] });
  };

  const shell = 'pop-in w-[min(420px,86vw)] rounded-card border border-line2 bg-panel p-2 shadow-xl';

  if (inline && message) {
    return (
      <div className={shell} onMouseDown={(e) => e.preventDefault()}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 px-1 pt-0.5">
            {message.pending ? (
              <p className="flex items-center gap-2 text-[12.5px] text-ink2" role="status">
                <Loader2 size={13} className="animate-spin text-ink3" /> Working on it
              </p>
            ) : message.error ? (
              <div className="space-y-2" role="alert">
                <p className="flex items-start gap-2 text-[12.5px]">
                  <CircleAlert size={13} className="mt-[2px] shrink-0 text-err" /> {message.error}
                </p>
                <Button size="sm" variant="outline" onClick={() => void useAi.getState().retry(message.id)}>
                  <RotateCcw size={12} /> Try again
                </Button>
              </div>
            ) : message.proposal?.hunks.length ? (
              <ProposalView message={message} compact />
            ) : (
              <p className="text-[12.5px] whitespace-pre-wrap">{message.text || 'No change suggested.'}</p>
            )}
          </div>
          <Button size="icon" className="size-6 shrink-0" aria-label="Close" onClick={close}>
            <X size={13} />
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={shell} onMouseDown={(e) => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); }}>
      {asking ? (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) run(text.trim());
          }}
        >
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setAsking(false)} aria-label="What should change in the selection?" placeholder="What should change?" className="h-7 min-w-0 flex-1 rounded-ctl border border-line2 bg-bg px-2 text-[12.5px] outline-none focus:border-accent" />
          <Button type="submit" size="icon" variant="primary" className="size-7" aria-label="Send" disabled={!text.trim()}>
            <CornerDownLeft size={13} />
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="AI actions for the selection">
          {ACTIONS.map((a) => (
            <Button key={a.label} size="sm" disabled={busy} onClick={() => run(a.prompt, `${a.label}: selected text`)}>
              {a.label}
            </Button>
          ))}
          <Button size="sm" disabled={busy} onClick={() => setAsking(true)}>
            Ask…
          </Button>
        </div>
      )}
    </div>
  );
}
