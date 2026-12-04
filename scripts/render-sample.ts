/** Dev helper: render the sample resume with a design JSON (or defaults) to PDF + PNG. */
import fs from 'node:fs';
import path from 'node:path';
import { parseResume } from '../src/core/format/parse';
import { parseDesign } from '../src/core/design/schema';
import { SAMPLE_CV_MD, SAMPLE_RESUME_MD } from '../src/core/samples';
import { renderWithChrome } from '../src/node/render';
import { closeBrowser } from '../src/node/chrome';
import { extractPdfText } from '../src/node/extract';

const [designFile, outDir = '.', which = 'resume'] = process.argv.slice(2);
const design = parseDesign(designFile && designFile !== '-' ? JSON.parse(fs.readFileSync(designFile, 'utf8')) : {});
const doc = parseResume(which === 'cv' ? SAMPLE_CV_MD : SAMPLE_RESUME_MD);
const t = Date.now();
const out = await renderWithChrome({ doc, design }, { pdf: true, png: { scale: 2 } });
console.log(`rendered ${out.pageCount} page(s) in ${Date.now() - t}ms`);
fs.mkdirSync(outDir, { recursive: true });
const base = designFile && designFile !== '-' ? path.basename(designFile, '.json') : 'default';
fs.writeFileSync(path.join(outDir, `${base}.pdf`), out.pdf!);
out.png!.forEach((b, i) => fs.writeFileSync(path.join(outDir, `${base}-p${i + 1}.png`), b));
const text = await extractPdfText(out.pdf!);
console.log(text.pages.map((p, i) => `--- page ${i + 1} (${p.width}x${p.height})\n${p.lines.join('\n')}`).join('\n'));
await closeBrowser();
