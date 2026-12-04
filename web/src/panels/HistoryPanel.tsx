import { History, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ago } from '../lib/time';
import { useStore } from '../store';
import { Button, Tip, cx } from '../ui';

const LABEL: Record<string, string> = { auto: 'Autosave', ai: 'Before AI edit', external: 'Before outside edit', named: 'Saved version', restore: 'Before restore' };

export function HistoryPanel() {
  const slug = useStore((s) => s.slug);
  const versions = useStore((s) => s.versions);
  const load = useStore((s) => s.loadVersions);
  const restore = useStore((s) => s.restoreVersion);
  const snap = useStore((s) => s.snapshotNamed);
  const saveStatus = useStore((s) => s.saveStatus);
  const [name, setName] = useState('');

  useEffect(() => {
    void load();
  }, [slug, saveStatus === 'saved', load]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        className="flex gap-2 border-b border-line px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void snap(name.trim() || undefined).then(() => setName(''));
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this version (optional)" aria-label="Version name" className="h-8 min-w-0 flex-1 rounded-ctl border border-line2 bg-bg px-2 text-[13px] outline-none focus:border-accent" />
        <Button type="submit" variant="outline">
          Save
        </Button>
      </form>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {versions.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-ink3">
            <History size={22} />
            <p className="text-[12.5px]">Versions appear here as you work. Restoring is undoable.</p>
          </div>
        ) : (
          versions.map((v) => (
            <div key={v.id} className="group flex items-center gap-2 rounded-ctl px-2 py-1.5 hover:bg-panel2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] font-medium">{v.name ?? LABEL[v.reason] ?? v.reason}</div>
                <div className="num text-[11.5px] text-ink3">{ago(v.at)} · {v.chars.toLocaleString()} chars</div>
              </div>
              <Tip label="Restore this version">
                <Button size="icon" className={cx('size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100')} aria-label="Restore this version" onClick={() => void restore(v.id)}>
                  <RotateCcw size={13} />
                </Button>
              </Tip>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
