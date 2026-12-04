import fs from 'node:fs';
import path from 'node:path';
import wawoff2 from 'wawoff2';
import {
  AlignmentType,
  BorderStyle,
  CharacterSet,
  Document,
  ExternalHyperlink,
  Header,
  HeadingLevel,
  LevelFormat,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  Tab,
  TabStopType,
  TextRun,
  type IBorderOptions,
  type ParagraphChild,
} from 'docx';
import type { Block, Entry, Inline, ResumeDoc, Section } from '../core/model';
import { FONTS, type FontKey } from '../core/design/fonts';
import { PAGE_SIZES_IN } from '../core/design/page';
import type { Design } from '../core/design/schema';
import type { ElementOverrides } from '../core/render/atoms';
import { runningHeaderText } from '../core/ats/expected';
import { fontsourceDir } from './fonts';
import { dropEmptyBullets } from '../core/clean';

export type DocxMode = 'native' | 'visual';

export interface DocxOptions {
  mode?: DocxMode;
  overrides?: ElementOverrides;
  title?: string;
}

const tw = (pt: number) => Math.round(pt * 20);
const hp = (pt: number) => Math.round(pt * 2);
const hex = (c: string) => c.replace('#', '').toUpperCase();
const isLink = (u: string) => /^(https?:|mailto:|tel:)/i.test(u);

const GLYPH = { disc: '•', dash: '–', square: '▪', arrow: '›', none: '' } as const;

interface RunStyle {
  font: string;
  size: number; // pt
  color: string;
  bold?: boolean;
  italics?: boolean;
  allCaps?: boolean;
  spacing?: number; // em
}

/** Weight 600+ is bold in Word (it only has regular and bold). */
const isBold = (w: number) => w >= 600;

