import type { FsEvent } from '../node/watch';

/** Local mode has one user; its listeners live under this key. */
export const LOCAL_KEY = 'local';

export type Listener = (e: FsEvent) => void;

/**
 * Live-update fan-out. Hosted mode keeps one listener set per user, so an event for one person's
 * resume can never reach another person's stream.
 */
export class EventHub {
  private subs = new Map<string, Set<Listener>>();

  subscribe(key: string, fn: Listener): () => void {
    let set = this.subs.get(key);
    if (!set) this.subs.set(key, (set = new Set()));
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (!set!.size) this.subs.delete(key);
    };
  }

  publish(key: string, e: FsEvent): void {
    for (const fn of this.subs.get(key) ?? []) {
      try {
        fn(e);
      } catch {
        /* a dead stream must not stop the others */
      }
    }
  }

  count(key: string): number {
    return this.subs.get(key)?.size ?? 0;
  }
}
