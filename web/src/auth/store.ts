import { create } from 'zustand';
import { ApiError, authApi, setUnauthorizedHandler } from '../api';

/**
 * Who is using the app. Local mode has no accounts: the page is the only user, and this store stays at
 * `mode: 'local'`. Hosted mode asks the server who the session belongs to and shows the sign-in screen when nobody.
 */
export interface AuthState {
  mode: 'local' | 'hosted';
  /** loading: asking the server. ready: show the app. signed-out: show the sign-in screen. failed: the server could not be reached. */
  status: 'loading' | 'ready' | 'signed-out' | 'failed';
  user: { id: string; email: string } | null;
  /** Shown above the sign-in form (for example when a session ended on its own). */
  notice: string | null;
  check(): Promise<void>;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string, inviteCode: string): Promise<void>;
  signOut(): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  deleteAccount(password: string): Promise<void>;
  sessionEnded(): void;
}

/** Browser keys that belong to one person's data. They are cleared when the account changes, so nothing carries over to the next person. */
const ACCOUNT_KEY = /^rs\.(slug|job\..*)$/;
const OWNER_KEY = 'rs.user';

function forgetAccountKeys() {
  try {
    for (const k of Object.keys(localStorage)) if (ACCOUNT_KEY.test(k)) localStorage.removeItem(k);
  } catch {
    /* storage unavailable: nothing was kept */
  }
}

/** Called once the server has named the signed-in person. A different person from last time starts clean. */
function claimStorage(userId: string) {
  try {
    if (localStorage.getItem(OWNER_KEY) !== userId) {
      forgetAccountKeys();
      localStorage.setItem(OWNER_KEY, userId);
    }
  } catch {
    /* storage unavailable */
  }
}

/** The page's in-memory stores hold the last person's resumes; a reload is the one reliable way to drop all of it. */
const restart = () => window.location.reload();

const errorMessage = (e: unknown) => (e instanceof ApiError ? e.message : 'Could not reach the server. Check your connection and try again.');

export const useAuth = create<AuthState>()((set, get) => ({
  mode: 'local',
  status: 'loading',
  user: null,
  notice: null,

  async check() {
    set({ status: 'loading' });
    try {
      const me = await authApi.me();
      if (me.mode === 'local') return set({ mode: 'local', status: 'ready', user: null });
      if (me.user) {
        claimStorage(me.user.id);
        return set({ mode: 'hosted', status: 'ready', user: me.user, notice: null });
      }
      set({ mode: 'hosted', status: 'signed-out', user: null });
    } catch {
      set({ status: 'failed' });
    }
  },

  async signIn(email, password) {
    try {
      await authApi.signIn({ email, password });
    } catch (e) {
      throw new Error(errorMessage(e));
    }
    restart();
  },

  async signUp(email, password, inviteCode) {
    try {
      await authApi.signUp({ email, password, inviteCode });
    } catch (e) {
      throw new Error(errorMessage(e));
    }
    restart();
  },

  async signOut() {
    await authApi.signOut().catch(() => {}); // the cookie is cleared by the server; if it could not be reached the session is still ended below on its next use
    forgetAccountKeys();
    try {
      localStorage.removeItem(OWNER_KEY);
    } catch {
      /* ignore */
    }
    restart();
  },

  async changePassword(current, next) {
    try {
      await authApi.changePassword({ current, next });
    } catch (e) {
      throw new Error(errorMessage(e));
    }
  },

  async deleteAccount(password) {
    try {
      await authApi.deleteAccount(password);
    } catch (e) {
      throw new Error(errorMessage(e));
    }
    forgetAccountKeys();
    try {
      localStorage.removeItem(OWNER_KEY);
    } catch {
      /* ignore */
    }
    restart();
  },

  sessionEnded() {
    if (get().mode !== 'hosted' || get().status === 'signed-out') return;
    set({ status: 'signed-out', user: null, notice: 'You were signed out. Sign in to carry on.' });
  },
}));

setUnauthorizedHandler(() => useAuth.getState().sessionEnded());

export const isHostedMode = () => useAuth.getState().mode === 'hosted';
