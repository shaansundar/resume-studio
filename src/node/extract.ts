import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface TextItem {
  str: string;
  /** PDF points from the left edge of the page. */
  x: number;
  /** PDF points from the top edge of the page. */
  y: number;
  width: number;
  height: number;
}

export interface PdfPageText {
  width: number;
  height: number;
  items: TextItem[];
  /** Lines in content-stream order (the order a parser sees them). */
  lines: string[];
}

export interface PdfText {
  pages: PdfPageText[];
  text: string;
}

/** Extract text the way an ATS-style parser would: content-stream order, no layout reconstruction. */
export async function extractPdfText(data: Uint8Array | Buffer): Promise<PdfText> {
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: true, verbosity: 0 });
  const doc = await task.promise;
  const pages: PdfPageText[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items: TextItem[] = [];
    const lines: string[] = [];
    let line = '';
    let prev: TextItem | null = null;
    for (const it of tc.items as Array<{ str: string; transform: number[]; width: number; height: number }>) {
      if (!it.str) continue;
      const cur: TextItem = { str: it.str, x: it.transform[4]!, y: vp.height - it.transform[5]!, width: it.width, height: it.height || Math.abs(it.transform[3]!) };
      if (it.str.trim()) items.push(cur);
      // Reconstruct lines from geometry, like pdftotext: same baseline = same line; a gap wider than a
      // sliver of the font size is a word space.
      if (prev && Math.abs(cur.y - prev.y) > Math.max(prev.height, cur.height, 1) * 0.5) {
        if (line.trim()) lines.push(line.trim());
        line = '';
      } else if (prev) {
        const gap = cur.x - (prev.x + prev.width);
        if (gap > Math.max(prev.height, 1) * 0.12 && !line.endsWith(' ') && !it.str.startsWith(' ')) line += ' ';
      }
      line += it.str;
      prev = cur;
    }
    if (line.trim()) lines.push(line.trim());
    pages.push({ width: vp.width, height: vp.height, items, lines });
  }
  await task.destroy();
  return { pages, text: pages.map((p) => p.lines.join('\n')).join('\n') };
}
