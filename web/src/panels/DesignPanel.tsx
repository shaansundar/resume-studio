import { ATS_BOUNDS, contrastRatio, lintExtraCss } from '@core/design/bounds';
import { FONTS, type FontKey } from '@core/design/fonts';
import { Minimize2, RotateCcw, Save, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { isHostedMode } from '../auth/store';
import { getPath } from '../lib/design';
import { fitToPages } from '../preview/fit';
import { usePreview } from '../preview/state';
import { useStore, notifyBus } from '../store';
import { Button, Group, Popover, Segmented, SelectRow, SliderRow, SwitchRow, Tip, cx } from '../ui';

/** Sliders are generated from ATS_BOUNDS, so the panel can never offer an unsafe value. */
function Bound({ path, label }: { path: string; label?: string }) {
  const design = useStore((s) => s.design)!;
  const set = useStore((s) => s.setDesignValue);
  const b = ATS_BOUNDS[path]!;
  const value = getPath(design, path) as number;
  return <SliderRow label={label ?? b.label} value={value} min={b.min} max={b.max} step={b.step} unit={b.unit === 'em' ? 'em' : b.unit} onChange={(v) => set(path, v)} onCommit={(v) => set(path, v, { commit: true })} />;
}

function Choice<T extends string>({ path, label, options }: { path: string; label: string; options: Array<[T, string]> }) {
  const design = useStore((s) => s.design)!;
  const set = useStore((s) => s.setDesignValue);
  return <SelectRow label={label} value={getPath(design, path) as T} options={options.map(([value, l]) => ({ value, label: l }))} onChange={(v) => set(path, v, { commit: true })} />;
}

function Toggle({ path, label }: { path: string; label: string }) {
  const design = useStore((s) => s.design)!;
  const set = useStore((s) => s.setDesignValue);
  return <SwitchRow label={label} checked={getPath(design, path) as boolean} onChange={(v) => set(path, v, { commit: true })} />;
}

function Color({ path, label }: { path: string; label: string }) {
  const design = useStore((s) => s.design)!;
  const set = useStore((s) => s.setDesignValue);
  const value = getPath(design, path) as string;
  const bg = design.page.background;
  const ratio = contrastRatio(value, bg);
  const text = path.startsWith('colors.') && !['colors.rule'].includes(path);
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <label className="text-[12px] text-ink2" htmlFor={`c-${path}`}>
        {label}
      </label>
      <div className="flex items-center gap-2">
        {text && ratio < 4.5 && (
          <Tip label={`Contrast ${ratio.toFixed(1)}:1 on the page. Aim for 4.5:1 or more so it stays readable and parses cleanly.`}>
            <TriangleAlert size={13} className={ratio < 3 ? 'text-err' : 'text-warn'} />
          </Tip>
        )}
        <span className="num font-mono text-[11px] text-ink3">{value}</span>
        <input id={`c-${path}`} type="color" value={value} onChange={(e) => set(path, e.target.value)} onBlur={() => useStore.getState().commitDraft()} className="h-6 w-8 cursor-pointer rounded border border-line2 bg-transparent p-0.5" />
      </div>
    </div>
  );
}

const fontOptions = (Object.keys(FONTS) as FontKey[]).map((k) => [k, FONTS[k].label] as [FontKey, string]);

