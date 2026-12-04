import { describe, expect, it } from 'vitest';
import { parseResume } from '../src/core/format/parse';
import { inlineToText } from '../src/core/format/text';
import type { BulletItem, Entry, ResumeDoc, Section } from '../src/core/model';
import {
  addBulletAfter, addBulletToEntry, addEntry, addSection, applyChanges, escapeInlineText, fragmentInline, inlineToEscapedMarkdown,
  removeBullet, removeRange, sameInline, setBulletText, setEntryHeading, setEntryMeta, setHeaderLinks, setHeaderValue, setParagraph,
  setSectionHeading, setSkillGroup, swapRanges, type Change,
} from '../src/core/patch';
import { SAMPLE_CV_MD, SAMPLE_RESUME_MD } from '../src/core/samples';
import { joinTags, replaceTag, splitTags, tagsFromEdit } from '../src/core/rich';

const SRC_KEYS = new Set(['src', 'fullSrc', 'metaSrc', 'line', 'endLine']);
const strip = (d: ResumeDoc) => JSON.parse(JSON.stringify(d, (k, v) => (SRC_KEYS.has(k) ? undefined : v)));

/** Leaf paths where two plain JSON values differ. */
function diffPaths(a: unknown, b: unknown, path = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    return [...keys].flatMap((k) => diffPaths((a as any)[k], (b as any)[k], path ? `${path}.${k}` : k));
  }
  return [path];
}

const run = (md: string, changes: Change[]) => applyChanges(md, changes);
const firstEntry = (d: ResumeDoc) => d.sections.flatMap((s) => s.items).find((i): i is Entry => i.type === 'entry')!;
const firstBullets = (e: Entry) => e.blocks.find((b) => b.type === 'bullets')! as { items: BulletItem[] };
const sectionNamed = (d: ResumeDoc, name: string) => d.sections.find((s) => s.heading === name)! as Section;

const DOCS: Array<[string, string]> = [['resume', SAMPLE_RESUME_MD], ['cv', SAMPLE_CV_MD]];

describe.each(DOCS)('header edits (%s)', (_n, md) => {
  const doc = parseResume(md);

  it('setting a value to what it already is changes nothing', () => {
    expect(setHeaderValue(md, 'name', doc.header.name)).toEqual([]);
    expect(setHeaderValue(md, 'headline', doc.header.headline)).toEqual([]);
    expect(setHeaderValue(md, 'email', undefined)).toEqual(md.includes('email:') ? expect.anything() : []);
  });

  it('changing the name touches the name and nothing else, and keeps key order', () => {
    const changes = setHeaderValue(md, 'name', 'Jordan Quill');
    expect(changes).toHaveLength(1);
    expect(md.slice(changes[0]!.from, changes[0]!.to)).not.toContain('\n');
    const next = run(md, changes);
    const after = parseResume(next);
    expect(diffPaths(strip(doc), strip(after)).sort()).toEqual(['frontmatter.name', 'header.name']);
    expect(Object.keys(after.frontmatter)).toEqual(Object.keys(doc.frontmatter));
    // everything below the frontmatter is byte-identical
    expect(next.slice(next.indexOf('\n---\n', 3))).toBe(md.slice(md.indexOf('\n---\n', 3)));
  });

  it('quotes values that need it, and they read back exactly', () => {
    for (const v of ['Alex: the "Great"', '#1 Engineer', 'a - b', "it's", 'yes', '123', 'null']) {
      const after = parseResume(run(md, setHeaderValue(md, 'headline', v)));
      expect(after.header.headline).toBe(v);
    }
  });

  it('removes a key with an empty value, adds one back before links', () => {
    const noPhone = run(md, setHeaderValue(md, 'phone', ''));
    expect(parseResume(noPhone).frontmatter.phone).toBeUndefined();
    expect(noPhone).not.toMatch(/^phone:/m);
    const back = run(noPhone, setHeaderValue(noPhone, 'phone', '+1 555 000 1111'));
    expect(parseResume(back).frontmatter.phone).toBe('+1 555 000 1111');
    const keys = Object.keys(parseResume(back).frontmatter);
    if (keys.includes('links')) expect(keys.indexOf('phone')).toBeLessThan(keys.indexOf('links'));
  });

  it('edits links as a list and leaves other keys alone', () => {
    const links = [{ label: 'Site', url: 'example.com/me' }, { url: 'github.com/me' }];
    const after = parseResume(run(md, setHeaderLinks(md, links)));
    expect(after.frontmatter.links).toEqual(links);
    expect(after.header.name).toBe(doc.header.name);
    expect(after.header.headline).toBe(doc.header.headline);
    expect(parseResume(run(md, setHeaderLinks(md, []))).frontmatter.links).toBeUndefined();
  });

  it('links set to their current value change nothing', () => {
    const current = ((doc.frontmatter.links as Array<{ label?: string; url: string }>) ?? []).map((l) => ({ ...l }));
    expect(setHeaderLinks(md, current)).toEqual([]);
  });
});

