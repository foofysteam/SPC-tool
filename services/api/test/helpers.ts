import type { FastifyInstance } from 'fastify';
import type { PublicUser, TokenPair } from '@spc/shared';
import { buildApp } from '../src/app';
import type { ComputeClient } from '../src/compute-client';
import { ensureBootstrapAdmin } from '../src/bootstrap';
import { loadConfig, type Config } from '../src/config';
import { createDb, type DbHandle } from '../src/db';

export const ADMIN_EMAIL = 'akshay@example.test';
export const ADMIN_PASSWORD = 'bootstrap-admin-pass-1';

export interface TestEnv {
  app: FastifyInstance;
  handle: DbHandle;
  config: Config;
  close: () => Promise<void>;
  /** Logs in and returns tokens. */
  login: (email: string, password: string, deviceId?: string) => Promise<TokenPair>;
  /** Admin-authenticated request helper. */
  adminToken: string;
  api: (
    token: string | null,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    body?: unknown,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<{ status: number; json: any }>;
  /** Creates a user as admin, completes the forced password change, returns a usable login. */
  createActiveUser: (input: {
    email: string;
    role: 'admin' | 'designer' | 'client';
    orgId?: string;
    projectIds?: string[];
    maxDevices?: number;
  }) => Promise<{ user: PublicUser; password: string; tokens: TokenPair }>;
}

export async function createTestEnv(
  overrides: Record<string, string> = {},
  depsOverrides: { computeClient?: ComputeClient } = {},
): Promise<TestEnv> {
  const config = loadConfig({ NODE_ENV: 'test', ...overrides } as NodeJS.ProcessEnv);
  const handle = await createDb();
  await ensureBootstrapAdmin(handle.db, ADMIN_EMAIL, ADMIN_PASSWORD);
  const app = await buildApp({
    db: handle.db,
    config,
    computeClient: depsOverrides.computeClient,
  });
  await app.ready();

  const api: TestEnv['api'] = async (token, method, url, body) => {
    const res = await app.inject({
      method,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    const text = res.body;
    return { status: res.statusCode, json: text ? JSON.parse(text) : null };
  };

  const login: TestEnv['login'] = async (email, password, deviceId = 'device-primary-001') => {
    const res = await api(null, 'POST', '/v1/auth/login', { email, password, deviceId });
    if (res.status !== 200)
      throw new Error(`login failed: ${res.status} ${JSON.stringify(res.json)}`);
    return res.json as TokenPair;
  };

  const first = await login(ADMIN_EMAIL, ADMIN_PASSWORD, 'device-admin-boot');
  const newAdminPassword = 'a-much-better-admin-pass';
  const cp = await api(first.accessToken, 'POST', '/v1/auth/change-password', {
    currentPassword: ADMIN_PASSWORD,
    newPassword: newAdminPassword,
  });
  if (cp.status !== 204) throw new Error('could not change bootstrap admin password');
  const adminTokens = await login(ADMIN_EMAIL, newAdminPassword, 'device-admin-main');

  const createActiveUser: TestEnv['createActiveUser'] = async (input) => {
    const created = await api(adminTokens.accessToken, 'POST', '/v1/admin/users', {
      name: input.email.split('@')[0],
      email: input.email,
      role: input.role,
      orgId: input.orgId,
      projectIds: input.projectIds,
      maxDevices: input.maxDevices,
    });
    if (created.status !== 201)
      throw new Error(`create user failed: ${JSON.stringify(created.json)}`);
    const temp = created.json.temporaryPassword as string;
    const t = await login(input.email, temp, 'device-setup-0001');
    const password = `${temp}-changed-1`;
    await api(t.accessToken, 'POST', '/v1/auth/change-password', {
      currentPassword: temp,
      newPassword: password,
    });
    await api(null, 'POST', '/v1/auth/logout', { refreshToken: t.refreshToken });
    const tokens = await login(input.email, password);
    return { user: created.json.user as PublicUser, password, tokens };
  };

  return {
    app,
    handle,
    config,
    close: async () => {
      await app.close();
      await handle.close();
    },
    login,
    adminToken: adminTokens.accessToken,
    api,
    createActiveUser,
  };
}
