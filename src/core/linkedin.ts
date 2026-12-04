// LinkedIn profile links: parsing, and the exact pages the browser reader may open. Isomorphic (no fs, no DOM).
//
// Only the user's own profile pages are ever opened. The list below is also what the server pins in the
// browser guard, so it is deliberately a fixed set of exact URLs and never "anything on linkedin.com":
// LinkedIn has open redirects, and a host allow-list would let page text steer the browser out through one.

export interface LinkedInProfile {
  /** The vanity name from /in/<slug>/. */
  slug: string;
  /** Canonical profile URL: https://www.linkedin.com/in/<slug>/ */
  url: string;
}

/** Sub-pages read after the main profile. Each is a "Show all" page on LinkedIn. */
export const LINKEDIN_DETAIL_PAGES = [
  { key: 'experience', label: 'Experience' },
  { key: 'education', label: 'Education' },
  { key: 'skills', label: 'Skills' },
  { key: 'certifications', label: 'Certifications' },
  { key: 'projects', label: 'Projects' },
] as const;

export interface LinkedInPage {
  url: string;
  label: string;
}

export type LinkedInStepState = 'pending' | 'running' | 'done' | 'skipped';
export interface LinkedInStep {
  label: string;
  state: LinkedInStepState;
}
export interface LinkedInStatus {
  id: string;
  state: 'running' | 'done' | 'error';
  steps: LinkedInStep[];
  /** Characters of profile text read (done only). */
  chars?: number;
  error?: string;
  /** Something the user should know even though it worked (for example, some pages needed a sign-in). */
  warning?: string;
}

// LinkedIn vanity names are 3 to 100 characters; non-Latin names arrive percent-encoded.
const SLUG = /^[A-Za-z0-9_%-]{3,100}$/;
const DECODED_SLUG = /^[\p{L}\p{N}_-]{3,100}$/u;
const HOST = /^(?:www\.|[a-z]{2,3}\.)?linkedin\.com$/i;

/** Accepts a pasted profile link in any common shape and returns the canonical one, or null. */
export function parseLinkedInProfile(input: string): LinkedInProfile | null {
  let s = input.trim();
  if (!s || /\s/.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.port) return null;
  if (!HOST.test(u.hostname)) return null;
  const m = /^\/in\/([^/]+)(?:\/|$)/i.exec(u.pathname);
  if (!m || !SLUG.test(m[1]!)) return null;
  const slug = m[1]!;
  // percent-encoding is only for non-Latin names: whatever it decodes to must still be letters, digits, - or _
  if (!DECODED_SLUG.test(safeDecode(slug))) return null;
  return { slug, url: `https://www.linkedin.com/in/${slug}/` };
}

const IN_TEXT = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)?linkedin\.com\/in\/[^\s<>"'`]+/gi;

/** Finds the first LinkedIn profile link inside a chat message. `raw` is the text as typed, for removing it again. */
export function findLinkedInUrl(text: string): { profile: LinkedInProfile; raw: string } | null {
  for (const m of text.matchAll(IN_TEXT)) {
    const raw = m[0].replace(/[.,;:!?)\]}]+$/, '');
    const profile = parseLinkedInProfile(raw);
    if (profile) return { profile, raw };
  }
  return null;
}

/** The message without the link, tidied. Empty when the link was all the user wrote. */
export function withoutLinkedInUrl(text: string, raw: string): string {
  return text.replace(raw, ' ').replace(/[(\[]\s*[)\]]/g, ' ').replace(/\s+/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();
}

/** The exact pages the reader may open, in reading order. */
export function linkedInPages(profile: LinkedInProfile): LinkedInPage[] {
  return [{ url: profile.url, label: 'Profile' }, ...LINKEDIN_DETAIL_PAGES.map((d) => ({ url: `${profile.url}details/${d.key}/`, label: d.label }))];
}

/** Where a page that was loaded actually ended up. Redirects to a sign-in wall are the common failure. */
export type LandedAs = 'profile' | 'sign-in' | 'other';

export function classifyLanding(finalUrl: string, profile: LinkedInProfile): LandedAs {
  let u: URL;
  try {
    u = new URL(finalUrl);
  } catch {
    return 'other';
  }
  if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return 'other';
  const path = safeDecode(u.pathname).toLowerCase();
  if (/^\/(authwall|login|uas\/|checkpoint\/|signup|m\/login)/.test(path)) return 'sign-in';
  if (path.startsWith(`/in/${safeDecode(profile.slug).toLowerCase()}/`) || path === `/in/${safeDecode(profile.slug).toLowerCase()}`) return 'profile';
  return 'other';
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
