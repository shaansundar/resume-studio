/**
 * Deterministic job-match scoring. The model only *extracts* what a job asks for (once); coverage is computed
 * here, locally, so the score is explainable and stable and moves live as you edit.
 */

export interface Requirement {
  /** What the job asks for, in plain words. */
  text: string;
  kind: 'must' | 'nice';
  /** Surface forms that satisfy it: the skill, common spellings, close synonyms. */
  keywords: string[];
}

export interface JobAnalysis {
  title?: string;
  company?: string;
  requirements: Requirement[];
  /** Other terms an ATS may search for. */
  keywords: string[];
}

export interface RequirementResult {
  requirement: Requirement;
  hit: boolean;
  matched: string[];
}

export interface MatchResult {
  /** 0-100, must-haves weigh double. */
  score: number;
  results: RequirementResult[];
  missingKeywords: string[];
  matchedKeywords: string[];
}

/** Lowercase, drop punctuation that varies in spelling (Node.js / NodeJS / node js), keep c++ and c#. */
function compact(s: string): string {
  return s
    .toLowerCase()
    .replace(/c\+\+/g, 'cpp')
    .replace(/c#/g, 'csharp')
    .replace(/\.net\b/g, 'dotnet')
    .replace(/[^a-z0-9]+/g, '');
}

function stem(w: string): string {
  if (w.length < 5) return w;
  return w.replace(/(ing|ed|es|s)$/, '');
}

function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/c\+\+/g, 'cpp')
    .replace(/c#/g, 'csharp')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Does `text` contain `phrase`? Two ways to say yes:
 *  1. the phrase's words appear in order as whole words (stemmed: "mentored" matches "mentoring"), or
 *  2. squashed spellings agree: Node.js, NodeJS and "node js" are one thing. Only for targets of 4+ characters, so a
 *     short term like "Go" can never match "g" + "o".
 */
export function containsPhrase(text: string, phrase: string): boolean {
  const target = compact(phrase);
  if (!target) return false;
  const raw = words(text);

  const pw = words(phrase).map(stem);
  const tw = raw.map(stem);
  outer: for (let i = 0; i <= tw.length - pw.length; i++) {
    for (let j = 0; j < pw.length; j++) if (tw[i + j] !== pw[j]) continue outer;
    return true;
  }

  const maxWindow = target.length >= 4 ? 4 : 1;
  for (let i = 0; i < raw.length; i++) {
    for (let k = 1; k <= maxWindow && i + k <= raw.length; k++) {
      if (compact(raw.slice(i, i + k).join('')) === target) return true;
    }
  }
  return false;
}

export function matchScore(resumeText: string, analysis: Pick<JobAnalysis, 'requirements' | 'keywords'>): MatchResult {
  const results: RequirementResult[] = analysis.requirements.map((requirement) => {
    const terms = requirement.keywords.length ? requirement.keywords : [requirement.text];
    const matched = terms.filter((k) => containsPhrase(resumeText, k));
    return { requirement, hit: matched.length > 0, matched };
  });
  let got = 0;
  let total = 0;
  for (const r of results) {
    const w = r.requirement.kind === 'must' ? 2 : 1;
    total += w;
    if (r.hit) got += w;
  }
  // A keyword a requirement already lists (as a spelling or synonym) is that requirement's business: repeating it
  // would tell someone who wrote "Go" that "Golang" is missing.
  const covered = new Set(analysis.requirements.flatMap((r) => r.keywords.map(compact)));
  const seen = new Set<string>();
  const kw = analysis.keywords
    .map((k) => k.trim())
    .filter((k) => k && !covered.has(compact(k)) && !seen.has(compact(k)) && seen.add(compact(k)));
  const matchedKeywords = kw.filter((k) => containsPhrase(resumeText, k));
  return {
    score: total ? Math.round((got / total) * 100) : 0,
    results,
    matchedKeywords,
    missingKeywords: kw.filter((k) => !matchedKeywords.includes(k)),
  };
}