describe('frontmatter edge cases', () => {
  it('creates frontmatter when there is none', () => {
    const md = '## Summary\n\nHello.\n';
    const next = run(md, setHeaderValue(md, 'name', 'Ada Lovelace'));
    expect(parseResume(next).header.name).toBe('Ada Lovelace');
    expect(next.endsWith('## Summary\n\nHello.\n')).toBe(true);
  });

  it('preserves comments and unknown keys', () => {
    const md = '---\n# who\nname: Ada\nteam: Analytical Engine\n---\n\n## Summary\n\nHi.\n';
    const next = run(md, setHeaderValue(md, 'name', 'Ada L.'));
    expect(next).toContain('# who');
    expect(next).toContain('team: Analytical Engine');
    expect(parseResume(next).header.name).toBe('Ada L.');
  });

  it('handles a header with only a name', () => {
    const md = '---\nname: Ada\n---\n\n## Summary\n\nHi.\n';
    const next = run(md, setHeaderValue(md, 'email', 'ada@example.com'));
    expect(next).toBe('---\nname: Ada\nemail: ada@example.com\n---\n\n## Summary\n\nHi.\n');
  });
});

describe.each(DOCS)('bullets and paragraphs (%s)', (_n, md) => {
  const doc = parseResume(md);
  const entry = firstEntry(doc);
  const bullets = firstBullets(entry).items;

  it('setting a bullet to its own text changes nothing', () => {
    for (const b of bullets) expect(setBulletText(md, b, inlineToEscapedMarkdown(b.inline))).toEqual([]);
  });

  it('changing one bullet changes only that bullet', () => {
    const target = bullets[1] ?? bullets[0]!;
    const idx = bullets.indexOf(target);
    const next = run(md, setBulletText(md, target, 'Rewrote the **billing** engine in Go'));
    const after = parseResume(next);
    const got = firstBullets(firstEntry(after)).items;
    expect(inlineToText(got[idx]!.inline)).toBe('Rewrote the billing engine in Go');
    const a = strip(doc);
    const b = strip(after);
    expect(diffPaths(a, b).every((p) => p.includes('inline') || p.includes('items'))).toBe(true);
    expect(got.length).toBe(bullets.length);
    got.forEach((g, i) => i !== idx && expect(inlineToText(g.inline)).toBe(inlineToText(bullets[i]!.inline)));
  });

  it('adds a bullet after another with the same marker, and removes it again byte-for-byte', () => {
    const first = bullets[0]!;
    const added = run(md, addBulletAfter(md, first, 'A brand new bullet'));
    const items = firstBullets(firstEntry(parseResume(added))).items;
    expect(items).toHaveLength(bullets.length + 1);
    expect(inlineToText(items[1]!.inline)).toBe('A brand new bullet');
    const removed = run(added, removeBullet(added, items[1]!));
    expect(removed).toBe(md);
  });

  it('removing the last bullet of a list leaves valid text', () => {
    const last = bullets.at(-1)!;
    const next = run(md, removeBullet(md, last));
    const e = firstEntry(parseResume(next));
    const left = e.blocks.find((b) => b.type === 'bullets') as { items: BulletItem[] } | undefined;
    expect(left?.items.length ?? 0).toBe(bullets.length - 1);
    expect(inlineToText(e.title)).toBe(inlineToText(entry.title));
    expect(parseResume(next).sections.length).toBe(doc.sections.length);
    expect(next).not.toMatch(/\n\n\n/);
  });

  it('moves a bullet by swapping, losing nothing', () => {
    if (bullets.length < 2) return;
    const next = run(md, swapRanges(md, bullets[0]!.src, bullets[1]!.src));
    const items = firstBullets(firstEntry(parseResume(next))).items;
    expect(inlineToText(items[0]!.inline)).toBe(inlineToText(bullets[1]!.inline));
    expect(inlineToText(items[1]!.inline)).toBe(inlineToText(bullets[0]!.inline));
    expect(next.length).toBe(md.length);
  });

  it('adds a bullet to an entry, including one that has none', () => {
    const next = run(md, addBulletToEntry(md, entry, 'Tail bullet'));
    const items = firstBullets(firstEntry(parseResume(next))).items;
    expect(inlineToText(items.at(-1)!.inline)).toBe('Tail bullet');

    const bare = '---\nname: A\n---\n\n## Experience\n\n### Org — Role\n*2020 | Here*\n\n## Skills\n\n- **Go:** yes\n';
    const bd = parseResume(bare);
    const out = run(bare, addBulletToEntry(bare, firstEntry(bd), 'First!'));
    expect(inlineToText(firstBullets(firstEntry(parseResume(out))).items[0]!.inline)).toBe('First!');
    expect(parseResume(out).sections).toHaveLength(2);
  });

  it('edits the summary paragraph without touching the rest', () => {
    const summary = doc.sections.find((s) => s.kind === 'summary');
    if (!summary) return;
    const p = summary.items[0]!;
    if (p.type !== 'paragraph') return;
    expect(setParagraph(md, p, inlineToEscapedMarkdown(p.inline))).toEqual([]);
    const next = run(md, setParagraph(md, p, 'A fresh summary with **bold** words.'));
    const after = parseResume(next);
    expect(inlineToText((after.sections.find((s) => s.kind === 'summary')!.items[0] as any).inline)).toBe('A fresh summary with bold words.');
    expect(after.sections.length).toBe(doc.sections.length);
  });
});

