import { z } from 'zod';

/**
 * Anchored edit operations: the only way the AI (and MCP) change a document.
 * Each op names an exact, unique snippet (`find`) of the *current* text. This is robust to line-number
 * drift, diff-friendly (each op becomes one reviewable hunk), and fails loudly instead of corrupting text.
 */

export const EditOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('replace'), find: z.string().min(1), replace: z.string() }),
  z.object({ op: z.literal('insert_after'), find: z.string().min(1), text: z.string() }),
  z.object({ op: z.literal('insert_before'), find: z.string().min(1), text: z.string() }),
  z.object({ op: z.literal('delete'), find: z.string().min(1) }),
]);
export type EditOp = z.infer<typeof EditOpSchema>;

export interface Hunk {
  /** Index of the op that produced it. */
  index: number;
  /** Replace source[from, to) with `insert`. */
  from: number;
  to: number;
  insert: string;
  op: EditOp['op'];
}

export interface EditError {
  index: number;
  reason: 'not-found' | 'ambiguous' | 'overlap';
  find: string;
  message: string;
}

export interface ResolveResult {
  hunks: Hunk[];
  errors: EditError[];
}

function occurrences(haystack: string, needle: string, limit = 2): number[] {
  const out: number[] = [];
  let i = haystack.indexOf(needle);
  while (i !== -1 && out.length < limit) {
    out.push(i);
    i = haystack.indexOf(needle, i + 1);
  }
  return out;
}

/** Resolve every op against `source` independently (all anchors refer to the same base text). */
export function resolveEdits(source: string, ops: EditOp[]): ResolveResult {
  const hunks: Hunk[] = [];
  const errors: EditError[] = [];
  ops.forEach((op, index) => {
    const at = occurrences(source, op.find);
    const preview = op.find.length > 60 ? `${op.find.slice(0, 57)}...` : op.find;
    if (at.length === 0) {
      errors.push({ index, reason: 'not-found', find: op.find, message: `Edit ${index + 1}: could not find “${preview}” in the document. It may have changed; copy the text exactly.` });
      return;
    }
    if (at.length > 1) {
      errors.push({ index, reason: 'ambiguous', find: op.find, message: `Edit ${index + 1}: “${preview}” appears more than once. Include more surrounding text so it is unique.` });
      return;
    }
    const start = at[0]!;
    const end = start + op.find.length;
    switch (op.op) {
      case 'replace':
        hunks.push({ index, from: start, to: end, insert: op.replace, op: op.op });
        break;
      case 'delete':
        hunks.push({ index, from: start, to: end, insert: '', op: op.op });
        break;
      case 'insert_after':
        hunks.push({ index, from: end, to: end, insert: op.text, op: op.op });
        break;
      case 'insert_before':
        hunks.push({ index, from: start, to: start, insert: op.text, op: op.op });
        break;
    }
  });

  // overlapping hunks cannot both apply
  const sorted = [...hunks].sort((a, b) => a.from - b.from || a.to - b.to);
  const drop = new Set<Hunk>();
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    if (cur.from < prev.to) {
      drop.add(cur);
      errors.push({ index: cur.index, reason: 'overlap', find: ops[cur.index]!.find, message: `Edit ${cur.index + 1} overlaps edit ${prev.index + 1}.` });
    }
  }
  return { hunks: hunks.filter((h) => !drop.has(h)).sort((a, b) => a.from - b.from), errors };
}

export function applyHunks(source: string, hunks: Hunk[]): string {
  let out = '';
  let pos = 0;
  for (const h of [...hunks].sort((a, b) => a.from - b.from)) {
    out += source.slice(pos, h.from) + h.insert;
    pos = h.to;
  }
  return out + source.slice(pos);
}

export interface ApplyResult {
  ok: boolean;
  text: string;
  applied: number;
  errors: EditError[];
}

/** Apply all ops. With `atomic` (default) nothing changes if any op fails. */
export function applyEdits(source: string, ops: EditOp[], opts: { atomic?: boolean } = {}): ApplyResult {
  const { hunks, errors } = resolveEdits(source, ops);
  if (errors.length && (opts.atomic ?? true)) return { ok: false, text: source, applied: 0, errors };
  return { ok: errors.length === 0, text: applyHunks(source, hunks), applied: hunks.length, errors };
}
