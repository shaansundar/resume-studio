import type { Inline } from '../model';

export function inlineToText(nodes: Inline[] | undefined): string {
  if (!nodes) return '';
  let out = '';
  for (const n of nodes) {
    if (n.t === 'text') out += n.v;
    else out += inlineToText(n.c);
  }
  return out;
}

export function inlineToMarkdown(nodes: Inline[] | undefined): string {
  if (!nodes) return '';
  let out = '';
  for (const n of nodes) {
    if (n.t === 'text') out += n.v;
    else if (n.t === 'strong') out += `**${inlineToMarkdown(n.c)}**`;
    else if (n.t === 'em') out += `*${inlineToMarkdown(n.c)}*`;
    else out += `[${inlineToMarkdown(n.c)}](${n.url})`;
  }
  return out;
}

export function slugify(s: string): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item'
  );
}

export const DATE_RE =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b|\b(?:19|20)\d{2}\b|\b(?:present|current|now|ongoing)\b/i;

export function looksLikeDate(s: string): boolean {
  return DATE_RE.test(s);
}
