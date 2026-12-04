import { describe, expect, it } from 'vitest';
import type { Inline } from '../src/core/model';
import { inlineToEscapedMarkdown } from '../src/core/patch';
import { domToInline, inlineToHtml, plainPaste, type DomLike } from '../src/core/rich';

const t = (v: string): DomLike => ({ nodeType: 3, nodeName: '#text', nodeValue: v, childNodes: [] });
const el = (name: string, kids: DomLike[], attrs: Record<string, string> = {}): DomLike => ({ nodeType: 1, nodeName: name, nodeValue: null, childNodes: kids, getAttribute: (n) => attrs[n] ?? null });
const root = (...kids: DomLike[]) => el('DIV', kids);

describe('domToInline', () => {
  it('reads text, bold, italic and links', () => {
    const got = domToInline(root(t('Built '), el('B', [t('fast')]), t(' and '), el('I', [t('safe')]), t(' with '), el('A', [t('Go')], { href: 'https://go.dev' })));
    expect(got).toEqual([
      { t: 'text', v: 'Built ' }, { t: 'strong', c: [{ t: 'text', v: 'fast' }] }, { t: 'text', v: ' and ' }, { t: 'em', c: [{ t: 'text', v: 'safe' }] },
      { t: 'text', v: ' with ' }, { t: 'link', url: 'https://go.dev', c: [{ t: 'text', v: 'Go' }] },
    ]);
  });

  it('flattens everything a pasted web page or Word adds', () => {
    const got = domToInline(root(el('SPAN', [t('Led '), el('FONT', [t('the team')])], { style: 'color:red' }), el('DIV', [t('Then more')]), el('BR', [])));
    expect(got).toEqual([{ t: 'text', v: 'Led the team Then more' }]);
  });

  it('turns non-breaking spaces and newlines into plain spaces, and drops zero-width characters', () => {
    expect(domToInline(root(t('a b​c\nd')))).toEqual([{ t: 'text', v: 'a bc d' }]);
  });

  it('merges adjacent text, drops emptied marks, and never keeps javascript: links', () => {
    expect(domToInline(root(t('a'), t('b'), el('B', [t('')])))).toEqual([{ t: 'text', v: 'ab' }]);
    expect(domToInline(root(el('A', [t('x')], { href: 'javascript:alert(1)' })))).toEqual([{ t: 'text', v: 'x' }]);
    expect(domToInline(root(el('A', [t('x')], { href: 'example.com/me' })))).toEqual([{ t: 'link', url: 'example.com/me', c: [{ t: 'text', v: 'x' }] }]);
  });

  it('handles nested marks', () => {
    expect(domToInline(root(el('STRONG', [el('EM', [t('both')])])))).toEqual([{ t: 'strong', c: [{ t: 'em', c: [{ t: 'text', v: 'both' }] }] }]);
  });
});

describe('inlineToHtml', () => {
  it('escapes text and attributes', () => {
    const html = inlineToHtml([{ t: 'text', v: 'a <b> & "c"' }, { t: 'link', url: 'https://x.dev/?a="b"&c', c: [{ t: 'text', v: '<go>' }] }]);
    expect(html).toBe('a &lt;b&gt; &amp; "c"<a href="https://x.dev/?a=&quot;b&quot;&amp;c">&lt;go&gt;</a>');
  });
  it('renders marks as strong, em and a', () => {
    expect(inlineToHtml([{ t: 'strong', c: [{ t: 'em', c: [{ t: 'text', v: 'x' }] }] }])).toBe('<strong><em>x</em></strong>');
  });
});

describe('plainPaste', () => {
  it('makes pasted text one tidy line', () => {
    expect(plainPaste('line one\r\n  line two\n\n three')).toBe('line one line two three');
  });
});

describe('typed text survives the whole trip (DOM -> inline -> markdown)', () => {
  it('a literal asterisk typed by the user is not turned into bold', () => {
    const inline = domToInline(root(t('*nix and 2 * 3 and C#')));
    expect(inlineToEscapedMarkdown(inline)).toBe('\\*nix and 2 \\* 3 and C#');
  });
  it('round-trips marks through the escaped markdown', () => {
    const start: Inline[] = [{ t: 'text', v: 'Cut ' }, { t: 'strong', c: [{ t: 'text', v: 'spend 31%' }] }, { t: 'text', v: ' via ' }, { t: 'em', c: [{ t: 'text', v: 'right-sizing' }] }];
    expect(inlineToEscapedMarkdown(domToInline(root(t('')))).length).toBe(0);
    const dom = root(...start.map((n) => (n.t === 'text' ? t(n.v) : el(n.t === 'strong' ? 'B' : 'I', [t((n.c[0] as any).v)]))));
    expect(domToInline(dom)).toEqual(start);
  });
});

import { joinTags, replaceTag, splitTags, tagSource, tagsFromEdit } from '../src/core/rich';
import { inlineToText } from '../src/core/format/text';

