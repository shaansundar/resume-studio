import type { Block, Entry, ResumeDoc, Section } from '../model';
import { inlineToText } from '../format/text';
import { dropEmptyBullets } from '../clean';

/** JSON Resume (jsonresume.org) export and import, so you are never locked in. */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function parseOne(s: string): string | undefined {
  const t = s.trim().toLowerCase();
  const y = /\b((?:19|20)\d{2})\b/.exec(t)?.[1];
  if (!y) return undefined;
  const m = MONTHS.findIndex((mm) => new RegExp(`\\b${mm}`).test(t));
  return m >= 0 ? `${y}-${String(m + 1).padStart(2, '0')}` : y;
}

export function parseDateRange(range: string | undefined): { startDate?: string; endDate?: string } {
  if (!range) return {};
  const parts = range.split(/\s*[–—-]\s*|\s+to\s+/i);
  const start = parseOne(parts[0] ?? '');
  const endRaw = parts[1] ?? '';
  const end = /present|current|now|ongoing/i.test(endRaw) ? undefined : parseOne(endRaw);
  return { startDate: start, endDate: end };
}

const DEGREE = /^((?:B|M)\.?(?:S|A|Sc|Eng|Tech|Ed|Com|BA)\.?|Ph\.?D\.?|MBA|MFA|LL\.?M\.?|LL\.?B\.?|Associate(?:'s)?|Bachelor(?:'s)?(?: of \w+)?|Master(?:'s)?(?: of \w+)?|Diploma|Certificate)\b[,.]?\s*/i;

function blockText(b: Block): string[] {
  if (b.type === 'paragraph') return [inlineToText(b.inline)];
  if (b.type === 'bullets') return b.items.map((i) => inlineToText(i.inline));
  return b.groups.map((g) => (g.label ? `${g.label}: ` : '') + inlineToText(g.items));
}

function entries(s: Section): Entry[] {
  return s.items.filter((i): i is Entry => i.type === 'entry');
}

function highlights(e: Entry): string[] {
  return e.blocks.flatMap(blockText);
}

export function toJsonResume(source: ResumeDoc): Record<string, unknown> {
  const doc = dropEmptyBullets(source);
  const h = doc.header;
  const loc = h.contact.find((c) => c.kind === 'location')?.value;
  const summary = doc.sections.find((s) => s.kind === 'summary');
  const out: Record<string, any> = {
    $schema: 'https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json',
    basics: {
      name: h.name,
      label: h.headline,
      email: h.contact.find((c) => c.kind === 'email')?.value,
      phone: h.contact.find((c) => c.kind === 'phone')?.value,
      url: h.contact.find((c) => c.kind === 'link' && /website|portfolio/i.test(c.label ?? ''))?.url,
      summary: summary ? summary.items.flatMap((i) => (i.type === 'entry' ? [] : blockText(i))).join('\n') : undefined,
      location: loc ? { address: loc } : undefined,
      profiles: h.contact.filter((c) => c.kind === 'link').map((c) => ({ network: c.label ?? 'Link', url: c.url, username: c.value })),
    },
  };
  for (const s of doc.sections) {
    const es = entries(s);
    switch (s.kind) {
      case 'experience':
        out.work = [...(out.work ?? []), ...es.map((e) => ({ name: inlineToText(e.title), position: inlineToText(e.subtitle) || undefined, location: e.location, ...parseDateRange(e.dates), highlights: highlights(e) }))];
        break;
      case 'volunteer':
        out.volunteer = es.map((e) => ({ organization: inlineToText(e.title), position: inlineToText(e.subtitle) || undefined, ...parseDateRange(e.dates), highlights: highlights(e) }));
        break;
      case 'education':
        out.education = es.map((e) => {
          const sub = inlineToText(e.subtitle);
          const m = DEGREE.exec(sub);
          return { institution: inlineToText(e.title), studyType: m ? m[1] : undefined, area: m ? sub.slice(m[0].length) || undefined : sub || undefined, ...parseDateRange(e.dates), courses: highlights(e) };
        });
        break;
      case 'skills': {
        const groups = s.items.flatMap((i) => (i.type === 'skills' ? i.groups : []));
        out.skills = groups.map((g) => ({ name: g.label ?? 'Skills', keywords: inlineToText(g.items).split(/\s*[,;]\s*/).filter(Boolean) }));
        break;
      }
      case 'projects':
        out.projects = es.map((e) => ({ name: inlineToText(e.title), description: inlineToText(e.subtitle) || undefined, ...parseDateRange(e.dates), highlights: highlights(e) }));
        break;
      case 'certifications':
        out.certificates = [...es.map((e) => ({ name: inlineToText(e.title), issuer: inlineToText(e.subtitle) || undefined })), ...s.items.flatMap((i) => (i.type === 'bullets' ? i.items.map((b) => ({ name: inlineToText(b.inline) })) : []))];
        break;
      case 'awards':
        out.awards = s.items.flatMap((i) => (i.type === 'bullets' ? i.items.map((b) => ({ title: inlineToText(b.inline) })) : i.type === 'entry' ? [{ title: inlineToText(i.title), awarder: inlineToText(i.subtitle) || undefined }] : []));
        break;
      case 'publications':
        out.publications = s.items.flatMap((i) => (i.type === 'bullets' ? i.items.map((b) => ({ name: inlineToText(b.inline) })) : []));
        break;
      case 'languages': {
        const groups = s.items.flatMap((i) => (i.type === 'skills' ? i.groups : []));
        out.languages = groups.length ? groups.map((g) => ({ language: g.label ?? inlineToText(g.items), fluency: g.label ? inlineToText(g.items) : undefined })) : s.items.flatMap((i) => (i.type === 'bullets' ? i.items.map((b) => ({ language: inlineToText(b.inline) })) : []));
        break;
      }
      default:
        break;
    }
  }
  return JSON.parse(JSON.stringify(out)); // drop undefined
}

// ---------------------------------------------------------------------------------------------
// import
// ---------------------------------------------------------------------------------------------

const fmtDate = (d?: string) => {
  if (!d) return '';
  const [y, m] = d.split('-');
  return m ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m - 1]} ${y}` : y!;
};
const range = (s?: string, e?: string) => (s || e ? `${fmtDate(s)} – ${e ? fmtDate(e) : 'Present'}` : '');
const yq = (v: unknown) => (typeof v === 'string' && /[:#\[\]{}&*!|>'"%@`]|^\s|\s$/.test(v) ? JSON.stringify(v) : String(v));

