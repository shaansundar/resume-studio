import { ArrowDown, ArrowUp, Bold, Eye, EyeOff, Italic, Link2, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { inlineToText } from '@core/format/text';
import type { Block, BulletItem, Entry, ResumeDoc, Section, SkillGroup } from '@core/model';
import {
  addBulletAfter, addBulletToEntry, addEntry, addParagraphToSection, addSection, inlineToEscapedMarkdown,
  removeBullet, removeRange, removeSection, renameHiddenSection, setBulletText, setEntryHeading, setEntryMeta, setHeaderLinks, setHeaderValue, setParagraph, setSectionHeading,
  setSkillGroup, swapRanges,
} from '@core/patch';
import { notifyBus, useStore } from '../store';
import { Button, Tip, cx } from '../ui';
import { TYPING, apply, applyWithUndo, moveSection, setHiddenAt, useFocus } from './actions';
import { joinTags, splitTags } from '@core/rich';
import { PlainField, RichText, richCommand, richLink, richSelection, type RichSelection } from './fields';
import { TagInput, type TagEdit } from './Tags';

/* ---------------------------------------------------------------------------------------------
 * small pieces
 * ------------------------------------------------------------------------------------------- */

function Mini({ label, onClick, disabled, children }: { label: string; onClick(): void; disabled?: boolean; children: ReactNode }) {
  return (
    <Tip label={label}>
      <button type="button" aria-label={label} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick} className="press grid size-6 place-items-center rounded-ctl text-ink3 hover:bg-panel2 hover:text-ink disabled:opacity-30">
        {children}
      </button>
    </Tip>
  );
}

const SRC = (r?: { start: number; end: number }) => (r ? `${r.start}-${r.end}` : undefined);
const addBtn = 'press inline-flex h-7 items-center gap-1 rounded-ctl px-2 text-[12px] font-medium text-ink2 hover:bg-panel2 hover:text-ink';

function Toolbar() {
  const [link, setLink] = useState<{ saved: RichSelection | null } | null>(null);
  const [url, setUrl] = useState('');
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-3" role="toolbar" aria-label="Text formatting">
      <Tip label="Bold" kbd="⌘B">
        <Button size="icon" className="size-7" aria-label="Bold" onMouseDown={(e) => e.preventDefault()} onClick={() => richCommand('bold')}>
          <Bold size={14} />
        </Button>
      </Tip>
      <Tip label="Italic" kbd="⌘I">
        <Button size="icon" className="size-7" aria-label="Italic" onMouseDown={(e) => e.preventDefault()} onClick={() => richCommand('italic')}>
          <Italic size={14} />
        </Button>
      </Tip>
      <Tip label="Link">
        <Button size="icon" className="size-7" aria-label="Add link" onMouseDown={(e) => e.preventDefault()} onClick={() => {
            const saved = richSelection();
            if (!saved || saved.start === saved.end) return notifyBus.emit({ kind: 'info', message: 'Select the words to link first.' });
            setUrl('');
            setLink({ saved });
          }}>
          <Link2 size={14} />
        </Button>
      </Tip>
      {link ? (
        <form
          className="ml-1 flex min-w-0 flex-1 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) richLink(/^[\w+.-]+:/.test(url.trim()) ? url.trim() : `https://${url.trim()}`, link.saved);
            setLink(null);
          }}
        >
          <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setLink(null)} aria-label="Link address" placeholder="Paste a link, then Enter" className="h-7 min-w-0 flex-1 rounded-ctl border border-line2 bg-bg px-2 text-[12.5px] outline-none focus:border-accent" />
          <Button type="button" size="icon" className="size-7" aria-label="Cancel link" onClick={() => setLink(null)}>
            <X size={13} />
          </Button>
        </form>
      ) : (
        <span className="ml-1 truncate text-[11.5px] text-ink3">Enter adds a bullet. Backspace on an empty one removes it.</span>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
 * header
 * ------------------------------------------------------------------------------------------- */

type LinkRow = { label?: string; url: string };

function LinksEditor() {
  const doc = useStore((s) => s.doc)!;
  const links = ((doc.frontmatter.links as LinkRow[] | undefined) ?? []).map((l) => ({ label: l.label ?? '', url: l.url ?? '' }));
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ label: '', url: '' });
  const save = (next: LinkRow[]) => apply((md) => setHeaderLinks(md, next), TYPING);
  const commitNew = () => {
    if (draft.url.trim()) save([...links, draft]);
    setDraft({ label: '', url: '' });
    setAdding(false);
  };
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-medium text-ink3">Links</div>
      {links.map((l, i) => (
        <div key={i} className="flex gap-1.5">
          <PlainField className="shrink-0" style={{ width: '34%' }} label={`Link ${i + 1} label`} placeholder="Label" value={l.label} onCommit={(v) => save(links.map((x, j) => (j === i ? { ...x, label: v } : x)))} />
          <PlainField label={`Link ${i + 1} address`} placeholder="Address" value={l.url} onCommit={(v) => v.trim() && save(links.map((x, j) => (j === i ? { ...x, url: v } : x)))} onClear={() => save(links.filter((_, j) => j !== i))} />
          <Mini label="Remove link" onClick={() => save(links.filter((_, j) => j !== i))}>
            <X size={13} />
          </Mini>
        </div>
      ))}
      {adding ? (
        <form className="flex gap-1.5" onSubmit={(e) => (e.preventDefault(), commitNew())}>
          <input autoFocus aria-label="New link label" placeholder="Label" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} className="h-8 w-[34%] rounded-ctl border border-line2 bg-bg px-2 text-[13px] outline-none focus:border-accent" />
          <input aria-label="New link address" placeholder="Address, then Enter" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} onBlur={commitNew} className="h-8 min-w-0 flex-1 rounded-ctl border border-line2 bg-bg px-2 text-[13px] outline-none focus:border-accent" />
        </form>
      ) : (
        <button className={addBtn} onClick={() => setAdding(true)}>
          <Plus size={13} /> Add link
        </button>
      )}
    </div>
  );
}

