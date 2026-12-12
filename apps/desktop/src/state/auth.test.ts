import { beforeEach, expect, it, vi } from 'vitest';
import type { TokenPair } from '@spc/shared';
import { useAuth } from './auth';
import { REFRESH_TOKEN_KEY, secureStore } from '../lib/secure-store';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({
  authApi: { refresh, logout: vi.fn().mockResolvedValue(undefined) },
  ApiRequestError: Error,
  NetworkError: class extends Error {},
}));

beforeEach(() => {
  localStorage.clear();
  refresh.mockReset();
  useAuth.setState({ status: 'signed-in', accessToken: null });
});

it('cannot resurrect the signed-out workspace with a late token refresh', async () => {
  let release!: (tokens: TokenPair) => void;
  const received = new Promise<TokenPair>((resolve) => {
    release = resolve;
  });
  refresh.mockReturnValue(received);
  await secureStore.set(REFRESH_TOKEN_KEY, 'old-refresh');
  const pending = useAuth
    .getState()
    .getAccessToken()
    .catch(() => undefined);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith('old-refresh'));
  await useAuth.getState().logout();
  release({
    refreshToken: 'rotated',
    accessToken: 'new-access',
    user: { id: 'late-user', mustChangePassword: false },
  } as TokenPair);
  await pending;
  expect(useAuth.getState().status).toBe('signed-out');
  expect(useAuth.getState().accessToken).toBeNull();
  expect(await secureStore.get(REFRESH_TOKEN_KEY)).toBeNull();
});
