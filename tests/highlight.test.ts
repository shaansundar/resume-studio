import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parseResume } from '../src/core/format/parse';
import { mergeDesignLenient, parseDesign } from '../src/core/design/schema';
import { lintDesign } from '../src/core/design/bounds';
import { designCss } from '../src/core/render/css';
import { buildDocx } from '../src/node/docx';
import { listDesigns } from '../src/node/designs';

/** Reads one file out of a .docx (a zip) without a zip dependency: find the central directory, then inflate the entry. */
function zipEntry(buf: Buffer, name: string): string {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    if (buf.toString('utf8', p + 46, p + 46 + nlen) === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
    }
    p += 46 + nlen + elen + clen;
  }
  throw new Error(`${name} is not in the zip`);
}

/** The one CSS rule that starts with this selector (the generator writes each on its own line). */
const rule = (css: string, selector: string) => css.split('\n').find((l) => l.startsWith(selector)) ?? '';

const HIGHLIGHT = '#b45309';
const withHighlight = (color: 'text' | 'highlight') => parseDesign({ colors: { highlight: HIGHLIGHT }, emphasis: { color } });

describe('highlight color', () => {
  it('is off by default, so a design that never mentions it renders exactly as before', () => {
    const d = parseDesign({});
    expect(d.emphasis.color).toBe('text');
    expect(d.colors.highlight).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('colors **bold** text and skill labels in the preview and PDF styles when it is on, and not when it is off', () => {
    const on = designCss(withHighlight('highlight'));
    expect(rule(on, '.rs-root strong')).toContain(`color: ${HIGHLIGHT}`);
    expect(rule(on, '.rs-skill-label')).toContain(`color: ${HIGHLIGHT}`);

    const off = designCss(withHighlight('text'));
    expect(rule(off, '.rs-root strong')).not.toContain('color');
    expect(rule(off, '.rs-skill-label')).not.toContain('color');
    expect(off).not.toContain(HIGHLIGHT); // changing the color alone changes nothing
  });

  it('every built-in design uses it only if it asks for it', () => {
    const builtins = listDesigns().filter((d) => d.builtin);
    expect(builtins.length).toBeGreaterThan(0);
    for (const { id, design } of builtins) {
      const css = designCss(design);
      const used = design.emphasis.color === 'highlight';
      expect(rule(css, '.rs-root strong').includes('color:'), id).toBe(used);
      expect(rule(css, '.rs-skill-label').includes('color:'), id).toBe(used);
    }
  });

  it('flags a highlight that is hard to read, but only when it colors text', () => {
    const yellow = { colors: { highlight: '#ffeb3b' } };
    const on = lintDesign(parseDesign({ ...yellow, emphasis: { color: 'highlight' } }));
    expect(on.find((f) => f.path === 'colors.highlight')?.code).toBe('low-contrast');
    const off = lintDesign(parseDesign({ ...yellow, emphasis: { color: 'text' } }));
    expect(off.find((f) => f.path === 'colors.highlight')).toBeUndefined();
  });

  it('survives a per-resume override, and a bad value is dropped instead of breaking the design', () => {
    const base = parseDesign({});
    const ok = mergeDesignLenient(base, { colors: { highlight: '#112233' }, emphasis: { color: 'highlight' } });
    expect(ok.dropped).toEqual([]);
    expect(ok.design.colors.highlight).toBe('#112233');
    expect(ok.design.emphasis.color).toBe('highlight');

    const bad = mergeDesignLenient(base, { colors: { highlight: 'orange' }, emphasis: { color: 'rainbow' } });
    expect(bad.dropped.sort()).toEqual(['colors.highlight', 'emphasis.color']);
    expect(bad.design.emphasis.color).toBe('text');
  });

  describe('in the Word export', () => {
    const doc = parseResume('---\nname: Alex Morgan\n---\n\n## Summary\n\nPlain words and a **key phrase** in the middle.\n\n## Skills\n\n- **Tools:** Git, SQL\n');

    it('colors skill labels and bold runs like the preview', async () => {
      for (const mode of ['native', 'visual'] as const) {
        const xml = zipEntry(await buildDocx(doc, withHighlight('highlight'), { mode }), 'word/document.xml');
        // one run for the label and one for the bold phrase, and nothing else carries this color
        expect(xml.match(/w:color w:val="B45309"/gi)?.length, mode).toBe(2);
      }
    });

    it('leaves the document alone when it is off', async () => {
      const xml = zipEntry(await buildDocx(doc, withHighlight('text')), 'word/document.xml');
      expect(xml).not.toMatch(/b45309/i);
    });
  });
});

describe('the Consulting design', () => {
  const consulting = listDesigns().find((d) => d.id === 'consulting');

  it('is a built-in that uses labelled rows and the highlight', () => {
    expect(consulting?.builtin).toBe(true);
    expect(consulting?.design.skills.layout).toBe('hanging');
    expect(consulting?.design.emphasis.color).toBe('highlight');
    expect(consulting?.design.transform.section).toBe('none');
  });

  it('has no lint errors or warnings, so its colors are readable and inside the ATS ranges', () => {
    const findings = lintDesign(consulting!.design).filter((f) => f.severity !== 'info');
    expect(findings, findings.map((f) => f.message).join('\n')).toEqual([]);
  });
});
