import type { Inline } from './model';
import { inlineToMarkdown, inlineToText } from './format/text';
import { fragmentInline } from './patch';

/**
 * The typist view edits formatted text in a contentEditable. These two functions are the whole bridge:
 * inline nodes to HTML for display, and the DOM back to inline nodes. Only bold, italic and links exist;
 * anything else a browser or a pasted web page injects (spans, fonts, divs) is flattened to its text.
 */

export function inlineToHtml(nodes: Inline[]): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return nodes
    .map((n) => {
      if (n.t === 'text') return esc(n.v);
      const inner = inlineToHtml(n.c);
      if (n.t === 'strong') return `<strong>${inner}</strong>`;
      if (n.t === 'em') return `<em>${inner}</em>`;
      return `<a href="${esc(n.url).replace(/"/g, '&quot;')}">${inner}</a>`;
    })
    .join('');
}

/** The few properties of a DOM node this reads, so tests can pass plain objects. */
export interface DomLike {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<DomLike>;
  getAttribute?(name: string): string | null;
}

const TEXT = 3;
const ELEMENT = 1;
/** Marks where a block or <br> was; becomes one space between content, nothing at the edges. */
const BREAK = '\u0001';
const BLOCKISH = new Set(['DIV', 'P', 'LI', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

function merge(nodes: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.t === 'text' && n.v === '') continue;
    if (n.t === 'text' && last?.t === 'text') last.v += n.v;
    else if (n.t !== 'text' && n.c.length === 0) continue; // an emptied mark disappears
    else out.push(n);
  }
  return out;
}

function walk(node: DomLike): Inline[] {
  const out: Inline[] = [];
  for (let i = 0; i < node.childNodes.length; i++) {
    const c = node.childNodes[i]!;
    if (c.nodeType === TEXT) {
      out.push({ t: 'text', v: (c.nodeValue ?? '').replace(/[ ​]/g, (m) => (m === ' ' ? ' ' : '')).replace(/[\r\n]+/g, ' ') });
      continue;
    }
    if (c.nodeType !== ELEMENT) continue;
    const name = c.nodeName.toUpperCase();
    const inner = walk(c);
    if (name === 'STRONG' || name === 'B') out.push({ t: 'strong', c: inner });
    else if (name === 'EM' || name === 'I') out.push({ t: 'em', c: inner });
    else if (name === 'A') {
      const href = c.getAttribute?.('href') ?? '';
      if (/^(https?:|mailto:|tel:|[\w.-]+\.[a-z]{2,}(\/|$))/i.test(href)) out.push({ t: 'link', url: href, c: inner });
      else out.push(...inner);
    } else if (BLOCKISH.has(name)) {
      if (out.length) out.push({ t: 'text', v: BREAK }); // a line break pasted or typed becomes a space (not at the edges)
      out.push(...inner);
    } else out.push(...inner);
  }
  return merge(out);
}

export function domToInline(root: DomLike): Inline[] {
  const inline = walk(root);
  const squash = (nodes: Inline[]): Inline[] =>
    nodes.map((n) => (n.t === 'text' ? { t: 'text' as const, v: n.v.replace(/\u0001+/g, ' ').replace(/ {2,}/g, ' ') } : { ...n, c: squash(n.c) }));
  // breaks at the very start or end (the <br> Chrome leaves in an emptied field) are not content
  const first = inline[0];
  const last = inline[inline.length - 1];
  if (first?.t === 'text') first.v = first.v.replace(/^\u0001+/, '');
  if (last?.t === 'text') last.v = last.v.replace(/\u0001+$/, '');
  return merge(squash(inline));
}

/** Plain text for a paste: one line, no stray whitespace. */
export function plainPaste(text: string): string {
  return text.replace(/[ ​]/g, ' ').replace(/\s*[\r\n]+\s*/g, ' ').replace(/ {2,}/g, ' ');
}

/**
 * A skill list ("Go, Python, AWS (EC2, S3)") as separate tags. Splits at commas outside parentheses, so
 * "AWS (EC2, S3)" stays one tag. Bold, italic and links stay on the tag they sit in and are never split.
 */
export function splitTags(nodes: Inline[]): Inline[][] {
  const tags: Inline[][] = [[]];
  let depth = 0;
  const push = (n: Inline) => tags[tags.length - 1]!.push(n);
  for (const n of nodes) {
    if (n.t !== 'text') {
      push(n);
      continue;
    }
    let buf = '';
    for (const ch of n.v) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      if (ch === ',' && depth === 0) {
        if (buf) push({ t: 'text', v: buf });
        buf = '';
        tags.push([]);
      } else buf += ch;
    }
    if (buf) push({ t: 'text', v: buf });
  }
  return tags
    .map((t) => {
      const out = merge(t.map((n) => ({ ...n })));
      const first = out[0];
      const last = out[out.length - 1];
      if (first?.t === 'text') first.v = first.v.replace(/^\s+/, '');
      if (last?.t === 'text') last.v = last.v.replace(/\s+$/, '');
      return merge(out);
    })
    .filter((t) => t.length > 0);
}

/** The reverse of splitTags: tags joined back into one list, separated by ", ". */
export function joinTags(tags: Inline[][]): Inline[] {
  return tags.flatMap((t, i) => (i === 0 ? t : [{ t: 'text' as const, v: ', ' }, ...t]));
}

/**
 * What a tag shows when it is clicked to be edited. A plain tag is edited as plain text, so what you type is what appears.
 * A tag with bold, italic or a link is edited as its markdown (`**Go**`), so editing it can never quietly drop the formatting.
 */
export function tagSource(tag: Inline[]): { text: string; markdown: boolean } {
  return tag.every((n) => n.t === 'text') ? { text: inlineToText(tag), markdown: false } : { text: inlineToMarkdown(tag), markdown: true };
}

/** The tags an edit turns one tag into: none when it was cleared (the tag goes), several when the text now holds commas. */
export function tagsFromEdit(raw: string, markdown: boolean): Inline[][] {
  return splitTags(markdown ? fragmentInline(raw) : [{ t: 'text', v: raw }]);
}

/** Put what an edit produced in the place of the tag at `index`, leaving every other tag exactly as it was. */
export function replaceTag(tags: Inline[][], index: number, replacement: Inline[][]): Inline[][] {
  return [...tags.slice(0, index), ...replacement, ...tags.slice(index + 1)];
}
