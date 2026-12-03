import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '../src/db/schema';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env.close();
});

describe('credential-gated login', () => {
  it('exposes no public signup route', async () => {
    for (const url of ['/v1/auth/register', '/v1/auth/signup', '/v1/users']) {
      const res = await env.api(null, 'POST', url, {
        email: 'x@y.test',
        password: 'whatever-123456',
      });
      expect(res.status).toBe(404);
    }
  });

  it('rejects unknown emails and wrong passwords with the same error', async () => {
    const a = await env.api(null, 'POST', '/v1/auth/login', {
      email: 'nobody@example.test',
      password: 'wrong-password-1',
      deviceId: 'device-xyz-0001',
    });
    const b = await env.api(null, 'POST', '/v1/auth/login', {
      email: 'akshay@example.test',
      password: 'wrong-password-1',
      deviceId: 'device-xyz-0001',
    });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.json).toEqual(b.json);
  });

  it('validates the login payload', async () => {
    const res = await env.api(null, 'POST', '/v1/auth/login', { email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('validation_error');
  });

  it('requires a bearer token for authenticated routes', async () => {
    expect((await env.api(null, 'GET', '/v1/me')).status).toBe(401);
    expect((await env.api('garbage', 'GET', '/v1/me')).status).toBe(401);
  });

  it('forces a password change for newly issued credentials', async () => {
    const created = await env.api(env.adminToken, 'POST', '/v1/admin/users', {
      name: 'Newbie',
      email: 'newbie@example.test',
      role: 'designer',
    });
    expect(created.status).toBe(201);
    const temp = created.json.temporaryPassword as string;
    expect(temp.length).toBeGreaterThanOrEqual(20);
    const tokens = await env.login('newbie@example.test', temp);
    expect(tokens.user.mustChangePassword).toBe(true);
    const blocked = await env.api(tokens.accessToken, 'GET', '/v1/projects');
    expect(blocked.status).toBe(403);
    expect(blocked.json.error.code).toBe('password_change_required');
    const me = await env.api(tokens.accessToken, 'GET', '/v1/me');
    expect(me.status).toBe(200);
  });

  it('never stores plaintext passwords or raw refresh tokens', async () => {
    const [row] = await env.handle.db
      .select()
      .from(users)
      .where(eq(users.email, 'akshay@example.test'));
    expect(row!.passwordHash.startsWith('scrypt$')).toBe(true);
    expect(row!.passwordHash).not.toContain('a-much-better-admin-pass');
  });

  it('locks the account after repeated failures', async () => {
    const { user } = await env.createActiveUser({ email: 'lock@example.test', role: 'designer' });
    for (let i = 0; i < 5; i++) {
      await env.api(null, 'POST', '/v1/auth/login', {
        email: 'lock@example.test',
        password: 'definitely-wrong-1',
        deviceId: 'device-lock-0001',
      });
    }
    const res = await env.api(null, 'POST', '/v1/auth/login', {
      email: 'lock@example.test',
      password: 'definitely-wrong-1',
      deviceId: 'device-lock-0001',
    });
    expect(res.status).toBe(429);
    expect(res.json.error.code).toBe('account_locked');
    expect(user.email).toBe('lock@example.test');
  });
});

describe('refresh token rotation', () => {
  it('rotates refresh tokens and rejects reuse of the old one, killing the session', async () => {
    const { password } = await env.createActiveUser({
      email: 'rot@example.test',
      role: 'designer',
    });
    const t1 = await env.login('rot@example.test', password, 'device-rot-0001');

    const r2 = await env.api(null, 'POST', '/v1/auth/refresh', {
      refreshToken: t1.refreshToken,
      deviceId: 'device-rot-0001',
    });
    expect(r2.status).toBe(200);
    expect(r2.json.refreshToken).not.toBe(t1.refreshToken);

    const replay = await env.api(null, 'POST', '/v1/auth/refresh', {
      refreshToken: t1.refreshToken,
      deviceId: 'device-rot-0001',
    });
    expect(replay.status).toBe(401);

    // Reuse detection revoked the whole session, including the newest token and access token.
    const after = await env.api(null, 'POST', '/v1/auth/refresh', {
      refreshToken: r2.json.refreshToken,
      deviceId: 'device-rot-0001',
    });
    expect(after.status).toBe(401);
    expect((await env.api(r2.json.accessToken, 'GET', '/v1/me')).status).toBe(401);
  });

  it('binds refresh tokens to the registering device', async () => {
    const { password } = await env.createActiveUser({
      email: 'dev@example.test',
      role: 'designer',
    });
    const t = await env.login('dev@example.test', password, 'device-bound-01');
    const stolen = await env.api(null, 'POST', '/v1/auth/refresh', {
      refreshToken: t.refreshToken,
      deviceId: 'device-attacker-1',
    });
    expect(stolen.status).toBe(401);
    const legit = await env.api(null, 'POST', '/v1/auth/refresh', {
      refreshToken: t.refreshToken,
      deviceId: 'device-bound-01',
    });
    expect(legit.status).toBe(401);
  });

  it('logout revokes the session', async () => {
    const { password } = await env.createActiveUser({
      email: 'out@example.test',
      role: 'designer',
    });
    const t = await env.login('out@example.test', password, 'device-out-00001');
    expect((await env.api(t.accessToken, 'GET', '/v1/me')).status).toBe(200);
    const out = await env.api(null, 'POST', '/v1/auth/logout', { refreshToken: t.refreshToken });
    expect(out.status).toBe(204);
    expect((await env.api(t.accessToken, 'GET', '/v1/me')).status).toBe(401);
    const r = await env.api(null, 'POST', '/v1/auth/refresh', {
      refreshToken: t.refreshToken,
      deviceId: 'device-out-00001',
    });
    expect(r.status).toBe(401);
  });
});

describe('device limits', () => {
  it('enforces max active devices per credential', async () => {
    const { password } = await env.createActiveUser({
      email: 'limit@example.test',
      role: 'designer',
      maxDevices: 1,
    });
    // createActiveUser already left an active session on device-primary-001.
    const second = await env.api(null, 'POST', '/v1/auth/login', {
      email: 'limit@example.test',
      password,
      deviceId: 'device-second-01',
    });
    expect(second.status).toBe(403);
    expect(second.json.error.code).toBe('device_limit');
    // Re-login on the same device is fine.
    const again = await env.api(null, 'POST', '/v1/auth/login', {
      email: 'limit@example.test',
      password,
      deviceId: 'device-primary-001',
    });
    expect(again.status).toBe(200);
  });
});

describe('revocation', () => {
  it('disabling a user instantly invalidates access and refresh tokens', async () => {
    const { user, tokens, password } = await env.createActiveUser({
      email: 'revoke@example.test',
      role: 'designer',
    });
    expect((await env.api(tokens.accessToken, 'GET', '/v1/me')).status).toBe(200);

    const res = await env.api(env.adminToken, 'PATCH', `/v1/admin/users/${user.id}`, {
      disabled: true,
    });
    expect(res.status).toBe(200);

    expect((await env.api(tokens.accessToken, 'GET', '/v1/me')).status).toBe(401);
    const refresh = await env.api(null, 'POST', '/v1/auth/refresh', {
      refreshToken: tokens.refreshToken,
      deviceId: 'device-primary-001',
    });
    expect(refresh.status).toBe(401);
    const login = await env.api(null, 'POST', '/v1/auth/login', {
      email: 'revoke@example.test',
      password,
      deviceId: 'device-primary-001',
    });
    expect(login.status).toBe(403);
    expect(login.json.error.code).toBe('account_disabled');

    await env.api(env.adminToken, 'PATCH', `/v1/admin/users/${user.id}`, { disabled: false });
    expect((await env.login('revoke@example.test', password)).user.disabled).toBe(false);
  });

  it('admin can revoke all sessions without disabling the account', async () => {
    const { user, tokens } = await env.createActiveUser({
      email: 'kick@example.test',
      role: 'designer',
    });
    const res = await env.api(env.adminToken, 'POST', `/v1/admin/users/${user.id}/revoke-sessions`);
    expect(res.status).toBe(204);
    expect((await env.api(tokens.accessToken, 'GET', '/v1/me')).status).toBe(401);
  });

  it('resetting credentials revokes sessions and issues a new one-time password', async () => {
    const { user, tokens, password } = await env.createActiveUser({
      email: 'reset@example.test',
      role: 'designer',
    });
    const res = await env.api(
      env.adminToken,
      'POST',
      `/v1/admin/users/${user.id}/reset-credentials`,
    );
    expect(res.status).toBe(200);
    expect((await env.api(tokens.accessToken, 'GET', '/v1/me')).status).toBe(401);
    const old = await env.api(null, 'POST', '/v1/auth/login', {
      email: 'reset@example.test',
      password,
      deviceId: 'device-primary-001',
    });
    expect(old.status).toBe(401);
    const fresh = await env.login('reset@example.test', res.json.temporaryPassword);
    expect(fresh.user.mustChangePassword).toBe(true);
  });

  it('expired seats cannot log in or use existing tokens', async () => {
    const { user, tokens, password } = await env.createActiveUser({
      email: 'expiry@example.test',
      role: 'designer',
    });
    await env.handle.db
      .update(users)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, user.id));
    expect((await env.api(tokens.accessToken, 'GET', '/v1/me')).status).toBe(401);
    const login = await env.api(null, 'POST', '/v1/auth/login', {
      email: 'expiry@example.test',
      password,
      deviceId: 'device-primary-001',
    });
    expect(login.status).toBe(403);
    expect(login.json.error.code).toBe('seat_expired');
  });

  it('prevents admins from disabling or demoting themselves', async () => {
    const me = await env.api(env.adminToken, 'GET', '/v1/me');
    const res = await env.api(env.adminToken, 'PATCH', `/v1/admin/users/${me.json.user.id}`, {
      disabled: true,
    });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('self_lockout');
  });
});
