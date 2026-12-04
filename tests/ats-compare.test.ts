import { describe, expect, it } from 'vitest';
import { compareTokens, tokenize } from '../src/core/ats/compare';

describe('compareTokens', () => {
  it('passes identical text and ignores bullets/separators', () => {
    const e = tokenize('Jane Doe\nExperience\nAcme Corp — Engineer Jan 2021 – Present');
    const a = tokenize('JANE DOE\n EXPERIENCE\n • Acme Corp Engineer | Jan 2021 Present');
    const d = compareTokens(e, a);
    expect(d.missing).toEqual([]);
    expect(d.extra).toEqual([]);
    expect(d.score).toBe(1);
  });

  it('detects letter-spaced headings as missing + single-letter extras', () => {
    const d = compareTokens(tokenize('Experience Education'), tokenize('E X P E R I E N C E E D U C A T I O N'));
    expect(d.missing).toEqual(['experience', 'education']);
    expect(d.extra.length).toBe(19);
  });

  it('detects reordering', () => {
    const d = compareTokens(tokenize('alpha beta gamma delta'), tokenize('gamma delta alpha beta'));
    expect(d.reordered).toBe(true);
    expect(d.score).toBeLessThan(1);
  });

  it('detects dropped text', () => {
    const d = compareTokens(tokenize('one two three'), tokenize('one three'));
    expect(d.missing).toEqual(['two']);
    expect(d.reordered).toBe(false);
  });

  it('detects doubled text', () => {
    const d = compareTokens(tokenize('name role'), tokenize('name role name'));
    expect(d.extra).toEqual(['name']);
  });
});