describe('escaping: what you type is what you get', () => {
  const md = '---\nname: A\n---\n\n## Experience\n\n### Org — Role\n*2020*\n\n- placeholder\n\n## Summary\n\nplaceholder paragraph\n';
  const TRICKY = ['*nix admin', 'C# and F#', '1. first thing', '1) second thing', '# not a heading', '- not a nested list', '> not a quote', '+ plus', '**', 'a ** b', '_emphasis_ look-alike', 'snake_case_name', '[not](a link)', '`code` ticks', 'back\\slash', '<b>html</b>', 'Q&A & more', 'ends with underscore_', '_starts with underscore', '50% * 2 = 100%'];

  it('escapes only what needs it', () => {
    expect(escapeInlineText('snake_case C# 100%')).toBe('snake_case C# 100%');
    expect(escapeInlineText('*nix')).toBe('\\*nix');
    expect(escapeInlineText('# hi', true)).toBe('\\# hi');
    expect(escapeInlineText('1. hi', true)).toBe('1\\. hi');
    expect(escapeInlineText('1. hi', false)).toBe('1. hi');
  });

  it.each(TRICKY)('a bullet reading %j survives', (text) => {
    const doc = parseResume(md);
    const item = firstBullets(firstEntry(doc)).items[0]!;
    const next = run(md, setBulletText(md, item, inlineToEscapedMarkdown([{ t: 'text', v: text }])));
    const after = parseResume(next);
    const got = firstBullets(firstEntry(after)).items;
    expect(got).toHaveLength(1);
    expect(inlineToText(got[0]!.inline)).toBe(text);
    expect(after.sections).toHaveLength(2); // never turned into a heading or a new block
  });

  it.each(TRICKY)('a paragraph reading %j survives', (text) => {
    const doc = parseResume(md);
    const p = doc.sections.find((s) => s.kind === 'summary')!.items[0]!;
    if (p.type !== 'paragraph') throw new Error('expected a paragraph');
    const next = run(md, setParagraph(md, p, inlineToEscapedMarkdown([{ t: 'text', v: text }])));
    const after = parseResume(next);
    const got = after.sections.find((s) => s.kind === 'summary')!.items;
    expect(got).toHaveLength(1);
    expect(got[0]!.type).toBe('paragraph');
    expect(inlineToText((got[0] as any).inline)).toBe(text);
  });

  it('keeps bold, italic and links as marks, and escapes text inside them', () => {
    const inline = [{ t: 'text' as const, v: 'Built ' }, { t: 'strong' as const, c: [{ t: 'text' as const, v: '*fast* & safe' }] }, { t: 'text' as const, v: ' with ' }, { t: 'link' as const, url: 'https://x.dev/a_(b)', c: [{ t: 'text' as const, v: 'Go' }] }, { t: 'text' as const, v: ' ' }, { t: 'em' as const, c: [{ t: 'text' as const, v: 'nice' }] }];
    const md2 = inlineToEscapedMarkdown(inline);
    expect(sameInline(fragmentInline(md2), inline as any)).toBe(true);
  });

  it('keeps marks valid when their text has edge spaces or awkward URLs', () => {
    const cases: any[] = [
      [{ t: 'text', v: 'a' }, { t: 'em', c: [{ t: 'text', v: ' lead' }] }, { t: 'text', v: 'b' }],
      [{ t: 'strong', c: [{ t: 'text', v: 'trail ' }] }, { t: 'text', v: 'x' }],
      [{ t: 'link', url: 'https://x.dev/a b', c: [{ t: 'text', v: 'spaced' }] }],
      [{ t: 'link', url: 'https://x.dev/a(b', c: [{ t: 'text', v: 'unbalanced' }] }],
      [{ t: 'strong', c: [{ t: 'em', c: [{ t: 'text', v: 'both' }] }] }],
    ];
    for (const inline of cases) {
      const out = fragmentInline(inlineToEscapedMarkdown(inline));
      expect(inlineToText(out).replace(/\s+/g, ' ').trim()).toBe(inlineToText(inline).replace(/\s+/g, ' ').trim());
      expect(JSON.stringify(out).includes('"*')).toBe(false); // no stray literal marker left behind
    }
  });

  it('a typed value is never read as structure in entry fields either', () => {
    const doc = parseResume(md);
    const e = firstEntry(doc);
    const next = run(run(md, setEntryHeading(md, e, { title: '*nix Labs', subtitle: 'Staff | SRE' })), []);
    const after = parseResume(next);
    const e2 = firstEntry(after);
    expect(inlineToText(e2.title)).toBe('*nix Labs');
    expect(after.sections).toHaveLength(2);
  });
});

