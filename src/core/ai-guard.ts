/**
 * "Never invent metrics" is a prompt rule, and prompts get ignored. This is the check: any number an edit
 * introduces that appears nowhere in the resume, the job description or the user's own words is flagged for review.
 */

const NUM = /(?<![\w.])\$?\d[\d,]*(?:\.\d+)?\s?(?:%|[kKmMbB]\b|x\b|ms\b|\+)?/g;

/** Normalise "1,200", "1200", "$1.2M", "40%" so equal quantities compare equal. */
function key(raw: string): string {
  return raw.replace(/[\s,$]/g, '').toLowerCase();
}

/** Numbers written inside a placeholder like [X%] or [N users] are intentional, not inventions. */
function stripPlaceholders(s: string): string {
  return s.replace(/\[[^\]]*\]/g, ' ');
}

export function numbersIn(text: string): string[] {
  return [...stripPlaceholders(text).matchAll(NUM)].map((m) => m[0].trim()).filter((n) => /\d/.test(n));
}

export interface Unsupported {
  number: string;
  /** The inserted text it appeared in. */
  in: string;
}

/**
 * @param inserted text an edit adds
 * @param sources everything the model was allowed to take facts from
 */
export function unsupportedNumbers(inserted: string, sources: string[]): Unsupported[] {
  const known = new Set(sources.flatMap((s) => numbersIn(s).map(key)));
  // a bare "5" can legitimately come from "five" etc.; only flag numbers with 2+ digits, a unit, or a decimal
  const significant = (n: string) => /\d{2,}|%|\.\d|[kmb]$|x$|ms$|\+$/i.test(n.replace(/[\s,$]/g, ''));
  const out: Unsupported[] = [];
  const seen = new Set<string>();
  for (const n of numbersIn(inserted)) {
    const k = key(n);
    if (known.has(k) || seen.has(k) || !significant(n)) continue;
    // "31" is supported by "31%" in the sources, and vice versa
    const bare = k.replace(/[%kmbx+]|ms$/g, '');
    if ([...known].some((s) => s.replace(/[%kmbx+]|ms$/g, '') === bare && bare.length >= 2)) continue;
    seen.add(k);
    out.push({ number: n, in: inserted });
  }
  return out;
}