function FitControl() {
  const doc = useStore((s) => s.doc);
  const design = useStore((s) => s.design);
  const base = useStore((s) => s.baseDesign);
  const meta = useStore((s) => s.meta);
  const pageCount = useStore((s) => s.pageCount);
  const frame = usePreview((s) => s.frame);
  const [busy, setBusy] = useState(false);

  const run = async (n: number) => {
    if (!frame || !doc || !design || !base) return;
    setBusy(true);
    try {
      const r = await fitToPages(frame, doc, design, base, meta, n);
      if (r.meta !== meta) useStore.getState().commitMeta(r.meta);
      notifyBus.emit({ kind: r.fits ? 'success' : 'info', message: r.summary, action: r.meta !== meta ? { label: 'Undo', run: () => useStore.getState().undo() } : undefined });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
      <div>
        <div className="text-[11.5px] font-semibold">Fit to pages</div>
        <div className="num text-[11.5px] text-ink3">Now {pageCount || '…'} page{pageCount === 1 ? '' : 's'}. Tightens spacing first, only ATS-safe values.</div>
      </div>
      <div className="flex gap-1">
        {[1, 2].map((n) => (
          <Button key={n} variant="outline" size="sm" disabled={busy || !frame} onClick={() => void run(n)} aria-label={`Fit to ${n} page${n > 1 ? 's' : ''}`}>
            <Minimize2 size={12} />
            {n}
          </Button>
        ))}
      </div>
    </div>
  );
}

function ElementOverrides() {
  const overrides = useStore((s) => s.meta.elementOverrides);
  const commit = useStore((s) => s.commitMeta);
  const meta = useStore((s) => s.meta);
  const ids = Object.keys(overrides);
  if (!ids.length) return null;
  return (
    <Group title="Per-element adjustments" aside={<span className="num text-[11px] text-ink3">{ids.length}</span>}>
      <p className="mb-1 text-[11.5px] text-ink3">Made by Alt-dragging a gap or in the form view. They follow the heading text, so renaming a heading drops its adjustment.</p>
      {ids.map((id) => (
        <div key={id} className="flex items-center justify-between gap-2 py-1 text-[12px]">
          <span className="truncate text-ink2" title={id}>
            {id.split('/').at(-1)?.replace(/-/g, ' ')}
          </span>
          <span className="num text-ink3">{Object.entries(overrides[id]!).map(([k, v]) => `${k} ${v}`).join(' · ')}</span>
          <Tip label="Remove this adjustment">
            <Button size="icon" className="size-6" aria-label={`Remove adjustment for ${id}`} onClick={() => { const { [id]: _drop, ...rest } = meta.elementOverrides; commit({ ...meta, elementOverrides: rest }); }}>
              <RotateCcw size={12} />
            </Button>
          </Tip>
        </div>
      ))}
    </Group>
  );
}

function SaveAsDesign() {
  const save = useStore((s) => s.saveAsDesign);
  const [name, setName] = useState('');
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button variant="outline" size="sm">
          <Save size={13} />
          Save as design
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="pop z-50 w-64 rounded-card border border-line2 bg-panel p-3 shadow-xl">
          <p className="mb-2 text-[12px] text-ink2">{isHostedMode() ? 'Keeps these settings as a reusable design. You can use it on any resume.' : 'Keeps these settings as a reusable design file. Claude Code can edit it, and you can use it on any resume.'}</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              void save(name.trim()).then(() => (setOpen(false), setName('')));
            }}
            className="flex gap-2"
          >
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Design name" className="h-8 min-w-0 flex-1 rounded-ctl border border-line2 bg-bg px-2 text-[13px] outline-none focus:border-accent" />
            <Button variant="primary" type="submit" disabled={!name.trim()}>
              Save
            </Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function DesignPanel() {
  const design = useStore((s) => s.design);
  const designs = useStore((s) => s.designs);
  const meta = useStore((s) => s.meta);
  const dropped = useStore((s) => s.droppedOverrides);
  const select = useStore((s) => s.selectDesign);
  const reset = useStore((s) => s.resetDesign);
  const setValue = useStore((s) => s.setDesignValue);
  const dirty = Object.keys(meta.designOverrides).length > 0 || Object.keys(meta.elementOverrides).length > 0;
  const [css, setCss] = useState<string | null>(null);
  const cssFindings = useMemo(() => lintExtraCss(css ?? design?.extraCss ?? ''), [css, design?.extraCss]);
  if (!design) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scroll-thin">
      <div className="border-b border-line px-4 py-3">
        <div className="grid grid-cols-2 gap-1.5">
          {designs.map((d) => (
            <button key={d.id} onClick={() => select(d.id)} aria-pressed={d.id === meta.designId} className={cx('press rounded-ctl border px-2.5 py-1.5 text-left text-[12.5px] leading-tight', d.id === meta.designId ? 'border-accent bg-accent-soft text-accent' : 'border-line2 bg-panel hover:bg-panel2')}>
              <div className="truncate font-medium">{d.design.name}</div>
              <div className="truncate text-[11px] text-ink3">{d.builtin ? 'Built-in' : 'Yours'}</div>
            </button>
          ))}
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" disabled={!dirty} onClick={reset}>
            <RotateCcw size={13} />
            Reset tweaks
          </Button>
          <SaveAsDesign />
        </div>
        {dropped.length > 0 && <p className="mt-2 text-[11.5px] text-warn">Ignored invalid saved values: {dropped.join(', ')}</p>}
      </div>

      <FitControl />

      <Group title="Page">
        <div className="flex items-center justify-between py-1">
          <span className="text-[12px] text-ink2">Paper</span>
          <Segmented
            label="Paper size"
            value={design.page.size}
            onChange={(v) => setValue('page.size', v, { commit: true })}
            options={[
              { value: 'letter', label: 'Letter' },
              { value: 'a4', label: 'A4' },
            ]}
          />
        </div>
        <Bound path="page.margins.top" />
        <Bound path="page.margins.bottom" />
        <Bound path="page.margins.left" />
        <Bound path="page.margins.right" />
        <Color path="page.background" label="Paper color" />
      </Group>

      <Group title="Type">
        <Choice path="fonts.body" label="Body font" options={fontOptions} />
        <Choice path="fonts.heading" label="Heading font" options={fontOptions} />
        <Choice path="fonts.name" label="Name font" options={fontOptions} />
        <Bound path="sizes.name" />
        <Bound path="sizes.headline" />
        <Bound path="sizes.section" />
        <Bound path="sizes.entry" />
        <Bound path="sizes.meta" />
        <Bound path="sizes.body" />
        <Bound path="lineHeight" />
        <Bound path="letterSpacing.name" />
        <Bound path="letterSpacing.section" />
        <Choice path="transform.name" label="Name case" options={[['none', 'As typed'], ['uppercase', 'UPPERCASE']]} />
        <Choice path="transform.section" label="Section case" options={[['none', 'As typed'], ['uppercase', 'UPPERCASE']]} />
      </Group>

      <Group title="Spacing">
        <Bound path="spacing.headerGap" />
        <Bound path="spacing.headerBottom" />
        <Bound path="spacing.section" />
        <Bound path="spacing.sectionTitle" />
        <Bound path="spacing.entry" />
        <Bound path="spacing.entryHead" />
        <Bound path="spacing.bullet" />
        <Bound path="spacing.paragraph" />
        <p className="pt-1 text-[11.5px] text-ink3">Tip: drag any gap on the page to change it. Hold Alt to change just that spot.</p>
      </Group>

      <Group title="Layout" defaultOpen={false}>
        <Choice path="header.align" label="Header alignment" options={[['left', 'Left'], ['center', 'Centered']]} />
        <Choice path="header.layout" label="Header layout" options={[['stacked', 'Stacked'], ['split', 'Name left, contact right']]} />
        <Choice path="header.contactLayout" label="Contact line" options={[['inline', 'One line'], ['stacked', 'One per line']]} />
        <Choice path="header.contactSeparator" label="Contact separator" options={[['|', '|'], ['•', '•'], ['·', '·'], ['—', '—'], [',', ','], [' ', 'Space']]} />
        <Toggle path="header.showLinkLabels" label="Label links (GitHub: …)" />
        <Toggle path="header.rule" label="Rule under header" />
        <Choice path="section.titleStyle" label="Section titles" options={[['plain', 'Plain'], ['rule', 'Underline'], ['overline', 'Overline'], ['bar', 'Side bar']]} />
        <Choice path="entry.layout" label="Entry layout" options={[['split', 'Split (title | dates)'], ['inline', 'Inline'], ['stacked', 'Stacked']]} />
        <Choice path="entry.subtitleStyle" label="Subtitle style" options={[['italic', 'Italic'], ['regular', 'Regular'], ['muted', 'Muted']]} />
        <Choice path="entry.dateStyle" label="Date style" options={[['regular', 'Regular'], ['italic', 'Italic'], ['muted', 'Muted']]} />
        <Choice path="bullets.glyph" label="Bullet" options={[['disc', '•  Disc'], ['dash', '–  Dash'], ['square', '▪  Square'], ['arrow', '›  Arrow'], ['none', 'None']]} />
        <Bound path="bullets.indent" />
        <Choice path="skills.layout" label="Skills" options={[['inline', 'Inline'], ['hanging', 'Labels in a column']]} />
        <Toggle path="links.underline" label="Underline links" />
        <Toggle path="runningHeader.enabled" label="Running header on page 2+" />
      </Group>

      <Group title="Color" defaultOpen={false}>
        <Color path="colors.text" label="Text" />
        <Color path="colors.muted" label="Dates and details" />
        <Color path="colors.heading" label="Section titles" />
        <Color path="colors.name" label="Name" />
        <Color path="colors.accent" label="Accent" />
        <Choice path="emphasis.color" label="Labels and bold text" options={[['text', 'Text color'], ['highlight', 'Highlight']]} />
        {design.emphasis.color === 'highlight' && <Color path="colors.highlight" label="Highlight" />}
        <Color path="colors.rule" label="Rules" />
        <Color path="colors.link" label="Links" />
      </Group>

      <ElementOverrides />

      <Group title="Custom CSS" defaultOpen={false}>
        <p className="mb-1.5 text-[11.5px] text-ink3">Scoped to the resume. Anything that could hurt ATS parsing (columns, floats, hidden text, images) is refused.</p>
        <textarea
          value={css ?? design.extraCss}
          onChange={(e) => setCss(e.target.value)}
          onBlur={() => {
            if (css !== null && !cssFindings.some((f) => f.severity === 'error')) setValue('extraCss', css, { commit: true });
            setCss(null);
          }}
          spellCheck={false}
          rows={5}
          aria-label="Custom CSS"
          className="w-full resize-y rounded-ctl border border-line2 bg-bg p-2 font-mono text-[11.5px] outline-none focus:border-accent"
          placeholder=".rs-section-title { letter-spacing: 0.02em }"
        />
        {cssFindings.map((f) => (
          <p key={f.code} className={cx('mt-1 text-[11.5px]', f.severity === 'error' ? 'text-err' : 'text-warn')}>
            {f.severity === 'error' ? 'Not applied: ' : ''}
            {f.message}
          </p>
        ))}
      </Group>
    </div>
  );
}