describe.each(DOCS)('entries and sections (%s)', (_n, md) => {
  const doc = parseResume(md);
  const entry = firstEntry(doc);

  it('re-saving an entry heading or meta unchanged does nothing', () => {
    expect(setEntryHeading(md, entry, {})).toEqual([]);
    expect(setEntryHeading(md, entry, { title: inlineToText(entry.title), subtitle: inlineToText(entry.subtitle) })).toEqual([]);
    expect(setEntryMeta(md, entry, {})).toEqual([]);
    expect(setEntryMeta(md, entry, { dates: entry.dates, location: entry.location })).toEqual([]);
  });

  it('changing the organization keeps the separator and the role', () => {
    const next = run(md, setEntryHeading(md, entry, { title: 'Initech' }));
    const e = firstEntry(parseResume(next));
    expect(inlineToText(e.title)).toBe('Initech');
    expect(inlineToText(e.subtitle)).toBe(inlineToText(entry.subtitle));
    const raw = md.slice(entry.src.start, entry.src.end);
    const sep = /\s[—–|]\s/.exec(raw)?.[0];
    if (sep) expect(next).toContain(`Initech${/\s+[—–|]\s+/.exec(raw)![0]}`);
    expect(e.dates).toBe(entry.dates);
  });

  it('changing dates keeps the location, italics and separator', () => {
    const next = run(md, setEntryMeta(md, entry, { dates: 'Jan 2019 – Dec 2020' }));
    const e = firstEntry(parseResume(next));
    expect(e.dates).toBe('Jan 2019 – Dec 2020');
    expect(e.location).toBe(entry.location);
    const raw = md.slice(entry.metaSrc!.start, entry.metaSrc!.end);
    const rawNext = next.slice(entry.metaSrc!.start, next.indexOf('\n', entry.metaSrc!.start));
    expect(rawNext[0]).toBe(raw[0]);
    expect(rawNext.includes('|')).toBe(raw.includes('|'));
  });

  it('clearing both meta fields removes the line; setting one on an entry without a line creates it', () => {
    const none = run(md, setEntryMeta(md, entry, { dates: '', location: '' }));
    const e = firstEntry(parseResume(none));
    expect(e.dates).toBeUndefined();
    expect(e.location).toBeUndefined();
    expect(inlineToText(e.title)).toBe(inlineToText(entry.title));
    const back = run(none, setEntryMeta(none, firstEntry(parseResume(none)), { dates: '2018 – 2019' }));
    expect(firstEntry(parseResume(back)).dates).toBe('2018 – 2019');
    expect(firstBullets(firstEntry(parseResume(back))).items.length).toBe(firstBullets(entry).items.length);
  });

  it('adds an entry to a section, and removing it restores the original text', () => {
    const section = doc.sections.find((s) => s.items.some((i) => i.type === 'entry'))!;
    const added = run(md, addEntry(md, section));
    const after = parseResume(added);
    const s2 = after.sections.find((s) => s.heading === section.heading)!;
    const entries = s2.items.filter((i): i is Entry => i.type === 'entry');
    expect(entries.length).toBe(section.items.filter((i) => i.type === 'entry').length + 1);
    expect(after.sections.length).toBe(doc.sections.length);
    expect(inlineToText(entries.at(-1)!.title)).toBe('Organization');
    expect(run(added, removeRange(added, entries.at(-1)!.fullSrc))).toBe(md);
  });

  it('moves an entry down and back up', () => {
    const section = doc.sections.find((s) => s.items.filter((i) => i.type === 'entry').length >= 2);
    if (!section) return;
    const [a, b] = section.items.filter((i): i is Entry => i.type === 'entry');
    const swapped = run(md, swapRanges(md, a!.fullSrc, b!.fullSrc));
    const s2 = parseResume(swapped).sections.find((s) => s.heading === section.heading)!;
    const titles = s2.items.filter((i): i is Entry => i.type === 'entry').map((e) => inlineToText(e.title));
    expect(titles.slice(0, 2)).toEqual([inlineToText(b!.title), inlineToText(a!.title)]);
    expect(parseResume(swapped).sections.length).toBe(doc.sections.length);
  });

  it('renames, adds, removes and moves sections', () => {
    const last = doc.sections.at(-1)!;
    const renamed = run(md, setSectionHeading(md, last, 'Extras'));
    expect(parseResume(renamed).sections.at(-1)!.heading).toBe('Extras');
    expect(setSectionHeading(md, last, last.heading)).toEqual([]);

    const added = run(md, addSection(md, last, 'Volunteering'));
    expect(parseResume(added).sections.map((s) => s.heading)).toEqual([...doc.sections.map((s) => s.heading), 'Volunteering']);

    const removed = run(md, removeRange(md, last.fullSrc));
    expect(parseResume(removed).sections.length).toBe(doc.sections.length - 1);

    const [s0, s1] = doc.sections;
    const swapped = run(md, swapRanges(md, s0!.fullSrc, s1!.fullSrc));
    expect(parseResume(swapped).sections.slice(0, 2).map((s) => s.heading)).toEqual([s1!.heading, s0!.heading]);
  });
});

