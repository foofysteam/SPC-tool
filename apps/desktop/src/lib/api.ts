import type { ApiErrorBody, ProjectDto, TokenPair } from '@spc/shared';
import { API_URL } from './config';
import { getDeviceId, getDeviceName } from './device';

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export class NetworkError extends Error {
  constructor() {
    super('Cannot reach the SpaceCrafter server. Check your connection.');
    this.name = 'NetworkError';
  }
}

async function request<T>(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new NetworkError();
  }
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => null)) as (ApiErrorBody & T) | null;
  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      json?.error?.code ?? 'error',
      json?.error?.message ?? res.statusText,
    );
  }
  return json as T;
}

export const authApi = {
  login: (email: string, password: string) =>
    request<TokenPair>('POST', '/v1/auth/login', {
      body: { email, password, deviceId: getDeviceId(), deviceName: getDeviceName() },
    }),
  refresh: (refreshToken: string) =>
    request<TokenPair>('POST', '/v1/auth/refresh', {
      body: { refreshToken, deviceId: getDeviceId() },
    }),
  logout: (refreshToken: string) =>
    request<void>('POST', '/v1/auth/logout', { body: { refreshToken } }),
  changePassword: (token: string, currentPassword: string, newPassword: string) =>
    request<void>('POST', '/v1/auth/change-password', {
      token,
      body: { currentPassword, newPassword },
    }),
};

export const projectsApi = {
  list: (token: string) => request<{ projects: ProjectDto[] }>('GET', '/v1/projects', { token }),
};
