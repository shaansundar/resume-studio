import { Command } from 'cmdk';
import { startBlankInterview, startLinkedInImport } from './ai/flows';
import { isHostedMode } from './auth/store';
import { useStore } from './store';
import { useUi, type InspectorTab } from './ui-state';

const EXPORTS = [['pdf', 'Export PDF'], ['docx', 'Export Word'], ['docx-visual', 'Export Word, match the design'], ['txt', 'Export plain text'], ['md', 'Export Markdown'], ['json', 'Export JSON Resume'], ['html', 'Export web page']] as const;

export function Palette() {
  const open = useUi((s) => s.paletteOpen);
  const setUi = useUi((s) => s.set);
  const resumes = useStore((s) => s.resumes);
  const designs = useStore((s) => s.designs);
  const doc = useStore((s) => s.doc);
  const st = useStore.getState;
  const run = (fn: () => void) => () => {
    setUi({ paletteOpen: false });
    setTimeout(fn, 0);
  };
  const interview = startBlankInterview;
  const tab = (t: InspectorTab) => () => setUi({ inspectorOpen: true, inspectorTab: t });

  return (
    <Command.Dialog open={open} onOpenChange={(o) => setUi({ paletteOpen: o })} label="Command palette" overlayClassName="fade fixed inset-0 z-40 bg-black/30 backdrop-blur-[1px]" contentClassName="pop fixed top-[16%] left-1/2 z-50 w-[560px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-card border border-line2 bg-panel shadow-2xl">
      <Command.Input placeholder="Search commands, resumes, designs, sections…" className="h-12 w-full border-b border-line bg-transparent px-4 text-[14px] outline-none placeholder:text-ink3" />
      <Command.List className="scroll-thin max-h-[380px] overflow-y-auto p-1.5 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-ink3">
        <Command.Empty className="px-3 py-8 text-center text-[13px] text-ink3">Nothing matches.</Command.Empty>
        <Group heading="Actions">
          <Item onSelect={run(() => void st().exportAs('pdf'))}>Export PDF</Item>
          <Item onSelect={run(() => void st().saveNow())}>Save now</Item>
          <Item onSelect={run(() => st().undo())}>Undo</Item>
          <Item onSelect={run(() => st().redo())}>Redo</Item>
          <Item onSelect={run(() => void st().createResume({ title: 'New resume' }))}>New resume</Item>
          <Item onSelect={run(() => setUi({ importOpen: true }))} keywords={['upload', 'pdf', 'word', 'docx', 'paste']}>Import a resume (PDF, Word or text)</Item>
          <Item onSelect={run(() => void interview())} keywords={['blank', 'start', 'ai']}>New resume from an AI interview</Item>
          {!isHostedMode() && <Item onSelect={run(startLinkedInImport)} keywords={['linkedin', 'profile', 'scrape', 'import', 'browser']}>Fill this resume from my LinkedIn profile</Item>}
          <Item onSelect={run(() => useUi.getState().toggleTheme())}>Toggle light / dark</Item>
          <Item onSelect={run(() => setUi({ outlineOpen: !useUi.getState().outlineOpen }))}>Toggle outline</Item>
          <Item onSelect={run(() => setUi({ guides: !useUi.getState().guides }))}>Toggle margin guides</Item>
        </Group>
        <Group heading="Panels">
          <Item onSelect={run(tab('copilot'))}>AI Copilot</Item>
          <Item onSelect={run(tab('job'))}>Job description, match and cover letter</Item>
          <Item onSelect={run(tab('design'))}>Design</Item>
          <Item onSelect={run(tab('ats'))}>ATS check</Item>
          <Item onSelect={run(tab('history'))}>Version history</Item>
        </Group>
        <Group heading="Export">
          {EXPORTS.map(([id, label]) => (
            <Item key={id} onSelect={run(() => void st().exportAs(id))}>
              {label}
            </Item>
          ))}
        </Group>
        <Group heading="Resumes">
          {resumes.map((r) => (
            <Item key={r.slug} onSelect={run(() => void st().open(r.slug))} keywords={[r.name]}>
              Open: {r.title}
            </Item>
          ))}
        </Group>
        <Group heading="Designs">
          {designs.map((d) => (
            <Item key={d.id} onSelect={run(() => st().selectDesign(d.id))}>
              Design: {d.design.name}
            </Item>
          ))}
        </Group>
        <Group heading="Jump to section">
          {doc?.sections.map((s) => (
            <Item key={s.id} onSelect={run(() => s.src && st().jumpToSource(s.src.start))}>
              {s.heading ?? 'Intro'}
            </Item>
          ))}
        </Group>
      </Command.List>
    </Command.Dialog>
  );
}

const Group = (p: React.ComponentProps<typeof Command.Group>) => <Command.Group {...p} />;
const Item = (p: React.ComponentProps<typeof Command.Item>) => <Command.Item {...p} className="flex cursor-pointer items-center rounded-ctl px-2.5 py-2 text-[13px] data-[selected=true]:bg-accent-soft data-[selected=true]:text-accent" />;
