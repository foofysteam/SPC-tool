import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let orgA: string;
let orgB: string;
let projA1: string;
let projA2: string;
let projB1: string;

beforeAll(async () => {
  env = await createTestEnv();
  const mk = async (name: string) =>
    (await env.api(env.adminToken, 'POST', '/v1/admin/orgs', { name, kind: 'client' })).json.org
      .id as string;
  orgA = await mk('Client A');
  orgB = await mk('Client B');
  const mp = async (name: string, orgId: string) =>
    (await env.api(env.adminToken, 'POST', '/v1/admin/projects', { name, orgId })).json.project
      .id as string;
  projA1 = await mp('A lobby sign', orgA);
  projA2 = await mp('A mural', orgA);
  projB1 = await mp('B totem', orgB);
});
afterAll(async () => {
  await env.close();
});

describe('role checks', () => {
  it('lets only admins use admin endpoints', async () => {
    const designer = await env.createActiveUser({ email: 'des@example.test', role: 'designer' });
    const client = await env.createActiveUser({
      email: 'cli@example.test',
      role: 'client',
      orgId: orgA,
    });
    for (const [method, url] of [
      ['GET', '/v1/admin/users'],
      ['GET', '/v1/admin/orgs'],
      ['GET', '/v1/admin/audit'],
    ] as const) {
      expect((await env.api(env.adminToken, method, url)).status).toBe(200);
      expect((await env.api(designer.tokens.accessToken, method, url)).status).toBe(403);
      expect((await env.api(client.tokens.accessToken, method, url)).status).toBe(403);
      expect((await env.api(null, method, url)).status).toBe(401);
    }
    const create = { name: 'x', email: 'sneaky@example.test', role: 'admin' };
    expect(
      (await env.api(designer.tokens.accessToken, 'POST', '/v1/admin/users', create)).status,
    ).toBe(403);
    expect(
      (await env.api(client.tokens.accessToken, 'POST', '/v1/admin/users', create)).status,
    ).toBe(403);
    expect(
      (
        await env.api(designer.tokens.accessToken, 'POST', '/v1/admin/projects', {
          name: 'p',
          orgId: orgA,
        })
      ).status,
    ).toBe(403);
  });

  it('only internal roles can see model provider status', async () => {
    const designer = await env.createActiveUser({ email: 'des2@example.test', role: 'designer' });
    const client = await env.createActiveUser({
      email: 'cli2@example.test',
      role: 'client',
      orgId: orgA,
    });
    const ok = await env.api(designer.tokens.accessToken, 'GET', '/v1/models/status');
    expect(ok.status).toBe(200);
    expect(ok.json.providers.map((p: { id: string }) => p.id).sort()).toEqual([
      'anthropic',
      'gemini',
      'openai',
    ]);
    expect((await env.api(client.tokens.accessToken, 'GET', '/v1/models/status')).status).toBe(403);
  });

  it('validates role/org combinations when issuing seats', async () => {
    const noOrg = await env.api(env.adminToken, 'POST', '/v1/admin/users', {
      name: 'c',
      email: 'noorg@example.test',
      role: 'client',
    });
    expect(noOrg.status).toBe(400);
    expect(noOrg.json.error.code).toBe('org_required');
    const dup = await env.api(env.adminToken, 'POST', '/v1/admin/users', {
      name: 'c',
      email: 'cli@example.test',
      role: 'client',
      orgId: orgA,
    });
    expect(dup.status).toBe(409);
  });
});

describe('project-scoped access', () => {
  it('clients only see projects they are assigned to', async () => {
    const client = await env.createActiveUser({
      email: 'scoped@example.test',
      role: 'client',
      orgId: orgA,
      projectIds: [projA1],
    });
    const list = await env.api(client.tokens.accessToken, 'GET', '/v1/projects');
    expect(list.json.projects.map((p: { id: string }) => p.id)).toEqual([projA1]);

    expect((await env.api(client.tokens.accessToken, 'GET', `/v1/projects/${projA1}`)).status).toBe(
      200,
    );
    // Same org but unassigned, other org, and malformed ids all look like "not found".
    expect((await env.api(client.tokens.accessToken, 'GET', `/v1/projects/${projA2}`)).status).toBe(
      404,
    );
    expect((await env.api(client.tokens.accessToken, 'GET', `/v1/projects/${projB1}`)).status).toBe(
      404,
    );
    expect(
      (await env.api(client.tokens.accessToken, 'GET', '/v1/projects/not-a-uuid')).status,
    ).toBe(404);
  });

  it('internal users see all projects', async () => {
    const designer = await env.createActiveUser({ email: 'all@example.test', role: 'designer' });
    const list = await env.api(designer.tokens.accessToken, 'GET', '/v1/projects');
    expect(list.json.projects.length).toBe(3);
    expect(
      (await env.api(designer.tokens.accessToken, 'GET', `/v1/projects/${projB1}`)).status,
    ).toBe(200);
  });

  it('admin can grant and revoke project access live', async () => {
    const client = await env.createActiveUser({
      email: 'grant@example.test',
      role: 'client',
      orgId: orgA,
    });
    expect((await env.api(client.tokens.accessToken, 'GET', `/v1/projects/${projA2}`)).status).toBe(
      404,
    );

    const put = await env.api(
      env.adminToken,
      'PUT',
      `/v1/admin/projects/${projA2}/members/${client.user.id}`,
    );
    expect(put.status).toBe(204);
    expect((await env.api(client.tokens.accessToken, 'GET', `/v1/projects/${projA2}`)).status).toBe(
      200,
    );

    const del = await env.api(
      env.adminToken,
      'DELETE',
      `/v1/admin/projects/${projA2}/members/${client.user.id}`,
    );
    expect(del.status).toBe(204);
    expect((await env.api(client.tokens.accessToken, 'GET', `/v1/projects/${projA2}`)).status).toBe(
      404,
    );
  });

  it('refuses cross-tenant assignments', async () => {
    const client = await env.createActiveUser({
      email: 'xt@example.test',
      role: 'client',
      orgId: orgA,
    });
    const res = await env.api(
      env.adminToken,
      'PUT',
      `/v1/admin/projects/${projB1}/members/${client.user.id}`,
    );
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('invalid_assignment');
    expect((await env.api(client.tokens.accessToken, 'GET', `/v1/projects/${projB1}`)).status).toBe(
      404,
    );
  });

  it('refuses to assign internal users to projects', async () => {
    const d = await env.createActiveUser({ email: 'int@example.test', role: 'designer' });
    const res = await env.api(
      env.adminToken,
      'PUT',
      `/v1/admin/projects/${projA1}/members/${d.user.id}`,
    );
    expect(res.status).toBe(400);
  });

  it('moving a client to another org clears their project assignments', async () => {
    const c = await env.createActiveUser({
      email: 'move@example.test',
      role: 'client',
      orgId: orgA,
      projectIds: [projA1],
    });
    const res = await env.api(env.adminToken, 'PATCH', `/v1/admin/users/${c.user.id}`, {
      orgId: orgB,
    });
    expect(res.status).toBe(200);
    expect((await env.api(c.tokens.accessToken, 'GET', `/v1/projects/${projA1}`)).status).toBe(404);
  });
});