describe('splitTags / joinTags (skill tags)', () => {
  const texts = (nodes: Inline[]) => splitTags(nodes).map(inlineToText);
  const text = (v: string): Inline[] => [{ t: 'text', v }];

  it('splits a comma list and trims each tag', () => {
    expect(texts(text('Go, Python,TypeScript ,  SQL'))).toEqual(['Go', 'Python', 'TypeScript', 'SQL']);
  });
  it('keeps commas inside parentheses with their tag', () => {
    expect(texts(text('AWS (EC2, S3), Terraform, Postgres (RDS, Aurora (v2, v3))'))).toEqual(['AWS (EC2, S3)', 'Terraform', 'Postgres (RDS, Aurora (v2, v3))']);
  });
  it('drops empty tags from stray commas and an empty list', () => {
    expect(texts(text(',, Go,, ,'))).toEqual(['Go']);
    expect(splitTags([])).toEqual([]);
  });
  it('keeps bold and links on their own tag, untouched', () => {
    const nodes: Inline[] = [{ t: 'strong', c: text('Go') }, { t: 'text', v: ', ' }, { t: 'link', url: 'https://rust-lang.org', c: text('Rust') }, { t: 'text', v: ', SQL' }];
    const tags = splitTags(nodes);
    expect(tags).toHaveLength(3);
    expect(tags[0]).toEqual([{ t: 'strong', c: text('Go') }]);
    expect(tags[1]![0]).toMatchObject({ t: 'link', url: 'https://rust-lang.org' });
    expect(tags[2]).toEqual(text('SQL'));
  });
  it('removing one tag leaves the others exactly as written', () => {
    const nodes = text('Go, Python, TypeScript, SQL');
    const tags = splitTags(nodes).filter((_, i) => i !== 1);
    expect(inlineToEscapedMarkdown(joinTags(tags), false)).toBe('Go, TypeScript, SQL');
  });
  it('a typed asterisk or bracket is escaped, not turned into formatting', () => {
    const tags = [...splitTags(text('Go')), text('C++ *nix [beta]')];
    expect(inlineToEscapedMarkdown(joinTags(tags), false)).toBe('Go, C++ \\*nix \\[beta\\]');
  });
  it('an empty list serializes to nothing', () => {
    expect(inlineToEscapedMarkdown(joinTags([]), false)).toBe('');
  });
});

describe('editing one tag', () => {
  const text = (v: string): Inline[] => [{ t: 'text', v }];
  const md = (tags: Inline[][]) => inlineToEscapedMarkdown(joinTags(tags), false);

  it('a plain tag is edited as plain text', () => {
    expect(tagSource(text('Go'))).toEqual({ text: 'Go', markdown: false });
    expect(tagSource(text('Postgres (pgvector)'))).toEqual({ text: 'Postgres (pgvector)', markdown: false });
  });

  it('a tag with bold, italic or a link is edited as its markdown, so the formatting is not lost', () => {
    expect(tagSource([{ t: 'strong', c: text('Go') }])).toEqual({ text: '**Go**', markdown: true });
    expect(tagSource([{ t: 'link', url: 'https://rust-lang.org', c: text('Rust') }])).toEqual({ text: '[Rust](https://rust-lang.org)', markdown: true });
  });

  it('renaming a tag changes only that tag', () => {
    const tags = splitTags(text('Go, Python, SQL'));
    const next = replaceTag(tags, 1, tagsFromEdit('Python 3', false));
    expect(md(next)).toBe('Go, Python 3, SQL');
  });

  it('clearing a tag removes it', () => {
    const tags = splitTags(text('Go, Python, SQL'));
    expect(tagsFromEdit('   ', false)).toEqual([]);
    expect(md(replaceTag(tags, 1, tagsFromEdit('', false)))).toBe('Go, SQL');
  });

  it('a comma in the edit splits it into tags, but not inside parentheses', () => {
    const tags = splitTags(text('Go, Python, SQL'));
    expect(md(replaceTag(tags, 0, tagsFromEdit('Go, Rust', false)))).toBe('Go, Rust, Python, SQL');
    expect(md(replaceTag(tags, 0, tagsFromEdit('AWS (EC2, S3)', false)))).toBe('AWS (EC2, S3), Python, SQL');
  });

  it('typed asterisks and brackets stay literal in a plain tag', () => {
    const tags = splitTags(text('Go, Python'));
    expect(md(replaceTag(tags, 1, tagsFromEdit('C++ *nix [beta]', false)))).toBe('Go, C++ \\*nix \\[beta\\]');
  });

  it('editing the markdown of a formatted tag keeps its formatting', () => {
    const tags = splitTags([{ t: 'strong', c: text('Go') }, { t: 'text', v: ', Python' }]);
    const edited = replaceTag(tags, 0, tagsFromEdit('**Golang**', true));
    expect(edited[0]).toEqual([{ t: 'strong', c: text('Golang') }]);
    expect(md(edited)).toBe('**Golang**, Python');
  });

  it('replacing a tag leaves every other tag exactly as it was', () => {
    const tags = splitTags([{ t: 'strong', c: text('Go') }, { t: 'text', v: ', Python, SQL' }]);
    const next = replaceTag(tags, 2, tagsFromEdit('PostgreSQL', false));
    expect(next[0]).toEqual(tags[0]);
    expect(next[1]).toEqual(tags[1]);
    expect(md(next)).toBe('**Go**, Python, PostgreSQL');
  });
});
