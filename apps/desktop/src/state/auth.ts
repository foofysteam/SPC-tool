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

let refreshInFlight: Promise<TokenPair> | null = null;

export const useAuth = create<AuthState>((set, get) => {
  const apply = async (pair: TokenPair) => {
    await secureStore.set(REFRESH_TOKEN_KEY, pair.refreshToken);
    set({
      user: pair.user,
      accessToken: pair.accessToken,
      status: pair.user.mustChangePassword ? 'password-change' : 'signed-in',
      error: null,
    });
  };

  const clear = async (error: string | null = null) => {
    await secureStore.remove(REFRESH_TOKEN_KEY);
    set({ user: null, accessToken: null, status: 'signed-out', error });
  };

  const refresh = async (): Promise<TokenPair> => {
    // Single-flight: concurrent refreshes would replay a rotated token and kill the session.
    refreshInFlight ??= (async () => {
      const stored = await secureStore.get(REFRESH_TOKEN_KEY);
      if (!stored) throw new ApiRequestError(401, 'unauthorized', 'Not signed in');
      const pair = await authApi.refresh(stored);
      await apply(pair);
      return pair;
    })().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  };

  return {
    status: 'loading',
    user: null,
    accessToken: null,
    error: null,

    async bootstrap() {
      const stored = await secureStore.get(REFRESH_TOKEN_KEY);
      if (!stored) return set({ status: 'signed-out' });
      try {
        await refresh();
      } catch (e) {
        if (e instanceof NetworkError) {
          // Offline-grace entitlements are not implemented yet: require a live check.
          set({ status: 'signed-out', error: e.message });
        } else {
          await clear(e instanceof ApiRequestError ? e.message : null);
        }
      }
    },

    async login(email, password) {
      try {
        await apply(await authApi.login(email, password));
      } catch (e) {
        set({ error: e instanceof Error ? e.message : 'Sign-in failed' });
        throw e;
      }
    },

    async changePassword(currentPassword, newPassword) {
      await get().authed((token) => authApi.changePassword(token, currentPassword, newPassword));
      const user = get().user;
      if (user) set({ user: { ...user, mustChangePassword: false }, status: 'signed-in' });
    },

    async logout() {
      const stored = await secureStore.get(REFRESH_TOKEN_KEY);
      if (stored) await authApi.logout(stored).catch(() => undefined);
      await clear();
    },

    async getAccessToken() {
      const token = get().accessToken;
      if (token) return token;
      return (await refresh()).accessToken;
    },

    async authed(fn) {
      try {
        return await fn(await get().getAccessToken());
      } catch (e) {
        if (!(e instanceof ApiRequestError) || e.status !== 401) throw e;
        set({ accessToken: null });
        try {
          return await fn((await refresh()).accessToken);
        } catch (e2) {
          if (e2 instanceof ApiRequestError && (e2.status === 401 || e2.status === 403)) {
            await clear('Your session has ended. Please sign in again.');
          }
          throw e2;
        }
      }
    },
  };
});