export async function buildDocx(source: ResumeDoc, design: Design, opts: DocxOptions = {}): Promise<Buffer> {
  const doc = dropEmptyBullets(source);
  const mode = opts.mode ?? 'native';
  const overrides = opts.overrides ?? {};
  const visual = mode === 'visual';
  const c = design.colors;
  /** Bold runs (**bold** text and skill labels) take the highlight color when the design asks for it, like the preview. */
  const bolded = (s: RunStyle): RunStyle => ({ ...s, bold: true, color: design.emphasis.color === 'highlight' ? c.highlight : s.color });
  const fontName = (k: FontKey) => (visual ? FONTS[k].css : FONTS[k].docx);
  const bodyFont = fontName(design.fonts.body);
  const headFont = fontName(design.fonts.heading);
  const nameFont = fontName(design.fonts.name);

  const page = PAGE_SIZES_IN[design.page.size];
  const m = design.page.margins;
  const pad = design.page.padding;
  const marginTw = {
    top: Math.round((m.top + pad.top) * 1440),
    right: Math.round((m.right + pad.right) * 1440),
    bottom: Math.round((m.bottom + pad.bottom) * 1440),
    left: Math.round((m.left + pad.left) * 1440),
  };
  const pageTw = { width: Math.round(page.width * 1440), height: Math.round(page.height * 1440) };
  const contentTw = pageTw.width - marginTw.left - marginTw.right;

  const lineFor = (sizePt: number) =>
    visual
      ? { line: Math.round(design.lineHeight * sizePt * 20), lineRule: LineRuleType.EXACT }
      : { line: Math.round((240 * design.lineHeight) / 1.17), lineRule: LineRuleType.AUTO };

  const run = (text: string, s: RunStyle, extra: { link?: string } = {}): ParagraphChild => {
    const r = new TextRun({
      text,
      font: s.font,
      size: hp(s.size),
      color: hex(s.color),
      bold: s.bold,
      italics: s.italics,
      allCaps: s.allCaps,
      characterSpacing: s.spacing ? tw(s.spacing * s.size) : undefined,
      underline: extra.link && design.links.underline ? {} : undefined,
    });
    if (extra.link) return new ExternalHyperlink({ link: extra.link, children: [r] });
    return r;
  };

  const inlineRuns = (nodes: Inline[], s: RunStyle, link?: string): ParagraphChild[] => {
    const out: ParagraphChild[] = [];
    for (const n of nodes) {
      if (n.t === 'text') out.push(run(n.v, s, { link }));
      else if (n.t === 'strong') out.push(...inlineRuns(n.c, bolded(s), link));
      else if (n.t === 'em') out.push(...inlineRuns(n.c, { ...s, italics: true }, link));
      else out.push(...inlineRuns(n.c, { ...s, color: design.links.color === 'accent' ? c.accent : c.link }, isLink(n.url) ? n.url : link));
    }
    return out;
  };

  const body: RunStyle = { font: bodyFont, size: design.sizes.body, color: c.text };
  const scaled = (s: RunStyle, k: number | undefined): RunStyle => (k && k !== 1 ? { ...s, size: +(s.size * k).toFixed(2) } : s);
  const tabRight = { type: TabStopType.RIGHT, position: contentTw };
  const tabChild = () => new TextRun({ children: [new Tab()] });

  const para = (children: ParagraphChild[], o: { before?: number; sizePt: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; keepNext?: boolean; tabs?: boolean; border?: { top?: IBorderOptions; bottom?: IBorderOptions; left?: IBorderOptions; right?: IBorderOptions }; heading?: (typeof HeadingLevel)[keyof typeof HeadingLevel]; numbering?: { reference: string; level: number }; indentLeft?: number; after?: number }) =>
    new Paragraph({
      children,
      heading: o.heading,
      alignment: o.align,
      keepNext: o.keepNext,
      keepLines: true,
      tabStops: o.tabs ? [tabRight] : undefined,
      border: o.border,
      numbering: o.numbering,
      indent: o.indentLeft ? { left: o.indentLeft } : undefined,
      spacing: { before: tw(o.before ?? 0), after: tw(o.after ?? 0), ...lineFor(o.sizePt) },
    });

  const children: Paragraph[] = [];

  // ---- header ----------------------------------------------------------------------------
  const h = doc.header;
  const align = design.header.align === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT;
  const nameStyle: RunStyle = {
    font: nameFont,
    size: design.sizes.name,
    color: c.name,
    bold: isBold(design.weights.name),
    allCaps: design.transform.name === 'uppercase',
    spacing: design.letterSpacing.name,
  };
  children.push(para([run(h.name || 'Your Name', nameStyle)], { sizePt: design.sizes.name, align, heading: HeadingLevel.TITLE, keepNext: true }));
  if (h.headline) {
    children.push(para([run(h.headline, { font: bodyFont, size: design.sizes.headline, color: c.muted })], { sizePt: design.sizes.headline, align, before: design.spacing.headerGap, keepNext: true }));
  }
  if (h.contact.length) {
    const cs: RunStyle = { font: bodyFont, size: design.sizes.meta, color: c.muted };
    const sep = design.header.contactSeparator === ' ' ? '   ' : design.header.contactSeparator === ',' ? ', ' : ` ${design.header.contactSeparator} `;
    const stacked = design.header.contactLayout === 'stacked' || design.header.layout === 'split';
    const items = h.contact.map((ci) => {
      const label = design.header.showLinkLabels && ci.label ? `${ci.label}: ` : '';
      return [run(label, cs), run(ci.value, { ...cs, color: ci.url && isLink(ci.url) ? (design.links.color === 'accent' ? c.accent : c.link) : c.muted }, { link: ci.url && isLink(ci.url) ? ci.url : undefined })];
    });
    if (stacked) {
      items.forEach((it, i) => children.push(para(it, { sizePt: design.sizes.meta, align, before: i === 0 ? design.spacing.headerGap : 0 })));
    } else {
      const line: ParagraphChild[] = [];
      items.forEach((it, i) => {
        if (i > 0) line.push(run(sep, cs));
        line.push(...it);
      });
      children.push(para(line, { sizePt: design.sizes.meta, align, before: design.spacing.headerGap }));
    }
  }
  if (design.header.rule) {
    const last = children[children.length - 1]!;
    void last; // rule drawn as a thin empty paragraph border below
    children.push(para([run('', body)], { sizePt: 2, border: { bottom: { style: BorderStyle.SINGLE, size: Math.round(design.header.ruleWidth * 8), color: hex(c.rule), space: 1 } } }));
  }

  // ---- blocks ----------------------------------------------------------------------------
  const bulletRef = 'rs-bullets';
  const indentTw = tw(design.bullets.indent);

  const blockParas = (b: Block, o: { first: boolean; gapFirst: number; scale?: number }) => {
    const s = scaled(body, o.scale);
    if (b.type === 'paragraph') {
      children.push(para(inlineRuns(b.inline, s), { sizePt: s.size, before: o.first ? o.gapFirst : design.spacing.paragraph }));
    } else if (b.type === 'bullets') {
      b.items.forEach((it, i) => {
        const before = o.first && i === 0 ? o.gapFirst : design.spacing.bullet;
        if (design.bullets.glyph === 'none') children.push(para(inlineRuns(it.inline, s), { sizePt: s.size, before, indentLeft: it.level * indentTw }));
        else children.push(para(inlineRuns(it.inline, s), { sizePt: s.size, before, numbering: { reference: bulletRef, level: Math.min(it.level, 2) } }));
      });
    } else {
      b.groups.forEach((g, i) => {
        const before = o.first && i === 0 ? o.gapFirst : design.spacing.bullet;
        const kids: ParagraphChild[] = [];
        if (g.label) kids.push(run(`${g.label}: `, bolded(s)));
        kids.push(...inlineRuns(g.items, s));
        children.push(para(kids, { sizePt: s.size, before }));
      });
    }
  };

  const entryParas = (e: Entry, o: { before: number; scale?: number }) => {
    const titleStyle: RunStyle = scaled({ font: bodyFont, size: design.sizes.entry, color: c.text, bold: isBold(design.weights.entry) }, o.scale);
    const subStyle: RunStyle = scaled({ font: bodyFont, size: design.sizes.entry, color: design.entry.subtitleStyle === 'muted' ? c.muted : c.text, italics: design.entry.subtitleStyle === 'italic' }, o.scale);
    const metaStyle: RunStyle = scaled({ font: bodyFont, size: design.sizes.meta, color: design.entry.dateStyle === 'muted' ? c.muted : c.text, italics: design.entry.dateStyle === 'italic' }, o.scale);
    const title = inlineRuns(e.title, titleStyle);
    const sub = e.subtitle ? inlineRuns(e.subtitle, subStyle) : [];
    const dates = e.dates ? [run(e.dates, metaStyle)] : [];
    const loc = [e.location, ...(e.extra ?? [])].filter(Boolean).join(' | ');
    const locRuns = loc ? [run(loc, { ...metaStyle, italics: design.entry.layout === 'split' && design.entry.subtitleStyle === 'italic' ? true : metaStyle.italics })] : [];
    const withTab = (left: ParagraphChild[], right: ParagraphChild[]) => (right.length ? [...left, tabChild(), ...right] : left);
    const hasBody = e.blocks.length > 0;
    switch (design.entry.layout) {
      case 'split': {
        children.push(para(withTab(title, dates), { sizePt: titleStyle.size, before: o.before, tabs: true, keepNext: true }));
        if (sub.length || locRuns.length) children.push(para(withTab(sub, locRuns), { sizePt: subStyle.size, tabs: true, keepNext: hasBody }));
        break;
      }
      case 'inline': {
        const left = [...title, ...(sub.length ? [run(design.entry.separator, titleStyle), ...sub] : [])];
        const right = [...dates, ...(dates.length && locRuns.length ? [run(' | ', metaStyle)] : []), ...locRuns];
        children.push(para(withTab(left, right), { sizePt: titleStyle.size, before: o.before, tabs: true, keepNext: hasBody }));
        break;
      }
      default: {
        children.push(para(title, { sizePt: titleStyle.size, before: o.before, keepNext: true }));
        if (sub.length) children.push(para(sub, { sizePt: subStyle.size, keepNext: true }));
        const meta = [...dates, ...(dates.length && locRuns.length ? [run(' | ', metaStyle)] : []), ...locRuns];
        if (meta.length) children.push(para(meta, { sizePt: metaStyle.size, keepNext: hasBody }));
      }
    }
  };

  const sectionParas = (s: Section, index: number) => {
    const so = overrides[s.id];
    const scale = so?.fontScale;
    const lead = index === 0 ? design.spacing.headerBottom : design.spacing.section;
    const rule = { style: BorderStyle.SINGLE, size: Math.round(design.section.ruleWidth * 8), color: hex(c.rule), space: 1 };
    const border =
      design.section.titleStyle === 'rule' ? { bottom: rule }
      : design.section.titleStyle === 'overline' ? { top: rule }
      : design.section.titleStyle === 'bar' ? { left: { style: BorderStyle.SINGLE, size: Math.round(design.section.barWidth * 8), color: hex(c.accent), space: 6 } }
      : undefined;
    const ts = scaled({ font: headFont, size: design.sizes.section, color: c.heading, bold: isBold(design.weights.section), allCaps: design.transform.section === 'uppercase', spacing: design.letterSpacing.section }, scale);
    if (s.heading) children.push(para([run(s.heading, ts)], { sizePt: ts.size, before: so?.before ?? lead, heading: HeadingLevel.HEADING_1, keepNext: true, border }));
    const firstGap = s.heading ? (so?.after ?? design.spacing.sectionTitle) : (so?.before ?? lead);
    s.items.forEach((item, i) => {
      if (item.type === 'entry') {
        const eo = overrides[item.id];
        const es = eo?.fontScale ?? scale;
        entryParas(item, { before: eo?.before ?? (i === 0 ? firstGap : design.spacing.entry), scale: es });
        item.blocks.forEach((b, bi) => blockParas(b, { first: bi === 0, gapFirst: design.spacing.entryHead, scale: es }));
      } else {
        blockParas(item, { first: i === 0, gapFirst: firstGap, scale });
      }
    });
  };

  doc.preamble.forEach((b, i) => blockParas(b, { first: i === 0, gapFirst: design.spacing.headerBottom }));
  const off = doc.preamble.length ? 1 : 0;
  doc.sections.forEach((s, i) => sectionParas(s, i + off));

  // ---- fonts (visual mode embeds the real faces) -----------------------------------------
  const embedded: Array<{ name: string; data: Buffer; characterSet: (typeof CharacterSet)[keyof typeof CharacterSet] }> = [];
  if (visual) {
    for (const key of new Set<FontKey>([design.fonts.body, design.fonts.heading, design.fonts.name])) {
      const def = FONTS[key];
      const file = path.join(fontsourceDir(def.pkg), 'files', `${def.pkg}-latin-400-normal.woff2`);
      if (!fs.existsSync(file)) continue;
      const ttf = await wawoff2.decompress(fs.readFileSync(file));
      embedded.push({ name: def.css, data: Buffer.from(ttf), characterSet: CharacterSet.ANSI });
    }
  }

  // ---- running header (academic CV) ------------------------------------------------------
  const headerRs: RunStyle = { font: bodyFont, size: design.sizes.meta, color: c.muted };
  const running = design.runningHeader.enabled
    ? {
        default: new Header({
          children: [
            new Paragraph({
              tabStops: [tabRight],
              border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: hex(c.rule), space: 2 } },
              children: [
                run(runningHeaderText(doc, design), headerRs),
                ...(design.runningHeader.pageNumbers
                  ? [tabChild(), new TextRun({ font: headerRs.font, size: hp(headerRs.size), color: hex(c.muted), children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES] })]
                  : []),
              ],
            }),
          ],
        }),
        first: new Header({ children: [new Paragraph({})] }),
      }
    : undefined;

  const bulletLevels = [0, 1, 2].map((level) => ({
    level,
    format: LevelFormat.BULLET,
    text: GLYPH[design.bullets.glyph] || '•',
    alignment: AlignmentType.LEFT,
    style: {
      paragraph: { indent: { left: indentTw * (level + 1), hanging: indentTw } },
      run: { font: bodyFont, color: hex(design.bullets.glyphColor === 'accent' ? c.accent : c.text) },
    },
  }));

  const document = new Document({
    creator: h.name || 'Resume Studio',
    title: opts.title || `${h.name || 'Resume'}`,
    description: 'Resume',
    fonts: embedded.length ? embedded : undefined,
    styles: {
      default: { document: { run: { font: bodyFont, size: hp(design.sizes.body), color: hex(c.text) } } },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: nameFont, size: hp(design.sizes.name), bold: isBold(design.weights.name), color: hex(c.name) }, paragraph: { spacing: { before: 0, after: 0 } } },
        { id: 'Heading1', name: 'heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: headFont, size: hp(design.sizes.section), bold: isBold(design.weights.section), color: hex(c.heading) }, paragraph: { spacing: { before: 0, after: 0 } } },
      ],
    },
    numbering: { config: [{ reference: bulletRef, levels: bulletLevels }] },
    sections: [
      {
        properties: { page: { size: { width: pageTw.width, height: pageTw.height }, margin: { ...marginTw, header: 500, footer: 500 } }, titlePage: !!running },
        headers: running,
        children,
      },
    ],
  });

  return Buffer.from(await Packer.toBuffer(document));
}
