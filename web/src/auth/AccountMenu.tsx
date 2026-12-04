import { ChevronDown, KeyRound, LogOut, Trash2 } from 'lucide-react';
import { Dialog, DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { Button } from '../ui';
import { useAuth } from './store';

const field = 'h-9 w-full rounded-ctl border border-line2 bg-bg px-2.5 text-[13px] outline-none focus:border-accent';
const item = 'press flex cursor-pointer items-center gap-2 rounded-ctl px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-panel2';

function ChangePassword({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) (setCurrent(''), setNext(''), setError(''), setDone(false));
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await useAuth.getState().changePassword(current, next);
      setDone(true);
      setCurrent('');
      setNext('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className="pop fixed top-[18%] left-1/2 z-50 w-[400px] max-w-[92vw] -translate-x-1/2 rounded-card border border-line2 bg-panel p-5 shadow-2xl">
          <Dialog.Title className="font-serif text-[18px] font-medium">Change password</Dialog.Title>
          <Dialog.Description className="mt-1 text-[12.5px] text-ink2">Your other devices are signed out when you change it.</Dialog.Description>
          {done ? (
            <div className="mt-4 space-y-3">
              <p role="status" className="text-[13px]">Password changed.</p>
              <Button variant="primary" onClick={() => close(false)}>
                Done
              </Button>
            </div>
          ) : (
            <form className="mt-4 space-y-3" onSubmit={(e) => void submit(e)}>
              <label className="block space-y-1 text-[12px] font-medium">
                Current password
                <input className={field} type="password" autoComplete="current-password" required autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
              </label>
              <label className="block space-y-1 text-[12px] font-medium">
                New password
                <input className={field} type="password" autoComplete="new-password" required minLength={10} value={next} onChange={(e) => setNext(e.target.value)} />
                <span className="block text-[11.5px] font-normal text-ink3">At least 10 characters.</span>
              </label>
              {error && (
                <p role="alert" className="text-[12.5px] text-err">
                  {error}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" onClick={() => close(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={busy || !current || next.length < 10}>
                  {busy ? 'Saving…' : 'Change password'}
                </Button>
              </div>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DeleteAccount({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) (setPassword(''), setError(''));
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await useAuth.getState().deleteAccount(password); // success reloads the page
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className="pop fixed top-[18%] left-1/2 z-50 w-[420px] max-w-[92vw] -translate-x-1/2 rounded-card border border-line2 bg-panel p-5 shadow-2xl">
          <Dialog.Title className="font-serif text-[18px] font-medium">Delete your account</Dialog.Title>
          <Dialog.Description className="mt-1 text-[12.5px] text-ink2">
            This permanently deletes your account and every resume, version and design in it. It cannot be undone. Export anything you want to keep first.
          </Dialog.Description>
          <form className="mt-4 space-y-3" onSubmit={(e) => void submit(e)}>
            <label className="block space-y-1 text-[12px] font-medium">
              Your password
              <input className={field} type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {error && (
              <p role="alert" className="text-[12.5px] text-err">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy || !password}>
                {busy ? 'Deleting…' : 'Delete everything'}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Shown only in hosted mode, once signed in. */
export function AccountMenu() {
  const mode = useAuth((s) => s.mode);
  const user = useAuth((s) => s.user);
  const [pw, setPw] = useState(false);
  const [del, setDel] = useState(false);
  if (mode !== 'hosted' || !user) return null;
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button className="press flex max-w-[200px] items-center gap-1.5 rounded-ctl px-2 py-1 text-[12.5px] text-ink2 hover:bg-panel2 hover:text-ink" aria-label="Account">
            <span className="truncate">{user.email}</span>
            <ChevronDown size={13} className="shrink-0 text-ink3" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={6} className="pop z-50 w-[230px] rounded-card border border-line2 bg-panel p-1.5 shadow-xl">
            <div className="truncate px-2.5 pt-1 pb-1.5 text-[11.5px] text-ink3">{user.email}</div>
            <DropdownMenu.Item className={item} onSelect={() => setPw(true)}>
              <KeyRound size={14} className="text-ink3" /> Change password…
            </DropdownMenu.Item>
            <DropdownMenu.Item className={item} onSelect={() => void useAuth.getState().signOut()}>
              <LogOut size={14} className="text-ink3" /> Sign out
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-line" />
            <DropdownMenu.Item className={item} onSelect={() => setDel(true)}>
              <Trash2 size={14} className="text-ink3" /> Delete account…
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ChangePassword open={pw} onOpenChange={setPw} />
      <DeleteAccount open={del} onOpenChange={setDel} />
    </>
  );
}
