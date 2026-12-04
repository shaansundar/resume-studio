import { describe, expect, it } from 'vitest';
import { paginate, type Measured } from '../src/core/render/paginate';

const item = (h: number, gap = 0, keepNext = false): Measured => ({ h, gap, keepNext });

describe('paginate', () => {
  it('fits everything on one page when it fits', () => {
    expect(paginate([item(100), item(100, 10), item(100, 10)], () => 400)).toEqual([[0, 1, 2]]);
  });

  it('breaks between items and drops the gap at the top of a page', () => {
    // page 400: 150 + (10+150) = 310; next needs 10+150 = 160 -> overflow
    const pages = paginate([item(150), item(150, 10), item(150, 10), item(150, 10)], () => 400);
    expect(pages).toEqual([[0, 1], [2, 3]]);
  });

  it('keeps a keepNext chain together (heading never stranded)', () => {
    const items = [item(300), item(30, 20, true), item(60, 6), item(60, 6)];
    const pages = paginate(items, () => 400);
    // heading(30)+first line(60) needs 20+30+6+60=116, only 100 left -> both move to page 2
    expect(pages).toEqual([[0], [1, 2, 3]]);
  });

  it('handles a chain taller than a page by splitting it', () => {
    const items = [item(250, 0, true), item(250, 5, true), item(250, 5)];
    const pages = paginate(items, () => 400);
    expect(pages.flat()).toEqual([0, 1, 2]);
    expect(pages.length).toBe(3);
  });

  it('places an over-tall atom on its own page instead of looping', () => {
    const pages = paginate([item(100), item(900, 10), item(50, 10)], () => 400);
    expect(pages.flat()).toEqual([0, 1, 2]);
  });

  it('honours a smaller capacity on later pages (running header)', () => {
    const items = Array.from({ length: 6 }, (_, i) => item(100, i ? 0 : 0));
    const pages = paginate(items, (p) => (p === 0 ? 400 : 300));
    expect(pages).toEqual([[0, 1, 2, 3], [4, 5]]);
  });

  it('returns one empty page for no items', () => {
    expect(paginate([], () => 400)).toEqual([[]]);
  });
});
