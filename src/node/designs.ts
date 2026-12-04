import fs from 'node:fs';
import path from 'node:path';
import { DesignSchema, parseDesign, type Design, type DesignRecord } from '../core/design/schema';
import { clampDesign, isAtsSafe, lintDesign, type ClampChange, type Finding } from '../core/design/bounds';
import { BUILTIN_DESIGNS_DIR, resumeHome } from './paths';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;
export const isValidId = (id: string) => ID_RE.test(id);

function readDesign(dir: string, id: string, builtin: boolean): DesignRecord | null {
  const file = path.join(dir, id, 'design.json');
  if (!fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const cssFile = path.join(dir, id, 'style.css');
    if (fs.existsSync(cssFile) && raw.extraCss === undefined) raw.extraCss = fs.readFileSync(cssFile, 'utf8');
    return { id, builtin, design: parseDesign(raw) };
  } catch {
    return null;
  }
}

export function userDesignsDir(): string {
  return path.join(resumeHome(), 'designs');
}

export function listDesigns(): DesignRecord[] {
  const out: DesignRecord[] = [];
  const seen = new Set<string>();
  for (const [dir, builtin] of [[userDesignsDir(), false], [BUILTIN_DESIGNS_DIR, true]] as const) {
    if (!fs.existsSync(dir)) continue;
    for (const id of fs.readdirSync(dir).sort()) {
      if (seen.has(id) || !isValidId(id)) continue;
      const rec = readDesign(dir, id, builtin);
      if (rec) {
        seen.add(id);
        out.push(rec);
      }
    }
  }
  // user designs first, then built-ins
  return out.sort((a, b) => Number(a.builtin) - Number(b.builtin) || a.id.localeCompare(b.id));
}

export function getDesign(id: string): DesignRecord | null {
  if (!isValidId(id)) return null;
  return readDesign(userDesignsDir(), id, false) ?? readDesign(BUILTIN_DESIGNS_DIR, id, true);
}

export function requireDesign(id: string): Design {
  const rec = getDesign(id);
  if (!rec) throw new Error(`Unknown design "${id}". Available: ${listDesigns().map((d) => d.id).join(', ')}`);
  return rec.design;
}

export class DesignError extends Error {
  constructor(public code: 'invalid-id' | 'builtin' | 'invalid' | 'ats-unsafe', message: string, public details?: unknown) {
    super(message);
    this.name = 'DesignError';
  }
}

export interface SavedDesign {
  id: string;
  design: Design;
  findings: Finding[];
  clamped: ClampChange[];
}

/**
 * Validate, clamp to ATS-safe bounds, lint, and write ~/Resumes/designs/<id>/design.json.
 * One path for the REST API, the CLI and the MCP server, so none of them can write an unsafe design.
 */
export function saveUserDesign(id: string, input: unknown): SavedDesign {
  if (!isValidId(id)) throw new DesignError('invalid-id', 'Design ids use lowercase letters, numbers and dashes (max 49 characters).');
  if (fs.existsSync(path.join(BUILTIN_DESIGNS_DIR, id))) throw new DesignError('builtin', 'Built-in designs are read-only. Save under a new id.');
  const parsed = DesignSchema.safeParse(input);
  if (!parsed.success) throw new DesignError('invalid', parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '), parsed.error.issues);
  const { design, changes } = clampDesign(parsed.data);
  const findings = lintDesign(design);
  if (!isAtsSafe(findings)) throw new DesignError('ats-unsafe', findings.filter((f) => f.severity === 'error').map((f) => f.message).join(' '), findings);
  const dir = path.join(userDesignsDir(), id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'design.json'), JSON.stringify(design, null, 2));
  return { id, design, findings, clamped: changes };
}
