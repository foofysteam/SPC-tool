import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_KB_CATALOG } from '@spc/shared';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv | null = null;

afterEach(async () => {
  await env?.close();
  env = null;
});

describe('Knowledge Base & Manufacturability Validator Routes', () => {
  it('auto-seeds placeholder KB, allows admin updates, blocks designer/client KB writes, and validates DFM', async () => {
    env = await createTestEnv();
    const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'Alpha Retail',
      kind: 'client',
    });
    const proj = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Alpha Flagship',
      orgId: org.json.org.id,
    });

    const designer = await env.createActiveUser({
      email: 'des@spc.test',
      role: 'designer',
    });
    const client = await env.createActiveUser({
      email: 'cli@spc.test',
      role: 'client',
      orgId: org.json.org.id,
      projectIds: [proj.json.project.id],
    });

    // Designer and client can read KB
    const kbRes = await env.api(designer.tokens.accessToken, 'GET', '/v1/kb');
    expect(kbRes.status).toBe(200);
    expect(kbRes.json.kb.version).toBe(1);
    expect(kbRes.json.kb.catalog.materials.length).toBeGreaterThanOrEqual(8);

    // Designer cannot mutate KB
    const forbiddenPut = await env.api(designer.tokens.accessToken, 'PUT', '/v1/kb', {
      catalog: DEFAULT_KB_CATALOG,
      notes: 'unauthorized',
    });
    expect(forbiddenPut.status).toBe(403);

    // Client cannot mutate KB (403), but can validate DFM on an assigned project
    const clientPutKb = await env.api(client.tokens.accessToken, 'PUT', '/v1/kb', {
      catalog: DEFAULT_KB_CATALOG,
      notes: 'client-attempt',
    });
    expect(clientPutKb.status).toBe(403);

    const { api } = env;
    const validate = (data: object) =>
      api(
        client.tokens.accessToken,
        'POST',
        `/v1/projects/${proj.json.project.id}/dfm/validate`,
        data,
      );
    const shopSpec = {
      archetypeId: 'halo_channel_letter',
      environment: 'outdoor',
      dimensionsMm: { width: 1200, height: 400, depth: 50 },
      materialId: 'ss-304',
      thicknessMm: 1.5,
      finishId: 'brushed-metal',
      processIds: ['laser_fiber', 'channel_bender', 'paint_shop'],
    };
    const clientDfm = await validate(shopSpec);
    expect(clientDfm.status).toBe(200);
    expect(clientDfm.json.report.status).toBe('pass');
    expect(clientDfm.json.report.compiledConstraintsSummary).toContain('Screws not specified');

    const checked = await validate({
      ...shopSpec,
      thicknessMm: 7.25,
      screws: { mode: 'specified', size: 'M4', lengthMm: 16, count: 4 },
    });
    expect(checked.json.report).toMatchObject({
      status: 'fail',
      compiledConstraintsSummary: expect.stringContaining('4 × M4 · 16 mm long'),
      violations: expect.arrayContaining([
        expect.objectContaining({ code: 'NON_STANDARD_THICKNESS', severity: 'warning' }),
        expect.objectContaining({ code: 'FIBER_SS_THICKNESS_EXCEEDED', severity: 'error' }),
        expect.objectContaining({
          code: 'SCREW_REVIEW_REQUIRED',
          severity: 'warning',
          message: expect.stringContaining('fit, retention and placement are unchecked'),
        }),
      ]),
    });
    expect((await validate({ ...shopSpec, thicknessMm: 1001 })).status).toBe(400);
    expect((await validate({ ...shopSpec, screws: { mode: 'specified' } })).status).toBe(400);

    // Admin updates KB to version 2
    const updatedCatalog = structuredClone(DEFAULT_KB_CATALOG);
    updatedCatalog.machines.cncRouter.bedWidthMm = 2000;
    const putRes = await env.api(env.adminToken, 'PUT', '/v1/kb', {
      catalog: updatedCatalog,
      notes: 'Updated CNC bed to 2000mm',
    });
    expect(putRes.status).toBe(200);
    expect(putRes.json.kb.version).toBe(2);

    const historyRes = await env.api(env.adminToken, 'GET', '/v1/kb/history');
    expect(historyRes.status).toBe(200);
    expect(historyRes.json.versions).toHaveLength(2);

    // DFM validation detects CO2 laser + PVC toxic gas error
    const badPvc = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${proj.json.project.id}/dfm/validate`,
      {
        archetypeId: 'dimensional_mural',
        environment: 'indoor',
        dimensionsMm: { width: 800, height: 500, depth: 10 },
        materialId: 'vinyl-pvc',
        thicknessMm: 5,
        finishId: 'pu-matte',
        processIds: ['laser_co2'],
        includeAiRemediation: true,
      },
    );
    expect(badPvc.status).toBe(200);
    expect(badPvc.json.report.status).toBe('fail');
    expect(
      badPvc.json.report.violations.some(
        (v: { code: string }) => v.code === 'PVC_ON_LASER_BLOCKED',
      ),
    ).toBe(true);
    // Graceful AI remediation unavailability note when keys are absent
    expect(badPvc.json.report.remediation.unavailableReason).toMatch(
      /ANTHROPIC_API_KEY|configured/i,
    );
  });
});
