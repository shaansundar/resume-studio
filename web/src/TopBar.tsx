import { ChevronDown, Command, Copy, FilePlus2, FileText, FileUp, Moon, PanelRight, Redo2, Sun, Trash2, Undo2, Check, Download, CloudOff, Loader2, GitBranch } from 'lucide-react';
import { Dialog, DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { AccountMenu } from './auth/AccountMenu';
import { isHostedMode } from './auth/store';
import { useStore } from './store';
import { Button, Kbd, Popover, Tip, cx } from './ui';
import { useUi } from './ui-state';

const EXPORTS: Array<{ id: string; label: string; hint: string }> = [
  { id: 'pdf', label: 'PDF', hint: 'Selectable text, ATS check included' },
  { id: 'docx', label: 'Word (.docx)', hint: 'Editable, Word-safe fonts' },
  { id: 'docx-visual', label: 'Word, match the design', hint: 'Embeds regular fonts, exact spacing' },
  { id: 'txt', label: 'Plain text', hint: 'For online forms' },
  { id: 'md', label: 'Markdown', hint: 'The source file' },
  { id: 'json', label: 'JSON Resume', hint: 'Standard interchange format' },
  { id: 'html', label: 'Web page', hint: 'One self-contained file' },
];

function SaveState() {
  const s = useStore((st) => st.saveStatus);
  const online = useStore((st) => st.online);
  const save = useStore((st) => st.saveNow);
  const map = {
    saved: { icon: <Check size={13} />, text: 'Saved', cls: 'text-ink3' },
    dirty: { icon: <span className="size-1.5 rounded-full bg-warn" />, text: 'Unsaved', cls: 'text-ink2' },
    saving: { icon: <Loader2 size={13} className="animate-spin" />, text: 'Saving', cls: 'text-ink2' },
    error: { icon: <CloudOff size={13} />, text: 'Not saved. Retry', cls: 'text-err' },
    conflict: { icon: <CloudOff size={13} />, text: 'Changed on disk', cls: 'text-warn' },
  }[s];
  return (
    <button onClick={() => void save()} disabled={s === 'saved' || s === 'saving'} className={cx('press flex items-center gap-1.5 rounded-ctl px-2 py-1 text-[12px]', map.cls)} aria-live="polite" title={online ? (isHostedMode() ? 'Autosaves to your account' : 'Autosaves to your Resumes folder') : isHostedMode() ? 'Disconnected from the server' : 'Disconnected from the local server'}>
      {map.icon}
      {online ? map.text : 'Offline'}
    </button>
  );
}

function NewVariant({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const fork = useStore((s) => s.forkVariant);
  const [title, setTitle] = useState('');
  const [job, setJob] = useState('');
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade fixed inset-0 z-40 bg-black/30 backdrop-blur-[1px]" />
        <Dialog.Content className="pop fixed top-[18%] left-1/2 z-50 w-[520px] max-w-[92vw] -translate-x-1/2 rounded-card border border-line2 bg-panel p-5 shadow-2xl">
          <Dialog.Title className="font-serif text-[18px] font-medium">New version for a job</Dialog.Title>
          <Dialog.Description className="mt-1 text-[12.5px] text-ink2">Copies this resume so you can tailor it without touching the original. Paste the job description to keep it alongside.</Dialog.Description>
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!title.trim()) return;
              void fork(title.trim(), job.trim() || undefined).then(() => (onOpenChange(false), setTitle(''), setJob('')));
            }}
          >
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name, e.g. Acme: Staff Engineer" aria-label="Name" className="h-9 w-full rounded-ctl border border-line2 bg-bg px-3 text-[13px] outline-none focus:border-accent" />
            <textarea value={job} onChange={(e) => setJob(e.target.value)} rows={7} placeholder="Job description (optional)" aria-label="Job description" className="w-full resize-y rounded-ctl border border-line2 bg-bg p-3 text-[13px] outline-none focus:border-accent" />
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={!title.trim()}>
                Create
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Library() {
  const resumes = useStore((s) => s.resumes);
  const slug = useStore((s) => s.slug);
  const open = useStore((s) => s.open);
  const create = useStore((s) => s.createResume);
  const del = useStore((s) => s.deleteResume);
  const rename = useStore((s) => s.renameResume);
  const [pop, setPop] = useState(false);
  const [variant, setVariant] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const current = resumes.find((r) => r.slug === slug);
  const masters = resumes.filter((r) => !r.parentSlug || !resumes.some((m) => m.slug === r.parentSlug));
  const kids = (m: string) => resumes.filter((r) => r.parentSlug === m);

  const row = (r: (typeof resumes)[number], nested: boolean) => (
    <div key={r.slug} className={cx('group flex items-center gap-1 rounded-ctl hover:bg-panel2', r.slug === slug && 'bg-accent-soft')}>
      <button onClick={() => { void open(r.slug); setPop(false); }} className={cx('press flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[13px]', nested && 'pl-6')}>
        {nested ? <GitBranch size={12} className="shrink-0 text-ink3" /> : <FileText size={13} className="shrink-0 text-ink3" />}
        <span className="truncate">{r.title}</span>
      </button>
      <Tip label={isHostedMode() ? 'Delete' : 'Delete (kept in .trash)'}>
        <Button size="icon" className="mr-1 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Delete ${r.title}`} onClick={() => { if (confirm(isHostedMode() ? `Delete “${r.title}”? This cannot be undone.` : `Delete “${r.title}”? It moves to the .trash folder.`)) void del(r.slug); }}>
          <Trash2 size={12} />
        </Button>
      </Tip>
    </div>
  );

  return (
    <>
      <Popover.Root open={pop} onOpenChange={setPop}>
        <Popover.Trigger asChild>
          <button className="press flex max-w-[260px] items-center gap-1.5 rounded-ctl px-2 py-1 text-[13px] font-medium hover:bg-panel2" aria-label="Switch resume">
            <span className="truncate font-serif text-[15px]">{current?.title ?? 'Resume'}</span>
            <ChevronDown size={14} className="shrink-0 text-ink3" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={6} className="pop z-50 w-[300px] rounded-card border border-line2 bg-panel p-1.5 shadow-xl">
            <div className="scroll-thin max-h-[320px] overflow-y-auto">
              {masters.map((m) => (
                <div key={m.slug}>
                  {row(m, false)}
                  {kids(m.slug).map((k) => row(k, true))}
                </div>
              ))}
            </div>
            <div className="mt-1 border-t border-line pt-1">
              <button className="press flex w-full items-center gap-2 rounded-ctl px-2 py-1.5 text-[13px] hover:bg-panel2" onClick={() => { setPop(false); void create({ title: 'New resume' }); }}>
                <FilePlus2 size={14} className="text-ink3" /> New resume
              </button>
              <button className="press flex w-full items-center gap-2 rounded-ctl px-2 py-1.5 text-[13px] hover:bg-panel2" onClick={() => { setPop(false); useUi.getState().set({ importOpen: true }); }}>
                <FileUp size={14} className="text-ink3" /> Import PDF, Word or text…
              </button>
              <button className="press flex w-full items-center gap-2 rounded-ctl px-2 py-1.5 text-[13px] hover:bg-panel2" onClick={() => { setPop(false); setVariant(true); }}>
                <Copy size={14} className="text-ink3" /> New version for a job…
              </button>
              <button className="press flex w-full items-center gap-2 rounded-ctl px-2 py-1.5 text-[13px] hover:bg-panel2" onClick={() => { setPop(false); setRenaming(true); }}>
                <FileText size={14} className="text-ink3" /> Rename this resume
              </button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <NewVariant open={variant} onOpenChange={setVariant} />
      <Dialog.Root open={renaming} onOpenChange={setRenaming}>
        <Dialog.Portal>
          <Dialog.Overlay className="fade fixed inset-0 z-40 bg-black/30" />
          <Dialog.Content className="pop fixed top-[22%] left-1/2 z-50 w-[380px] -translate-x-1/2 rounded-card border border-line2 bg-panel p-5 shadow-2xl">
            <Dialog.Title className="font-serif text-[18px] font-medium">Rename</Dialog.Title>
            <Dialog.Description className="sr-only">Change the name shown in the resume list.</Dialog.Description>
            <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); const v = new FormData(e.currentTarget).get('t') as string; if (v.trim()) void rename(v.trim()).then(() => setRenaming(false)); }}>
              <input name="t" autoFocus defaultValue={current?.title} aria-label="Name" className="h-9 min-w-0 flex-1 rounded-ctl border border-line2 bg-bg px-3 text-[13px] outline-none focus:border-accent" />
              <Button type="submit" variant="primary">Save</Button>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

