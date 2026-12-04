import { diffWordsWithSpace } from 'diff';
import { AlertTriangle, Check, X } from 'lucide-react';
import { useMemo } from 'react';
import { Button, cx } from '../ui';
import type { HunkView, Message } from './store';
import { useAi } from './store';

/** One suggested change: a word-level diff you can accept or dismiss on its own. */
export function Diff({ before, after, anchor }: { before: string; after: string; anchor?: string }) {
  const parts = useMemo(() => (before ? diffWordsWithSpace(before, after) : [{ value: after, added: true, removed: false }]), [before, after]);
  return (
    <div className="rounded-ctl border border-line bg-bg px-2.5 py-2 text-[12.5px] leading-[1.55] break-words whitespace-pre-wrap" data-testid="diff">
      {anchor && <div className="mb-1 truncate text-ink3">{anchor}</div>}
      {parts.map((p, i) =>
        p.added ? (
          <ins key={i} className="rounded-[3px] bg-ok/22 px-[1px] text-ink no-underline">
            {p.value}
          </ins>
        ) : p.removed ? (
          <del key={i} className="mr-[3px] rounded-[3px] bg-err/12 px-[1px] text-ink3 decoration-err/60">
            {p.value}
          </del>
        ) : (
          <span key={i}>{p.value}</span>
        ),
      )}
    </div>
  );
}

const STATUS: Record<Exclude<HunkView['status'], 'pending'>, string> = { accepted: 'Applied', rejected: 'Dismissed', stale: 'Out of date: ask again' };

export function HunkCard({ messageId, hunk, compact }: { messageId: string; hunk: HunkView; compact?: boolean }) {
  const accept = useAi((s) => s.acceptHunks);
  const reject = useAi((s) => s.rejectHunks);
  return (
    <div className={cx('space-y-1.5', hunk.status !== 'pending' && 'opacity-60')}>
      <Diff before={hunk.before} after={hunk.after} anchor={hunk.anchor} />
      {hunk.warning && (
        <p className="flex items-start gap-1.5 text-[12px] text-warn">
          <AlertTriangle size={13} className="mt-[2px] shrink-0" />
          {hunk.warning}
        </p>
      )}
      {hunk.status === 'pending' ? (
        <div className="flex gap-1.5">
          <Button size="sm" variant="primary" onClick={() => void accept(messageId, [hunk.id])}>
            <Check size={13} /> {compact ? 'Accept' : 'Accept'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => reject(messageId, [hunk.id])}>
            <X size={13} /> Dismiss
          </Button>
        </div>
      ) : (
        <p className="text-[11.5px] text-ink3">{STATUS[hunk.status]}</p>
      )}
    </div>
  );
}

/** The model's reply plus its suggested changes. Used in the chat and in the inline popover. */
export function ProposalView({ message, compact }: { message: Message; compact?: boolean }) {
  const accept = useAi((s) => s.acceptHunks);
  const reject = useAi((s) => s.rejectHunks);
  const p = message.proposal;
  const pending = p?.hunks.filter((h) => h.status === 'pending') ?? [];
  return (
    <div className="space-y-2.5">
      {message.text && !compact && <p className="text-[13px] leading-[1.5] whitespace-pre-wrap">{message.text}</p>}
      {p?.hunks.map((h) => <HunkCard key={h.id} messageId={message.id} hunk={h} compact={compact} />)}
      {pending.length > 1 && (
        <div className="flex gap-1.5 border-t border-line pt-2">
          <Button size="sm" variant="primary" onClick={() => void accept(message.id, pending.map((h) => h.id))}>
            Accept all {pending.length}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => reject(message.id, pending.map((h) => h.id))}>
            Dismiss all
          </Button>
        </div>
      )}
      {p && p.dropped.length > 0 && <p className="text-[11.5px] text-ink3">{p.dropped.join(' ')}</p>}
    </div>
  );
}
