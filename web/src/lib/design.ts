import { clampDesign } from '@core/design/bounds';
import { DEFAULT_DESIGN, mergeDesignLenient, type Design, type DesignRecord } from '@core/design/schema';
import type { MetaState } from '../editor/state';

export type Json = Record<string, unknown>;

export function getPath(obj: unknown, path: string): any {
  return path.split('.').reduce<any>((o, k) => (o == null ? o : o[k]), obj);
}

/** Immutable set. Removes empty parent objects when `value` is undefined. */
export function setPath(obj: Json, path: string, value: unknown): Json {
  const keys = path.split('.');
  const walk = (o: any, i: number): any => {
    const key = keys[i]!;
    const next = { ...(o ?? {}) };
    if (i === keys.length - 1) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    } else {
      const child = walk(next[key], i + 1);
      if (child && Object.keys(child).length) next[key] = child;
      else delete next[key];
    }
    return next;
  };
  return walk(obj, 0);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The design a resume renders with: chosen design + the user's tweaks, clamped into ATS-safe bounds. */
export function resolveDesign(designs: DesignRecord[], meta: MetaState): { design: Design; base: Design; dropped: string[] } {
  const base = (designs.find((d) => d.id === meta.designId) ?? designs.find((d) => d.id === 'classic'))?.design ?? DEFAULT_DESIGN;
  const { design, dropped } = mergeDesignLenient(base, meta.designOverrides);
  return { design: clampDesign(design).design, base, dropped };
}

/**
 * Set one design value. Only leaves that differ from the base design are stored as overrides, so later edits
 * to the base design still flow through to resumes that merely use it.
 */
export function withDesignValue(meta: MetaState, base: Design, path: string, value: unknown): MetaState {
  const baseValue = getPath(base, path);
  const overrides = setPath(meta.designOverrides, path, same(value, baseValue) ? undefined : value);
  return { ...meta, designOverrides: overrides };
}

export function withElementOverride(meta: MetaState, id: string, key: 'before' | 'after' | 'fontScale', value: number | undefined): MetaState {
  const cur = { ...(meta.elementOverrides[id] ?? {}) };
  if (value === undefined) delete cur[key];
  else cur[key] = value;
  const next = { ...meta.elementOverrides };
  if (Object.keys(cur).length) next[id] = cur;
  else delete next[id];
  return { ...meta, elementOverrides: next };
}

export const metaEquals = (a: MetaState, b: MetaState) => a.designId === b.designId && same(a.designOverrides, b.designOverrides) && same(a.elementOverrides, b.elementOverrides);
