/** Dev helper: render every built-in design and compose one contact-sheet PNG (via Chrome). */
import fs from 'node:fs';
import path from 'node:path';
import { parseResume } from '../src/core/format/parse';
import { parseDesign } from '../src/core/design/schema';
import { SAMPLE_CV_MD, SAMPLE_RESUME_MD } from '../src/core/samples';
import { renderWithChrome } from '../src/node/render';
import { closeBrowser, getBrowser } from '../src/node/chrome';

const out = process.argv[2] ?? '.';
const which = process.argv[3] ?? 'resume';
const ids = fs.readdirSync('designs').filter((d) => fs.existsSync(`designs/${d}/design.json`)).sort();
const doc = parseResume(which === 'cv' ? SAMPLE_CV_MD : SAMPLE_RESUME_MD);
const tiles: string[] = [];
for (const id of ids) {
  const design = parseDesign(JSON.parse(fs.readFileSync(`designs/${id}/design.json`, 'utf8')));
  const r = await renderWithChrome({ doc, design }, { png: { scale: 1 } });
  console.log(`${id}: ${r.pageCount} page(s)`);
  tiles.push(`<figure><img src="data:image/png;base64,${r.png![0]!.toString('base64')}"><figcaption>${id} (${r.pageCount}p)</figcaption></figure>`);
}
const html = `<style>body{margin:0;background:#d8d4cc;font:14px sans-serif}.g{display:grid;grid-template-columns:repeat(3,auto);gap:16px;padding:16px;width:max-content}figure{margin:0}img{display:block;width:560px;box-shadow:0 2px 8px #0003}figcaption{padding:4px 0}</style><div class=g>${tiles.join('')}</div>`;
const page = await (await getBrowser()).newPage();
await page.setViewport({ width: 1780, height: 1500 });
await page.setContent(html);
fs.mkdirSync(out, { recursive: true });
await page.screenshot({ path: path.join(out, `sheet-${which}.png`), fullPage: true });
await closeBrowser();
