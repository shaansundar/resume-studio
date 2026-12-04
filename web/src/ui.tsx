import { Popover, Slider as RSlider, Switch as RSwitch, Tooltip } from 'radix-ui';
import { forwardRef, useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'outline' | 'soft'; size?: 'sm' | 'md' | 'icon' };
export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button({ variant = 'ghost', size = 'md', className, ...p }, ref) {
  return (
    <button
      ref={ref}
      {...p}
      className={cx(
        'press inline-flex shrink-0 items-center justify-center gap-1.5 rounded-ctl font-medium whitespace-nowrap select-none disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' && 'h-7 px-2.5 text-[12px]',
        size === 'md' && 'h-8 px-3 text-[13px]',
        size === 'icon' && 'size-8',
        variant === 'primary' && 'bg-accent text-accent-ink hover:opacity-90',
        variant === 'ghost' && 'text-ink2 hover:bg-panel2 hover:text-ink',
        variant === 'soft' && 'bg-accent-soft text-accent hover:opacity-80',
        variant === 'outline' && 'border border-line2 bg-panel text-ink hover:bg-panel2',
        className,
      )}
    />
  );
});

export function Tip({ label, children, kbd, side = 'bottom' }: { label: string; children: ReactNode; kbd?: string; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <Tooltip.Root delayDuration={500}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content side={side} sideOffset={6} className="fade z-50 flex items-center gap-1.5 rounded-ctl bg-ink px-2 py-1 text-[11.5px] text-bg shadow-lg">
          {label}
          {kbd && <span className="opacity-60">{kbd}</span>}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export const Kbd = ({ children }: { children: ReactNode }) => <kbd className="rounded border border-line2 bg-panel2 px-1 font-mono text-[10.5px] text-ink2">{children}</kbd>;

export function Segmented<T extends string | number>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: ReactNode; title?: string }>; label?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-ctl bg-panel2 p-0.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cx('press h-6 rounded-[5px] px-2.5 text-[12px] font-medium', o.value === value ? 'bg-panel text-ink shadow-sm' : 'text-ink2 hover:text-ink')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <RSwitch.Root checked={checked} onCheckedChange={onChange} aria-label={label} className={cx('press relative h-[18px] w-[30px] rounded-full transition-colors', checked ? 'bg-accent' : 'bg-line2')}>
      <RSwitch.Thumb className="block size-3.5 translate-x-0.5 rounded-full bg-white shadow transition-transform duration-150 data-[state=checked]:translate-x-[14px]" />
    </RSwitch.Root>
  );
}

/** Label + slider + numeric field. `onChange` fires live while dragging; `onCommit` once on release. */
export function SliderRow(p: { label: string; value: number; min: number; max: number; step: number; unit?: string; onChange: (v: number) => void; onCommit: (v: number) => void; hint?: string }) {
  const [text, setText] = useState(String(p.value));
  useEffect(() => setText(String(+p.value.toFixed(3))), [p.value]);
  const clamp = (v: number) => Math.min(p.max, Math.max(p.min, Math.round(v / p.step) * p.step));
  const commitText = () => {
    const n = parseFloat(text);
    if (Number.isNaN(n)) return setText(String(p.value));
    p.onCommit(+clamp(n).toFixed(3));
  };
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 py-1" title={p.hint}>
      <label className="text-[12px] text-ink2">{p.label}</label>
      <div className="flex items-center gap-1">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commitText}
          onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), undefined)}
          inputMode="decimal"
          aria-label={p.label}
          className="num h-6 w-12 rounded border border-transparent bg-panel2 px-1.5 text-right text-[12px] outline-none hover:border-line2 focus:border-accent"
        />
        <span className="w-5 text-[11px] text-ink3">{p.unit}</span>
      </div>
      <RSlider.Root className="relative col-span-2 flex h-4 touch-none items-center select-none" min={p.min} max={p.max} step={p.step} value={[Math.min(p.max, Math.max(p.min, p.value))]} onValueChange={([v]) => p.onChange(v!)} onValueCommit={([v]) => p.onCommit(v!)}>
        <RSlider.Track className="relative h-[3px] grow rounded-full bg-line2">
          <RSlider.Range className="absolute h-full rounded-full bg-accent/70" />
        </RSlider.Track>
        <RSlider.Thumb aria-label={p.label} className="block size-3.5 rounded-full border border-accent bg-panel shadow-sm transition-transform hover:scale-110 focus-visible:scale-110 active:scale-95" />
      </RSlider.Root>
    </div>
  );
}

export function SelectRow<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <label className="text-[12px] text-ink2">{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value as T)} aria-label={label} className="h-7 max-w-[60%] cursor-pointer rounded-ctl border border-line2 bg-panel px-1.5 text-[12px] outline-none hover:bg-panel2 focus:border-accent">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-[12px] text-ink2">{label}</span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

export function Group({ title, children, defaultOpen = true, aside }: { title: string; children: ReactNode; defaultOpen?: boolean; aside?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-line px-4 py-3">
      <div className="mb-1 flex items-center justify-between">
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="press flex items-center gap-1.5 text-[11.5px] font-semibold text-ink">
          <svg width="8" height="8" viewBox="0 0 8 8" className={cx('text-ink3 transition-transform duration-150', open && 'rotate-90')}>
            <path d="M2 1l4 3-4 3z" fill="currentColor" />
          </svg>
          {title}
        </button>
        {aside}
      </div>
      {open && <div>{children}</div>}
    </section>
  );
}

export { Popover, Tooltip };