describe('skill groups', () => {
  const md = SAMPLE_RESUME_MD;
  const skills = parseResume(md).sections.find((s) => s.kind === 'skills')!;
  const block = skills.items[0]!;

  it('edits a group label and items; unchanged is a no-op', () => {
    if (block.type !== 'skills') throw new Error('expected skill groups');
    const g = block.groups[0]!;
    expect(setSkillGroup(md, g, { label: g.label ?? '', items: inlineToEscapedMarkdown(g.items, false) })).toEqual([]);
    const next = run(md, setSkillGroup(md, g, { label: 'Languages & tools', items: 'Go, Rust' }));
    const after = parseResume(next).sections.find((s) => s.kind === 'skills')!.items[0]!;
    if (after.type !== 'skills') throw new Error('expected skill groups');
    expect(after.groups[0]!.label).toBe('Languages & tools');
    expect(inlineToText(after.groups[0]!.items)).toBe('Go, Rust');
    expect(after.groups.length).toBe(block.groups.length);
  });
});

describe('reordering skill groups', () => {
  const md = '---\nname: Alex Morgan\n---\n\n## Skills\n\n- **Languages:** Go, Python\n- **Infrastructure:** Kubernetes, Terraform\n- **Practices:** Incident response';
  const groupsOf = (text: string) => {
    const b = parseResume(text).sections.find((s) => s.kind === 'skills')!.items[0]!;
    if (b.type !== 'skills') throw new Error('expected skill groups');
    return b.groups;
  };
  const labels = (text: string) => groupsOf(text).map((g) => g.label);

  it('moves a group down and up, one swap each, without touching the text of any group', () => {
    const g = groupsOf(md);
    const down = run(md, swapRanges(md, g[0]!.src, g[1]!.src));
    expect(labels(down)).toEqual(['Infrastructure', 'Languages', 'Practices']);
    expect(groupsOf(down).map((x) => inlineToText(x.items))).toEqual(['Kubernetes, Terraform', 'Go, Python', 'Incident response']);
    expect(down.length).toBe(md.length);

    const g2 = groupsOf(down);
    const back = run(down, swapRanges(down, g2[0]!.src, g2[1]!.src));
    expect(back).toBe(md);
  });

  it('swaps the last two groups, where the last has no newline after it', () => {
    const g = groupsOf(md);
    const next = run(md, swapRanges(md, g[1]!.src, g[2]!.src));
    expect(labels(next)).toEqual(['Languages', 'Practices', 'Infrastructure']);
    expect(next.endsWith('Kubernetes, Terraform')).toBe(true);
    expect(next.length).toBe(md.length);
  });

  it('moving a group to the top by repeated swaps keeps the rest in order', () => {
    let text = md;
    for (const at of [1, 0]) {
      const g = groupsOf(text);
      text = run(text, swapRanges(text, g[at]!.src, g[at + 1]!.src));
    }
    expect(labels(text)).toEqual(['Practices', 'Languages', 'Infrastructure']);
  });
});

