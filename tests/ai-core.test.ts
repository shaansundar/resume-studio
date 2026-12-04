import { describe, expect, it } from 'vitest';
import { unsupportedNumbers } from '../src/core/ai-guard';
import { containsPhrase, matchScore, type Requirement } from '../src/core/match';

describe('containsPhrase', () => {
  it('matches whole words, case-insensitively, with simple stemming', () => {
    expect(containsPhrase('Built distributed systems in Go', 'distributed system')).toBe(true);
    expect(containsPhrase('Mentored engineers', 'mentoring')).toBe(true); // same stem
    expect(containsPhrase('Managed Kubernetes clusters', 'kubernetes')).toBe(true);
  });
  it('does not match inside other words', () => {
    expect(containsPhrase('I like cargo', 'go')).toBe(false);
    expect(containsPhrase('Wrote Java services', 'javascript')).toBe(false);
    expect(containsPhrase('Wrote JavaScript services', 'java')).toBe(false);
  });
  it('treats spelling variants of a technology as the same', () => {
    expect(containsPhrase('Backend in Node.js and Postgres', 'nodejs')).toBe(true);
    expect(containsPhrase('Backend in NodeJS', 'node.js')).toBe(true);
    expect(containsPhrase('Backend in node js', 'Node.js')).toBe(true);
    expect(containsPhrase('Wrote C++ and C# code', 'c++')).toBe(true);
    expect(containsPhrase('Wrote C++ code', 'c#')).toBe(false);
  });
});

describe('matchScore', () => {
  const reqs: Requirement[] = [
    { text: 'Go experience', kind: 'must', keywords: ['Go', 'Golang'] },
    { text: 'Kubernetes', kind: 'must', keywords: ['Kubernetes', 'k8s'] },
    { text: 'Rust', kind: 'nice', keywords: ['Rust'] },
    { text: 'Mentoring', kind: 'nice', keywords: ['mentor', 'mentored'] },
  ];
  const text = 'Senior engineer. Built Go services on Kubernetes and mentored five engineers.';

  it('weighs must-haves double and reports what is missing', () => {
    const r = matchScore(text, { requirements: reqs, keywords: ['Go', 'Terraform'] });
    // got: Go(2) + Kubernetes(2) + Mentoring(1) = 5 of 6
    expect(r.score).toBe(83);
    expect(r.results.filter((x) => !x.hit).map((x) => x.requirement.text)).toEqual(['Rust']);
    expect(r.missingKeywords).toEqual(['Terraform']);
    // "Go" is already one of the first requirement's spellings, so it is not repeated as a loose keyword
    expect(r.matchedKeywords).toEqual([]);
  });

  it('does not repeat a requirement\'s own synonyms as missing keywords, and dedupes spellings', () => {
    const r = matchScore('Built services in Go.', { requirements: reqs, keywords: ['Golang', 'K8s', 'Terraform', 'terraform', 'Terraform ', 'Node.js', 'NodeJS'] });
    expect(r.missingKeywords).toEqual(['Terraform', 'Node.js']);
    expect(r.matchedKeywords).toEqual([]);
  });

  it('is deterministic and moves when the resume changes', () => {
    const a = matchScore(text, { requirements: reqs, keywords: [] }).score;
    const b = matchScore(text + ' Wrote Rust tooling.', { requirements: reqs, keywords: [] }).score;
    expect(matchScore(text, { requirements: reqs, keywords: [] }).score).toBe(a);
    expect(b).toBe(100);
    expect(b).toBeGreaterThan(a);
  });

  it('scores zero for an empty requirement list rather than dividing by zero', () => {
    expect(matchScore(text, { requirements: [], keywords: [] }).score).toBe(0);
  });
});

describe('unsupportedNumbers (never invent metrics)', () => {
  const resume = 'Led a team of 6, cut p99 latency from 480 ms to 140 ms and cloud spend by 31%. Processed 12M transactions per day.';

  it('passes numbers that already appear in the resume, in any formatting', () => {
    expect(unsupportedNumbers('Cut cloud spend by 31% (about a third)', [resume])).toEqual([]);
    expect(unsupportedNumbers('Handled 12M transactions daily', [resume])).toEqual([]);
    expect(unsupportedNumbers('Reduced latency to 140 ms', [resume])).toEqual([]);
  });

  it('flags a number the model made up', () => {
    const r = unsupportedNumbers('Cut cloud spend by 45% and served 2M users', [resume]);
    expect(r.map((x) => x.number)).toEqual(['45%', '2M']);
  });

  it('accepts numbers the user supplied in their own request', () => {
    expect(unsupportedNumbers('Grew revenue by 18%', [resume, 'make it say we grew revenue 18%'])).toEqual([]);
  });

  it('ignores placeholders, and trivial single digits', () => {
    expect(unsupportedNumbers('Reduced latency by [X%] across [N] services', [resume])).toEqual([]);
    expect(unsupportedNumbers('Led 3 workstreams', [resume])).toEqual([]);
  });
});