function HeaderCard() {
  const doc = useStore((s) => s.doc)!;
  const fm = doc.frontmatter as Record<string, unknown>;
  const str = (k: string) => (typeof fm[k] === 'string' || typeof fm[k] === 'number' ? String(fm[k]) : '');
  const field = (key: string, label: string, opts: { required?: boolean; className?: string } = {}) => (
    <PlainField
      key={key}
      label={label}
      value={key === 'name' ? doc.header.name : str(key)}
      className={opts.className}
      onCommit={(v) => v.trim() && apply((md) => setHeaderValue(md, key, v), TYPING)}
      onClear={opts.required ? undefined : () => apply((md) => setHeaderValue(md, key, undefined), 'delete.form')}
    />
  );
  return (
    <section data-src={SRC(doc.header.src)} className="space-y-2.5 rounded-card border border-line bg-bg/40 p-3.5" aria-label="Header">
      <div className="grid grid-cols-2 gap-2">
        {field('name', 'Name', { required: true })}
        {field('headline', 'Headline')}
        {field('location', 'Location')}
        {field('email', 'Email')}
        {field('phone', 'Phone')}
      </div>
      <LinksEditor />
    </section>
  );
}

/* ---------------------------------------------------------------------------------------------
 * lookups from indices, always against the current document
 * ------------------------------------------------------------------------------------------- */

const sectionAt = (doc: ResumeDoc, s: number) => doc.sections[s];
const entryAt = (doc: ResumeDoc, s: number, i: number): Entry | undefined => {
  const it = doc.sections[s]?.items[i];
  return it?.type === 'entry' ? it : undefined;
};
const blockAt = (doc: ResumeDoc, s: number, i: number, bi: number): Block | undefined => {
  const it = doc.sections[s]?.items[i];
  if (!it) return undefined;
  return it.type === 'entry' ? it.blocks[bi] : bi === -1 ? (it as Block) : undefined;
};

/* ---------------------------------------------------------------------------------------------
 * blocks
 * ------------------------------------------------------------------------------------------- */

interface Where {
  s: number;
  i: number;
  /** Block index inside an entry; -1 when the block sits directly in the section. */
  bi: number;
}
const basePath = (w: Where) => `s${w.s}.i${w.i}.b${w.bi}`;