function ExportMenu() {
  const busy = useStore((s) => s.busy);
  const exportAs = useStore((s) => s.exportAs);
  const exporting = busy?.startsWith('export:');
  return (
    <div className="flex">
      <Button variant="primary" className="rounded-r-none pr-2.5" disabled={!!busy} onClick={() => void exportAs('pdf')}>
        {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
        Export PDF
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button variant="primary" className="rounded-l-none border-l border-accent-ink/20 px-1.5" aria-label="More export formats" disabled={!!busy}>
            <ChevronDown size={14} />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={6} className="pop z-50 w-[270px] rounded-card border border-line2 bg-panel p-1.5 shadow-xl">
            {EXPORTS.map((e) => (
              <DropdownMenu.Item key={e.id} onSelect={() => void exportAs(e.id)} className="cursor-pointer rounded-ctl px-2.5 py-1.5 outline-none data-[highlighted]:bg-panel2">
                <div className="text-[13px] font-medium">{e.label}</div>
                <div className="text-[11.5px] text-ink3">{e.hint}</div>
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}

export function TopBar() {
  const history = useStore((s) => s.history);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const theme = useUi((s) => s.theme);
  const toggleTheme = useUi((s) => s.toggleTheme);
  const inspectorOpen = useUi((s) => s.inspectorOpen);
  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-panel px-3">
      <div className="flex items-center gap-1">
        <div className="mr-1 flex size-7 items-center justify-center rounded-md bg-accent font-serif text-[15px] font-semibold text-accent-ink" aria-hidden>
          R
        </div>
        <Library />
        <SaveState />
        <div className="ml-1 flex">
          <Tip label="Undo" kbd="⌘Z">
            <Button size="icon" aria-label="Undo" disabled={history.undo === 0} onClick={undo}>
              <Undo2 size={15} />
            </Button>
          </Tip>
          <Tip label="Redo" kbd="⇧⌘Z">
            <Button size="icon" aria-label="Redo" disabled={history.redo === 0} onClick={redo}>
              <Redo2 size={15} />
            </Button>
          </Tip>
        </div>
      </div>
      <div className="flex items-center gap-1">
        <Tip label="Commands" kbd="⌘K">
          <Button variant="outline" size="sm" className="gap-2 text-ink2" onClick={() => useUi.getState().set({ paletteOpen: true })} aria-label="Open command palette">
            <Command size={13} />
            <span>Search</span>
            <Kbd>⌘K</Kbd>
          </Button>
        </Tip>
        <Tip label={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
          <Button size="icon" aria-label="Toggle theme" onClick={toggleTheme}>
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </Button>
        </Tip>
        <Tip label={inspectorOpen ? 'Hide panel' : 'Show panel'} kbd="⌘\">
          <Button size="icon" variant={inspectorOpen ? 'soft' : 'ghost'} aria-label="Toggle side panel" aria-pressed={inspectorOpen} onClick={() => useUi.getState().set({ inspectorOpen: !inspectorOpen })}>
            <PanelRight size={15} />
          </Button>
        </Tip>
        <div className="mx-1 h-5 w-px bg-line" />
        <ExportMenu />
        <AccountMenu />
      </div>
    </header>
  );
}