describe('editing a tag inside a skill group, end to end', () => {
  const md = '---\nname: Alex Morgan\n---\n\n## Skills\n\n- **Tools:** **Git**, Docker (Compose, Swarm), SQL\n- **Other:** Writing';
  const group = (text: string) => {
    const b = parseResume(text).sections.find((s) => s.kind === 'skills')!.items[0]!;
    if (b.type !== 'skills') throw new Error('expected skill groups');
    return b.groups[0]!;
  };
  const edit = (text: string, index: number, raw: string, markdown: boolean) => {
    const g = group(text);
    const tags = replaceTag(splitTags(g.items), index, tagsFromEdit(raw, markdown));
    return run(text, setSkillGroup(text, g, { label: g.label ?? '', items: inlineToEscapedMarkdown(joinTags(tags), false) }));
  };

  it('renames one tag and leaves the label, the other tags and the other group alone', () => {
    const next = edit(md, 2, 'PostgreSQL', false);
    expect(next).toBe(md.replace('SQL', 'PostgreSQL'));
  });

  it('keeps a tag with parentheses together, and bold on a tag that is edited as markdown', () => {
    const next = edit(md, 0, '**Git** and GitHub', true);
    expect(next).toContain('- **Tools:** **Git** and GitHub, Docker (Compose, Swarm), SQL');
    expect(inlineToText(group(next).items)).toBe('Git and GitHub, Docker (Compose, Swarm), SQL');
  });

  it('a comma splits the edited tag into two in the document', () => {
    const next = edit(md, 1, 'Docker, Podman', false);
    expect(next).toContain('- **Tools:** **Git**, Docker, Podman, SQL');
  });

  it('clearing a tag deletes it from the line', () => {
    const next = edit(md, 1, '', false);
    expect(next).toContain('- **Tools:** **Git**, SQL');
  });

  it('saving a tag without changing it writes nothing', () => {
    const g = group(md);
    const tags = replaceTag(splitTags(g.items), 1, tagsFromEdit('Docker (Compose, Swarm)', false));
    expect(setSkillGroup(md, g, { label: g.label ?? '', items: inlineToEscapedMarkdown(joinTags(tags), false) })).toEqual([]);
  });
});