function ParagraphBlock({ w, block }: { w: Where; block: Extract<Block, { type: 'paragraph' }> }) {
  return (
    <div data-src={SRC(block.src)}>
      <RichText
        label="Paragraph"
        placeholder="Write a short paragraph"
        path={`${basePath(w)}.p`}
        value={block.inline}
        onChange={(inline) =>
          apply((md, doc) => {
            const b = blockAt(doc, w.s, w.i, w.bi);
            return b?.type === 'paragraph' ? setParagraph(md, b, inlineToEscapedMarkdown(inline)) : [];
          }, TYPING)
        }
      />
    </div>
  );
}

function BulletRows({ w, block }: { w: Where; block: Extract<Block, { type: 'bullets' }> }) {
  const base = basePath(w);
  const nestedAfter = (k: number) => {
    let n = 0;
    while (block.items[k + 1 + n]?.level! > block.items[k]!.level) n++;
    return n;
  };
  const siblings = block.items.map((it, k) => (it.level === 0 ? k : -1)).filter((k) => k >= 0);
  return (
    <ul className="space-y-0.5" aria-label="Bullets">
      {block.items.map((item, k) => {
        const pos = siblings.indexOf(k);
        const current = (doc: ResumeDoc) => {
          const b = blockAt(doc, w.s, w.i, w.bi);
          return b?.type === 'bullets' ? b : undefined;
        };
        return (
          <li key={k} data-src={SRC(item.src)} className={cx('group/row flex items-start gap-1.5', item.level > 0 && 'ml-5')}>
            <span aria-hidden className="mt-[9px] size-1 shrink-0 rounded-full bg-ink3" />
            <div className="min-w-0 flex-1">
              <RichText
                label={`Bullet ${k + 1}`}
                placeholder="Describe what you did and the result"
                path={`${base}.k${k}`}
                value={item.inline}
                onChange={(inline) =>
                  apply((md, doc) => {
                    const it = current(doc)?.items[k];
                    return it ? setBulletText(md, it, inlineToEscapedMarkdown(inline)) : [];
                  }, TYPING)
                }
                onEnter={() => {
                  if (apply((md, doc) => (current(doc)?.items[k] ? addBulletAfter(md, current(doc)!.items[k]!) : []), 'input.form.add')) useFocus.getState().request(`${base}.k${k + 1 + nestedAfter(k)}`, 'start');
                }}
                onBackspaceEmpty={() => {
                  if (apply((md, doc) => (current(doc)?.items[k] ? removeBullet(md, current(doc)!.items[k]!) : []), 'delete.form')) {
                    if (k > 0) useFocus.getState().request(`${base}.k${k - 1}`, 'end');
                  }
                }}
              />
            </div>
            {item.level === 0 && (
              <span className="flex shrink-0 gap-0.5 pt-px opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100">
                <Mini
                  label="Move up"
                  disabled={pos <= 0}
                  onClick={() =>
                    apply((md, doc) => {
                      const b = current(doc);
                      const a = b?.items[siblings[pos - 1]!];
                      const c = b?.items[k];
                      return a && c ? swapRanges(md, a.src, c.src) : [];
                    }, 'move.form')
                  }
                >
                  <ArrowUp size={13} />
                </Mini>
                <Mini
                  label="Move down"
                  disabled={pos === siblings.length - 1}
                  onClick={() =>
                    apply((md, doc) => {
                      const b = current(doc);
                      const a = b?.items[k];
                      const c = b?.items[siblings[pos + 1]!];
                      return a && c ? swapRanges(md, a.src, c.src) : [];
                    }, 'move.form')
                  }
                >
                  <ArrowDown size={13} />
                </Mini>
                <Mini label="Remove bullet" onClick={() => applyWithUndo((md, doc) => (current(doc)?.items[k] ? removeBullet(md, current(doc)!.items[k]!) : []), 'Bullet removed.')}>
                  <Trash2 size={13} />
                </Mini>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function SkillRows({ w, block }: { w: Where; block: Extract<Block, { type: 'skills' }> }) {
  const base = basePath(w);
  const current = (doc: ResumeDoc) => {
    const b = blockAt(doc, w.s, w.i, w.bi);
    return b?.type === 'skills' ? b : undefined;
  };
  /** Change one group's tags, working from the document as it is right now (never from props captured earlier). */
  const editTags = (k: number, edit: TagEdit, event: string) =>
    apply((md, doc) => {
      const grp = current(doc)?.groups[k];
      if (!grp) return [];
      return setSkillGroup(md, grp, { label: grp.label ?? '', items: inlineToEscapedMarkdown(joinTags(edit(splitTags(grp.items))), false) });
    }, event);
  /** Swap two neighbouring groups, working from the document as it is right now. One undo step. */
  const swapGroups = (a: number, b: number) =>
    apply((md, doc) => {
      const groups = current(doc)?.groups;
      return groups?.[a] && groups[b] ? swapRanges(md, groups[a]!.src, groups[b]!.src) : [];
    }, 'move.form');
  return (
    <div className="space-y-1.5" aria-label="Skill groups">
      {block.groups.map((g: SkillGroup, k) => (
        <div key={k} data-src={SRC(g.src)} className="group/row flex items-start gap-1.5">
          <PlainField
            style={{ width: 132 }}
            className="shrink-0 text-[12.5px] font-medium"
            label={`Skill group ${k + 1} name`}
            placeholder="Group"
            path={`${base}.l${k}`}
            value={g.label ?? ''}
            onCommit={(v) =>
              apply((md, doc) => {
                const grp = current(doc)?.groups[k];
                return grp ? setSkillGroup(md, grp, { label: v, items: inlineToEscapedMarkdown(grp.items, false) }) : [];
              }, TYPING)
            }
          />
          <TagInput tags={splitTags(g.items)} onEdit={(edit, event) => editTags(k, edit, event)} label={`Skill group ${k + 1} skills`} path={`${base}.t${k}`} />
          <span className="flex shrink-0 gap-0.5 pt-1 opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100">
            <Mini label="Move group up" disabled={k === 0} onClick={() => swapGroups(k - 1, k)}>
              <ArrowUp size={13} />
            </Mini>
            <Mini label="Move group down" disabled={k === block.groups.length - 1} onClick={() => swapGroups(k, k + 1)}>
              <ArrowDown size={13} />
            </Mini>
            <Mini label="Remove group" onClick={() => applyWithUndo((md, doc) => (current(doc)?.groups[k] ? removeBullet(md, current(doc)!.groups[k]!) : []), 'Skill group removed.')}>
              <Trash2 size={13} />
            </Mini>
          </span>
        </div>
      ))}
      <button
        className={addBtn}
        onClick={() => {
          const n = block.groups.length;
          const added = apply((md, doc) => {
            const last = current(doc)?.groups.at(-1);
            return last ? addBulletAfter(md, last, '**New group:** ') : [];
          }, 'input.form.add');
          if (added) useFocus.getState().request(`${base}.l${n}`);
        }}
      >
        <Plus size={13} /> Add group
      </button>
    </div>
  );
}

function BlockView({ w, block }: { w: Where; block: Block }) {
  if (block.type === 'paragraph') return <ParagraphBlock w={w} block={block} />;
  if (block.type === 'bullets') return <BulletRows w={w} block={block} />;
  return <SkillRows w={w} block={block} />;
}

/* ---------------------------------------------------------------------------------------------
 * entries and sections
 * ------------------------------------------------------------------------------------------- */

function EntryCard({ s, i, entry }: { s: number; i: number; entry: Entry }) {
  const section = useStore((st) => st.doc?.sections[s]);
  const entries = (section?.items ?? []).map((it, idx) => (it.type === 'entry' ? idx : -1)).filter((x) => x >= 0);
  const pos = entries.indexOf(i);
  const cur = (doc: ResumeDoc) => entryAt(doc, s, i);
  const swapWith = (otherIdx: number) =>
    apply((md, doc) => {
      const a = cur(doc);
      const b = entryAt(doc, s, otherIdx);
      return a && b ? swapRanges(md, a.fullSrc, b.fullSrc) : [];
    }, 'move.form');
  const hasBullets = entry.blocks.some((b) => b.type === 'bullets');
  return (
    <article data-src={SRC(entry.fullSrc)} className="group/entry space-y-2 rounded-card border border-line bg-bg/40 p-3" aria-label={`Entry: ${inlineToText(entry.title) || 'untitled'}`}>
      <div className="flex items-start gap-1.5">
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
          <PlainField label="Organization" value={inlineToText(entry.title)} onCommit={(v) => apply((md, doc) => (cur(doc) ? setEntryHeading(md, cur(doc)!, { title: v }) : []), TYPING)} className="font-medium" />
          <PlainField label="Role" value={inlineToText(entry.subtitle)} onCommit={(v) => apply((md, doc) => (cur(doc) ? setEntryHeading(md, cur(doc)!, { subtitle: v }) : []), TYPING)} />
          <PlainField label="Dates" placeholder="Dates" value={entry.dates ?? ''} onCommit={(v) => apply((md, doc) => (cur(doc) ? setEntryMeta(md, cur(doc)!, { dates: v }) : []), TYPING)} />
          <PlainField label="Location" value={entry.location ?? ''} onCommit={(v) => apply((md, doc) => (cur(doc) ? setEntryMeta(md, cur(doc)!, { location: v }) : []), TYPING)} />
        </div>
        <span className="flex shrink-0 flex-col gap-0.5 opacity-0 transition-opacity group-focus-within/entry:opacity-100 group-hover/entry:opacity-100">
          <Mini label="Move entry up" disabled={pos <= 0} onClick={() => swapWith(entries[pos - 1]!)}>
            <ArrowUp size={13} />
          </Mini>
          <Mini label="Move entry down" disabled={pos === entries.length - 1} onClick={() => swapWith(entries[pos + 1]!)}>
            <ArrowDown size={13} />
          </Mini>
          <Mini label="Remove entry" onClick={() => applyWithUndo((md, doc) => (cur(doc) ? removeRange(md, cur(doc)!.fullSrc) : []), 'Entry removed.')}>
            <Trash2 size={13} />
          </Mini>
        </span>
      </div>
      {entry.blocks.map((b, bi) => (
        <BlockView key={bi} w={{ s, i, bi }} block={b} />
      ))}
      {!hasBullets && (
        <button
          className={addBtn}
          onClick={() => {
            if (apply((md, doc) => (cur(doc) ? addBulletToEntry(md, cur(doc)!) : []), 'input.form.add')) {
              const e = entryAt(useStore.getState().doc!, s, i);
              const bi = e?.blocks.findIndex((b) => b.type === 'bullets') ?? -1;
              if (bi >= 0) useFocus.getState().request(`${basePath({ s, i, bi })}.k0`, 'start');
            }
          }}
        >
          <Plus size={13} /> Add bullet
        </button>
      )}
    </article>
  );
}

function SectionCard({ s, section }: { s: number; section: Section }) {
  const count = useStore((st) => st.doc?.sections.length ?? 0);
  const cur = (doc: ResumeDoc) => sectionAt(doc, s);
  const swapWith = (o: number) => moveSection(s, o);
  const hasPara = section.items.some((it) => it.type === 'paragraph');
  const hasList = section.items.some((it) => it.type === 'bullets' || it.type === 'skills');
  return (
    <section data-src={SRC(section.fullSrc)} className="group/section space-y-2" aria-label={`Section: ${section.heading}`}>
      <div className="flex items-center gap-1.5">
        <PlainField serif label="Section heading" value={section.heading} onCommit={(v) =>
            v.trim() &&
            apply((md, doc) => {
              const c = cur(doc);
              // a hidden section keeps its place in the hidden list when it is renamed, so it does not quietly come back
              return c ? [...setSectionHeading(md, c, v), ...renameHiddenSection(md, doc, c.heading, v)] : [];
            }, TYPING)
          }
        />
        {section.hidden && <span className="shrink-0 rounded-ctl bg-panel2 px-1.5 py-0.5 text-[11px] text-ink3">Hidden</span>}
        <span className={cx('flex shrink-0', !section.hidden && 'opacity-0 transition-opacity group-focus-within/section:opacity-100 group-hover/section:opacity-100')}>
          <Mini label={section.hidden ? 'Show section on the resume' : 'Hide section from the resume'} onClick={() => setHiddenAt(s, !section.hidden)}>
            {section.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
          </Mini>
        </span>
        <span className="flex shrink-0 opacity-0 transition-opacity group-focus-within/section:opacity-100 group-hover/section:opacity-100">
          <Mini label="Move section up" disabled={s === 0} onClick={() => swapWith(s - 1)}>
            <ArrowUp size={13} />
          </Mini>
          <Mini label="Move section down" disabled={s === count - 1} onClick={() => swapWith(s + 1)}>
            <ArrowDown size={13} />
          </Mini>
          <Mini label="Remove section" onClick={() => applyWithUndo((md, doc) => (cur(doc) ? removeSection(md, doc, cur(doc)!) : []), 'Section removed.')}>
            <Trash2 size={13} />
          </Mini>
        </span>
      </div>
      <div className="space-y-2 pl-0.5">
        {section.items.map((it, i) => (it.type === 'entry' ? <EntryCard key={i} s={s} i={i} entry={it} /> : <BlockView key={i} w={{ s, i, bi: -1 }} block={it} />))}
      </div>
      <div className="flex flex-wrap gap-1">
        <button className={addBtn} onClick={() => apply((md, doc) => (cur(doc) ? addEntry(md, cur(doc)!) : []), 'input.form.add')}>
          <Plus size={13} /> Add entry
        </button>
        {!hasPara && (
          <button className={addBtn} onClick={() => apply((md, doc) => (cur(doc) ? addParagraphToSection(md, cur(doc)!, 'Write here.') : []), 'input.form.add')}>
            <Plus size={13} /> Add paragraph
          </button>
        )}
        {!hasList && (
          <button className={addBtn} onClick={() => apply((md, doc) => (cur(doc) ? addParagraphToSection(md, cur(doc)!, '- ') : []), 'input.form.add')}>
            <Plus size={13} /> Add bullets
          </button>
        )}
      </div>
    </section>
  );
}

const SUGGESTED = ['Summary', 'Experience', 'Education', 'Skills', 'Projects', 'Certifications', 'Publications', 'Awards'];

function AddSection() {
  const doc = useStore((s) => s.doc)!;
  const [open, setOpen] = useState(false);
  const have = new Set(doc.sections.map((s) => s.heading.toLowerCase()));
  const add = (name: string) => {
    apply((md, d) => addSection(md, d.sections.at(-1) ?? null, name), 'input.form.add');
    setOpen(false);
  };
  return (
    <div className="pt-1">
      {open ? (
        <div className="flex flex-wrap items-center gap-1 rounded-card border border-line p-2">
          {SUGGESTED.filter((n) => !have.has(n.toLowerCase())).map((n) => (
            <Button key={n} size="sm" variant="outline" onClick={() => add(n)}>
              {n}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => add('New section')}>
            Other
          </Button>
          <Button size="sm" variant="ghost" aria-label="Close" onClick={() => setOpen(false)}>
            <X size={13} />
          </Button>
        </div>
      ) : (
        <button className={addBtn} onClick={() => setOpen(true)}>
          <Plus size={13} /> Add section
        </button>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------
 * the view
 * ------------------------------------------------------------------------------------------- */

export function Visual() {
  const doc = useStore((s) => s.doc);
  const root = useRef<HTMLDivElement>(null);

  // click-to-source from the preview lands here: bring the matching block into view
  useEffect(() => {
    const onReveal = (e: Event) => {
      const pos = (e as CustomEvent<{ pos: number }>).detail.pos;
      let best: HTMLElement | null = null;
      let size = Infinity;
      root.current?.querySelectorAll<HTMLElement>('[data-src]').forEach((el) => {
        const [a, b] = el.dataset.src!.split('-').map(Number);
        if (pos >= a! && pos <= b! && b! - a! < size) (best = el, (size = b! - a!));
      });
      const el = best as HTMLElement | null;
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.remove('rs-flash');
      void el.offsetWidth;
      el.classList.add('rs-flash');
    };
    window.addEventListener('rs:reveal', onReveal);
    return () => window.removeEventListener('rs:reveal', onReveal);
  }, []);

  if (!doc) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar />
      <div ref={root} className="scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
        <HeaderCard />
        {doc.sections.map((s, i) => (
          <SectionCard key={i} s={i} section={s} />
        ))}
        <AddSection />
        <p className="pb-6 text-[11.5px] text-ink3">Everything here is the same document as the Markdown tab. Switch any time.</p>
      </div>
    </div>
  );
}