/** JSON Resume -> this app's markdown format. */
export function jsonResumeToMarkdown(jr: any): string {
  const b = jr?.basics ?? {};
  const fm: string[] = ['---', `name: ${yq(b.name ?? 'Your Name')}`];
  if (b.label) fm.push(`headline: ${yq(b.label)}`);
  const loc = b.location && [b.location.city, b.location.region, b.location.countryCode].filter(Boolean).join(', ') || b.location?.address;
  if (loc) fm.push(`location: ${yq(loc)}`);
  if (b.email) fm.push(`email: ${yq(b.email)}`);
  if (b.phone) fm.push(`phone: ${yq(b.phone)}`);
  const links = [...(b.url ? [{ label: 'Website', url: b.url }] : []), ...(b.profiles ?? []).map((p: any) => ({ label: p.network, url: p.url ?? p.username }))].filter((l) => l.url);
  if (links.length) {
    fm.push('links:');
    for (const l of links) fm.push(`  - label: ${yq(l.label ?? 'Link')}`, `    url: ${yq(l.url)}`);
  }
  fm.push('---', '');
  const md: string[] = [...fm];
  const bullets = (xs?: string[]) => (xs?.length ? ['', ...xs.map((x) => `- ${x}`), ''] : ['']);
  if (b.summary) md.push('## Summary', '', b.summary, '');
  if (jr.work?.length) {
    md.push('## Experience', '');
    for (const w of jr.work) md.push(`### ${w.name ?? w.company}${w.position ? ` — ${w.position}` : ''}`, `*${[range(w.startDate, w.endDate), w.location].filter(Boolean).join(' | ')}*`, ...bullets(w.highlights ?? (w.summary ? [w.summary] : [])));
  }
  if (jr.volunteer?.length) {
    md.push('## Volunteer', '');
    for (const w of jr.volunteer) md.push(`### ${w.organization}${w.position ? ` — ${w.position}` : ''}`, `*${range(w.startDate, w.endDate)}*`, ...bullets(w.highlights));
  }
  if (jr.education?.length) {
    md.push('## Education', '');
    for (const e of jr.education) md.push(`### ${e.institution}${e.studyType || e.area ? ` — ${[e.studyType, e.area].filter(Boolean).join(' ')}` : ''}`, `*${range(e.startDate, e.endDate)}*`, ...bullets(e.courses));
  }
  if (jr.skills?.length) md.push('## Skills', '', ...jr.skills.map((s: any) => `- **${s.name}:** ${(s.keywords ?? []).join(', ')}`), '');
  if (jr.projects?.length) {
    md.push('## Projects', '');
    for (const p of jr.projects) md.push(`### ${p.name}${p.description ? ` — ${p.description}` : ''}`, ...(p.startDate ? [`*${range(p.startDate, p.endDate)}*`] : []), ...bullets(p.highlights));
  }
  if (jr.awards?.length) md.push('## Awards', '', ...jr.awards.map((a: any) => `- ${[a.title, a.awarder].filter(Boolean).join(', ')}`), '');
  if (jr.publications?.length) md.push('## Publications', '', ...jr.publications.map((p: any) => `- ${p.name}`), '');
  if (jr.certificates?.length) md.push('## Certifications', '', ...jr.certificates.map((c: any) => `- ${[c.name, c.issuer].filter(Boolean).join(', ')}`), '');
  if (jr.languages?.length) md.push('## Languages', '', ...jr.languages.map((l: any) => `- **${l.language}:** ${l.fluency ?? ''}`), '');
  return md.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
