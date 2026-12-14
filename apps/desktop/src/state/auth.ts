import { create } from 'zustand';
import type { PublicUser, TokenPair } from '@spc/shared';
import { ApiRequestError, authApi, NetworkError } from '../lib/api';
import { REFRESH_TOKEN_KEY, secureStore } from '../lib/secure-store';

type Status = 'loading' | 'signed-out' | 'password-change' | 'signed-in';

interface AuthState {
  status: Status;
  user: PublicUser | null;
  accessToken: string | null;
  error: string | null;
  bootstrap: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Returns a usable access token, refreshing (and rotating) the refresh token if needed. */
  getAccessToken: () => Promise<string>;
  /** Runs an authenticated call, transparently refreshing once on 401. */
  authed: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
}

export const useAuth = create<AuthState>((set, get) => {
  let epoch = 0;
  let writes = Promise.resolve();
  let refreshInFlight: { epoch: number; promise: Promise<TokenPair> } | undefined;
  const serialize = (operation: () => Promise<void>) => {
    const write = writes.then(operation);
    writes = write.catch(() => undefined);
    return write;
  };
  const expired = () => new ApiRequestError(401, 'unauthorized', 'Not signed in');

  const apply = async (pair: TokenPair, expected: number) => {
    await serialize(async () => {
      if (epoch === expected) await secureStore.set(REFRESH_TOKEN_KEY, pair.refreshToken);
    });
    if (epoch !== expected) {
      // A late rotation may have invalidated the token logout initially read.
      void authApi.logout(pair.refreshToken).catch(() => undefined);
      throw expired();
    }
    set({
      user: pair.user,
      accessToken: pair.accessToken,
      status: pair.user.mustChangePassword ? 'password-change' : 'signed-in',
      error: null,
    });
  };

  const clear = async (error: string | null = null) => {
    const cleared = ++epoch;
    set({ user: null, accessToken: null, status: 'signed-out', error });
    try {
      await serialize(() => secureStore.remove(REFRESH_TOKEN_KEY));
    } catch {
      if (epoch === cleared)
        set({ error: 'Couldn’t remove the saved sign-in. Check your system keychain.' });
    }
  };

  const refresh = async (): Promise<TokenPair> => {
    // Single-flight: concurrent refreshes would replay a rotated token and kill the session.
    const expected = epoch;
    if (refreshInFlight?.epoch === expected) return refreshInFlight.promise;
    const promise = (async () => {
      await writes;
      if (epoch !== expected) throw expired();
      const stored = await secureStore.get(REFRESH_TOKEN_KEY);
      if (!stored || epoch !== expected) throw expired();
      const pair = await authApi.refresh(stored);
      await apply(pair, expected);
      return pair;
    })().finally(() => {
      if (refreshInFlight?.promise === promise) refreshInFlight = undefined;
    });
    refreshInFlight = { epoch: expected, promise };
    return promise;
  };

  return {
    status: 'loading',
    user: null,
    accessToken: null,
    error: null,

    async bootstrap() {
      const expected = epoch;
      let stored: string | null;
      try {
        stored = await secureStore.get(REFRESH_TOKEN_KEY);
      } catch {
        if (epoch === expected)
          set({
            status: 'signed-out',
            error: 'Couldn’t read the saved sign-in. Check your system keychain.',
          });
        return;
      }
      if (epoch !== expected) return;
      if (!stored) return set({ status: 'signed-out' });
      try {
        await refresh();
      } catch (e) {
        if (epoch !== expected) return;
        if (e instanceof NetworkError) {
          // Offline-grace entitlements are not implemented yet: require a live check.
          set({ status: 'signed-out', error: e.message });
        } else {
          await clear(e instanceof ApiRequestError ? e.message : null);
        }
      }
    },

    async login(email, password) {
      const expected = ++epoch;
      try {
        await apply(await authApi.login(email, password), expected);
      } catch (e) {
        if (epoch === expected) set({ error: e instanceof Error ? e.message : 'Sign-in failed' });
        throw e;
      }
    },

    async changePassword(currentPassword, newPassword) {
      const expected = epoch;
      await get().authed((token) => authApi.changePassword(token, currentPassword, newPassword));
      const user = get().user;
      if (user && epoch === expected)
        set({ user: { ...user, mustChangePassword: false }, status: 'signed-in' });
    },

    async logout() {
      const stored = writes.then(() => secureStore.get(REFRESH_TOKEN_KEY)).catch(() => null);
      await clear();
      const token = await stored;
      if (token) await authApi.logout(token).catch(() => undefined);
    },

    async getAccessToken() {
      const token = get().accessToken;
      if (token) return token;
      return (await refresh()).accessToken;
    },

    async authed(fn) {
      const expected = epoch;
      try {
        const token = await get().getAccessToken();
        if (epoch !== expected) throw expired();
        const result = await fn(token);
        if (epoch !== expected) throw expired();
        return result;
      } catch (e) {
        if (epoch !== expected || !(e instanceof ApiRequestError) || e.status !== 401) throw e;
        set({ accessToken: null });
        try {
          const pair = await refresh();
          if (epoch !== expected) throw expired();
          const result = await fn(pair.accessToken);
          if (epoch !== expected) throw expired();
          return result;
        } catch (e2) {
          if (
            epoch === expected &&
            e2 instanceof ApiRequestError &&
            (e2.status === 401 || e2.status === 403)
          ) {
            await clear('Your session has ended. Please sign in again.');
          }
          throw e2;
        }
      }
    },
  };
});
