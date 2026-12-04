import { describe, expect, it } from 'vitest';
import { applyEdits, resolveEdits, applyHunks } from '../src/core/edits';

const SRC = '- Worked on the backend\n- Helped fix bugs\n- Shipped the thing\n';

describe('anchored edits', () => {
  it('replaces an exact unique snippet', () => {
    const r = applyEdits(SRC, [{ op: 'replace', find: 'Worked on the backend', replace: 'Built the backend' }]);
    expect(r.ok).toBe(true);
    expect(r.text).toBe('- Built the backend\n- Helped fix bugs\n- Shipped the thing\n');
  });

  it('supports insert_after, insert_before and delete', () => {
    const r = applyEdits(SRC, [
      { op: 'insert_after', find: '- Shipped the thing', text: '\n- Added a bullet' },
      { op: 'insert_before', find: '- Worked', text: '- First\n' },
      { op: 'delete', find: '- Helped fix bugs\n' },
    ]);
    expect(r.text).toBe('- First\n- Worked on the backend\n- Shipped the thing\n- Added a bullet\n');
  });

  it('rejects a missing anchor, with a message the model can act on', () => {
    const r = applyEdits(SRC, [{ op: 'replace', find: 'Not in the document', replace: 'x' }]);
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.reason).toBe('not-found');
    expect(r.errors[0]!.message).toMatch(/could not find/);
    expect(r.text).toBe(SRC);
  });

  it('rejects an ambiguous anchor', () => {
    const r = applyEdits('a b a', [{ op: 'replace', find: 'a', replace: 'z' }]);
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.reason).toBe('ambiguous');
  });

  it('is atomic by default and partial on request', () => {
    const ops = [
      { op: 'replace', find: 'Helped fix bugs', replace: 'Fixed 40 bugs' },
      { op: 'replace', find: 'nope', replace: 'x' },
    ] as const;
    expect(applyEdits(SRC, [...ops]).text).toBe(SRC);
    const partial = applyEdits(SRC, [...ops], { atomic: false });
    expect(partial.text).toContain('Fixed 40 bugs');
    expect(partial.applied).toBe(1);
  });

  it('flags overlapping edits', () => {
    const { hunks, errors } = resolveEdits('abcdef', [
      { op: 'replace', find: 'abcd', replace: 'X' },
      { op: 'replace', find: 'cdef', replace: 'Y' },
    ]);
    expect(hunks).toHaveLength(1);
    expect(errors[0]!.reason).toBe('overlap');
  });

  it('applies a subset of hunks (per-hunk accept/reject in the diff UI)', () => {
    const { hunks } = resolveEdits(SRC, [
      { op: 'replace', find: 'Worked on', replace: 'Built' },
      { op: 'replace', find: 'Helped fix', replace: 'Fixed' },
    ]);
    expect(applyHunks(SRC, [hunks[1]!])).toBe('- Worked on the backend\n- Fixed bugs\n- Shipped the thing\n');
  });
});
