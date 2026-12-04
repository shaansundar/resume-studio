/**
 * Pure pagination: given measured heights, pack atoms into pages.
 * No DOM here, so it is unit-testable in Node. measure.ts supplies heights from a real layout.
 */

export interface Measured {
  /** Rendered height in px. */
  h: number;
  /** Gap above in px (ignored at the top of a page). */
  gap: number;
  /** Keep with the next item. */
  keepNext: boolean;
}

const EPS = 0.05;

/**
 * @param capacity height available to content on page `i` (0-based), in px.
 * @returns pages as arrays of item indices.
 */
export function paginate(items: Measured[], capacity: (pageIndex: number) => number): number[][] {
  const pages: number[][] = [[]];
  let used = 0;
  const cur = () => pages[pages.length - 1]!;
  const cap = () => capacity(pages.length - 1);
  const newPage = () => {
    pages.push([]);
    used = 0;
  };
  /** Height an item adds to the current page. */
  const cost = (i: number) => (cur().length === 0 ? 0 : items[i]!.gap) + items[i]!.h;

  let i = 0;
  while (i < items.length) {
    // chain = i..j, joined by keepNext
    let j = i;
    while (j < items.length - 1 && items[j]!.keepNext) j++;

    let chainCost = 0;
    for (let k = i; k <= j; k++) chainCost += (k === i ? (cur().length === 0 ? 0 : items[k]!.gap) : items[k]!.gap) + items[k]!.h;

    if (used + chainCost <= cap() + EPS) {
      for (let k = i; k <= j; k++) {
        used += cost(k);
        cur().push(k);
      }
      i = j + 1;
      continue;
    }

    if (cur().length > 0) {
      newPage();
      // retry the same chain on a fresh page (fall through to the fit test again)
      let fresh = 0;
      for (let k = i; k <= j; k++) fresh += (k === i ? 0 : items[k]!.gap) + items[k]!.h;
      if (fresh <= cap() + EPS) {
        for (let k = i; k <= j; k++) {
          used += cost(k);
          cur().push(k);
        }
        i = j + 1;
        continue;
      }
    }

    // The chain is taller than a whole page: place it item by item, ignoring keepNext.
    for (let k = i; k <= j; k++) {
      if (cur().length > 0 && used + cost(k) > cap() + EPS) newPage();
      used += cost(k);
      cur().push(k);
    }
    i = j + 1;
  }

  if (pages.length > 1 && pages[pages.length - 1]!.length === 0) pages.pop();
  return pages;
}
