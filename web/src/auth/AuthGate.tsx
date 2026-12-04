import { useEffect, type ReactNode } from 'react';
import { Button } from '../ui';
import { AuthScreen } from './AuthScreen';
import { useAuth } from './store';

/** Local mode passes straight through. Hosted mode shows the app only to a signed-in person. */
export function AuthGate({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status);
  useEffect(() => {
    void useAuth.getState().check();
  }, []);

  if (status === 'ready') return <>{children}</>;
  if (status === 'signed-out') return <AuthScreen />;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-ink3">
      {status === 'failed' ? (
        <>
          <p>Could not reach the server.</p>
          <Button variant="outline" onClick={() => void useAuth.getState().check()}>
            Try again
          </Button>
        </>
      ) : (
        <p>Opening Resume Studio…</p>
      )}
    </div>
  );
}
