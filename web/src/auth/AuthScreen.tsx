import { useState } from 'react';
import { Button, Segmented } from '../ui';
import { useAuth } from './store';

const field = 'h-9 w-full rounded-ctl border border-line2 bg-bg px-2.5 text-[13px] outline-none focus:border-accent';

/** Sign in or create an account (an invite code is needed to create one). */
export function AuthScreen() {
  const notice = useAuth((s) => s.notice);
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const signingUp = mode === 'up';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { signIn, signUp } = useAuth.getState();
      await (signingUp ? signUp(email, password, invite) : signIn(email, password)); // success reloads the page
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="flex h-full items-center justify-center overflow-y-auto bg-bg px-4 py-10">
      <div className="w-[380px] max-w-full">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="flex size-8 items-center justify-center rounded-md bg-accent font-serif text-[17px] font-semibold text-accent-ink" aria-hidden>
            R
          </div>
          <h1 className="font-serif text-[22px] font-medium">Resume Studio</h1>
        </div>

        <div className="rounded-card border border-line2 bg-panel p-5 shadow-sm">
          <Segmented<'in' | 'up'>
            label="Sign in or create an account"
            value={mode}
            onChange={(m) => (setMode(m), setError(''))}
            options={[
              { value: 'in', label: 'Sign in' },
              { value: 'up', label: 'Create account' },
            ]}
          />

          {notice && !error && <p className="mt-4 text-[12.5px] text-ink2">{notice}</p>}

          <form className="mt-4 space-y-3.5" onSubmit={(e) => void submit(e)}>
            <label className="block space-y-1 text-[12px] font-medium">
              Email
              <input className={field} type="email" name="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label className="block space-y-1 text-[12px] font-medium">
              Password
              <input className={field} type="password" name="password" autoComplete={signingUp ? 'new-password' : 'current-password'} required minLength={signingUp ? 10 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
              {signingUp && <span className="block text-[11.5px] font-normal text-ink3">At least 10 characters.</span>}
            </label>
            {signingUp && (
              <label className="block space-y-1 text-[12px] font-medium">
                Invite code
                <input className={field} type="text" name="invite" autoComplete="off" autoCapitalize="off" spellCheck={false} required value={invite} onChange={(e) => setInvite(e.target.value)} />
                <span className="block text-[11.5px] font-normal text-ink3">Whoever invited you has it.</span>
              </label>
            )}
            {error && (
              <p role="alert" className="text-[12.5px] text-err">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" className="w-full" disabled={busy || !email || !password || (signingUp && !invite)}>
              {busy ? 'One moment…' : signingUp ? 'Create account' : 'Sign in'}
            </Button>
          </form>
        </div>

        <p className="mt-4 text-[11.5px] leading-relaxed text-ink3">
          Your resumes are private to your account. When you use the AI, the text of your request and your resume is sent to OpenCode and the model you choose to write the answer.
          {signingUp && ' There is no password reset by email yet: if you forget yours, ask whoever runs this site.'}
        </p>
      </div>
    </main>
  );
}
