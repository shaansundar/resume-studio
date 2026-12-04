import { X } from 'lucide-react';
import { startBlankInterview } from './ai/flows';
import { useStore } from './store';
import { Button, Tip } from './ui';
import { useUi } from './ui-state';

/** Shown only on the sample resume the app creates on first launch, until dismissed. */
export function WelcomeStrip() {
  const isSample = useStore((s) => s.resumes.find((r) => r.slug === s.slug)?.title.endsWith('(sample)') ?? false);
  const dismissed = useUi((s) => s.welcomeDismissed);
  if (!isSample || dismissed) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line bg-accent-soft px-3 py-2 text-[12.5px] text-ink" role="region" aria-label="Getting started">
      <span className="min-w-0 flex-1 leading-snug">This is a sample, so you can look around. Make it yours:</span>
      <Button size="sm" variant="outline" onClick={() => useUi.getState().set({ importOpen: true })}>
        Import my resume
      </Button>
      <Button size="sm" variant="outline" onClick={() => void startBlankInterview()}>
        Interview me
      </Button>
      <Tip label="Dismiss">
        <Button size="icon" variant="ghost" className="size-6" aria-label="Dismiss" onClick={() => useUi.getState().set({ welcomeDismissed: true })}>
          <X size={13} />
        </Button>
      </Tip>
    </div>
  );
}
