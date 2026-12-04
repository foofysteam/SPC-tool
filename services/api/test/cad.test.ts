import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CadMetadata, CadOp, MaterialProfileDto, SampleStepDto } from '@spc/shared';
import type { ComputeClient, ComputeRenderJob } from '../src/compute-client';
import { createTestEnv, type TestEnv } from './helpers';

function makeFakeCompute(): {
  client: ComputeClient;
  jobs: Map<string, ComputeRenderJob & { polls: number }>;
} {
  const baseMeta = (ops: CadOp[] = []): CadMetadata => ({
    sourceUnits: 'mm',
    units: 'mm',
    solidCount: 2,
    planarFaceCount: 12,
    bbox: { min: [0, 0, 0], max: [600, 80, 240], size: [600, 80, 240] },
    parts: [
      {
        partId: 'part_0',
        name: 'Cabinet',
        materialId: 'powder_coat_black',
        volumeMm3: 100000,
        surfaceAreaMm2: 40000,
        bbox: { min: [0, 0, 0], max: [600, 80, 240], size: [600, 80, 240] },
        planarFaces: [
          {
            faceId: 'part_0_face_0',
            partId: 'part_0',
            normal: [0, -1, 0],
            origin: [300, 0, 120],
            uAxis: [1, 0, 0],
            vAxis: [0, 0, 1],
            bounds2d: { uMin: -300, uMax: 300, vMin: -120, vMax: 120 },
            areaMm2: 144000,
          },
        ],
      },
    ],
    faceMaterialOverrides: {},
    uvDecals: [],
    dfmIssues: [],
    appliedOpsCount: ops.length,
    warnings: [],
  });

  const jobs = new Map<string, ComputeRenderJob & { polls: number }>();
  let jobCounter = 0;

  const client: ComputeClient = {
    async getMaterials(): Promise<MaterialProfileDto[]> {
      return [
        {
          id: 'brushed_aluminum',
          name: 'Brushed Aluminum (5052/6061)',
          category: 'metal',
          baseColor: '#c8ced6',
          metallic: 0.92,
          roughness: 0.28,
          transmission: 0,
          ior: 1.45,
          subsurface: 0,
          clearcoat: 0,
          anisotropic: 0.65,
          emissiveColor: null,
          emissiveStrength: 0,
          thicknessOptionsMm: [1.5, 3, 5],
          maxSheetMm: [1220, 2440],
          outdoorRated: true,
          notes: '[PLACEHOLDER]',
        },
      ];
    },
    async getSamples(): Promise<SampleStepDto[]> {
      return [
        {
          id: 'layered_lightbox',
          name: 'Layered Acrylic Lightbox',
          description: 'Two-part cabinet and opal acrylic face',
        },
      ];
    },
    async generateSample(sampleId: string) {
      const step = Buffer.from(`ISO-10303-21;SAMPLE:${sampleId};`);
      return {
        filename: `${sampleId}.step`,
        step,
        glb: Buffer.from('glTF-SAMPLE'),
        sourceSha256: 'abc123sha',
        metadata: baseMeta(),
      };
    },
    async ingestStep(_filename: string, step: Buffer) {
      return {
        sourceSha256: `sha:${step.toString('utf8').slice(0, 12)}`,
        metadata: baseMeta(),
        glb: Buffer.from('glTF-INGESTED'),
      };
    },
    async rebuildCad(sourceStep: Buffer, ops: CadOp[]) {
      return {
        sourceSha256: `sha:${sourceStep.toString('utf8').slice(0, 12)}`,
        metadata: baseMeta(ops),
        step: Buffer.from(`${sourceStep.toString('utf8')}|OPS:${ops.length}`),
        glb: Buffer.from(`glTF-REBUILT-${ops.length}`),
      };
    },
    async exportSheet(_step, _mats, options) {
      const format = options.format;
      const body =
        format === 'svg'
          ? '<svg xmlns="http://www.w3.org/2000/svg"><text>1:1</text></svg>'
          : format === 'pdf'
            ? '%PDF-1.4\n%fake'
            : '0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n';
      return { format, file: Buffer.from(body), meta: { scaleLabel: '1:5' } };
    },
    async submitRender(input) {
      jobCounter += 1;
      const jobId = `cjob-${jobCounter}`;
      const job: ComputeRenderJob & { polls: number } = {
        jobId,
        cacheKey: `cache-${jobCounter}`,
        preset: input.preset,
        width: input.width,
        height: input.height,
        samples: input.samples,
        status: 'running',
        progressPct: 10,
        stage: 'rendering',
        cached: false,
        hasOutput: false,
        error: null,
        polls: 0,
      };
      jobs.set(jobId, job);
      return job;
    },
    async getRenderJob(jobId) {
      const j = jobs.get(jobId);
      if (!j) throw new Error('missing job');
      j.polls += 1;
      if (j.status === 'running' && j.polls >= 1) {
        j.status = 'completed';
        j.progressPct = 100;
        j.stage = 'completed';
        j.hasOutput = true;
      }
      return { ...j };
    },
    async cancelRenderJob(jobId) {
      const j = jobs.get(jobId);
      if (!j) throw new Error('missing job');
      j.status = 'cancelled';
      j.stage = 'cancelled';
      return { ...j };
    },
    async getRenderResult() {
      return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
    },
  };

  return { client, jobs };
}

let env: TestEnv;
let orgA: string;
let orgB: string;
let projA: string;
let projB: string;
const fake = makeFakeCompute();

beforeAll(async () => {
  env = await createTestEnv({}, { computeClient: fake.client });
  orgA = (
    await env.api(env.adminToken, 'POST', '/v1/admin/orgs', { name: 'Org A', kind: 'client' })
  ).json.org.id;
  orgB = (
    await env.api(env.adminToken, 'POST', '/v1/admin/orgs', { name: 'Org B', kind: 'client' })
  ).json.org.id;
  projA = (
    await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Flagship Lightbox',
      orgId: orgA,
    })
  ).json.project.id;
  projB = (
    await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Other Tenant Sign',
      orgId: orgB,
    })
  ).json.project.id;
});

afterAll(async () => {
  await env.close();
});

describe('CAD sessions, ops replay, 2D sheets, and Cycles renders', () => {
  it('supports sample creation, ops replay keeping source STEP immutable, sheets, and render jobs', async () => {
    const designer = await env.createActiveUser({
      email: 'cad-des@example.test',
      role: 'designer',
    });
    const client = await env.createActiveUser({
      email: 'cad-cli@example.test',
      role: 'client',
      orgId: orgA,
      projectIds: [projA],
    });

    // Materials & samples catalogs
    const mats = await env.api(designer.tokens.accessToken, 'GET', '/v1/cad/materials');
    expect(mats.status).toBe(200);
    expect(mats.json.materials[0].id).toBe('brushed_aluminum');

    const samples = await env.api(designer.tokens.accessToken, 'GET', '/v1/cad/samples');
    expect(samples.status).toBe(200);
    expect(samples.json.samples[0].id).toBe('layered_lightbox');

    // Client cannot create or mutate CAD sessions
    const cliCreate = await env.api(
      client.tokens.accessToken,
      'POST',
      `/v1/projects/${projA}/cad/sessions/sample`,
      { sampleId: 'layered_lightbox' },
    );
    expect(cliCreate.status).toBe(403);

    // Designer creates sample CAD session
    const created = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA}/cad/sessions/sample`,
      { sampleId: 'layered_lightbox', name: 'Lobby Lightbox v1' },
    );
    expect(created.status).toBe(201);
    const sessionId = created.json.session.id as string;

    // Rejects non-STEP uploads
    const badUpload = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA}/cad/sessions`,
      {
        name: 'Bad',
        filename: 'notes.txt',
        stepBase64: Buffer.from('hello world test content').toString('base64'),
      },
    );
    expect(badUpload.status).toBe(400);
    expect(badUpload.json.error.code).toBe('invalid_file_type');

    // Replay ops[]
    const ops: CadOp[] = [
      { type: 'scale', mode: 'uniform', factor: 1.2 },
      { type: 'material_swap', partId: 'part_0', materialId: 'satin_brass' },
      {
        type: 'cutout',
        partId: 'part_0',
        faceId: 'part_0_face_0',
        shape: 'circle',
        xMm: 0,
        yMm: 0,
        diameterMm: 10,
        throughAll: true,
      },
      {
        type: 'artwork',
        partId: 'part_0',
        faceId: 'part_0_face_0',
        source: 'text',
        mode: 'emboss',
        text: 'SPC',
        fontSizeMm: 40,
        xMm: 0,
        yMm: 40,
        depthMm: 3,
      },
    ];
    const rebuilt = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA}/cad/sessions/${sessionId}/ops`,
      { ops },
    );
    expect(rebuilt.status).toBe(200);
    expect(rebuilt.json.session.ops).toHaveLength(4);
    expect(rebuilt.json.session.metadata.appliedOpsCount).toBe(4);

    // Source STEP stays immutable while modified STEP reflects ops
    const srcStepRes = await env.app.inject({
      method: 'GET',
      url: `/v1/projects/${projA}/cad/sessions/${sessionId}/source-step`,
      headers: { authorization: `Bearer ${client.tokens.accessToken}` },
    });
    expect(srcStepRes.statusCode).toBe(200);
    expect(srcStepRes.body).toBe('ISO-10303-21;SAMPLE:layered_lightbox;');

    const modStepRes = await env.app.inject({
      method: 'GET',
      url: `/v1/projects/${projA}/cad/sessions/${sessionId}/step`,
      headers: { authorization: `Bearer ${client.tokens.accessToken}` },
    });
    expect(modStepRes.statusCode).toBe(200);
    expect(modStepRes.body).toContain('|OPS:4');

    const glbRes = await env.app.inject({
      method: 'GET',
      url: `/v1/projects/${projA}/cad/sessions/${sessionId}/glb`,
      headers: { authorization: `Bearer ${client.tokens.accessToken}` },
    });
    expect(glbRes.statusCode).toBe(200);
    expect(glbRes.body).toBe('glTF-REBUILT-4');

    // Cross-tenant isolation returns 404
    const crossTenant = await env.api(
      client.tokens.accessToken,
      'GET',
      `/v1/projects/${projB}/cad/sessions`,
    );
    expect(crossTenant.status).toBe(404);

    // Export 2D sheet (SVG) and download
    const sheet = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA}/cad/sessions/${sessionId}/sheets`,
      { format: 'svg', projection: 'third_angle', sheetSize: 'A3', purpose: 'permit' },
    );
    expect(sheet.status).toBe(201);
    const exportId = sheet.json.export.id as string;

    const svgDownload = await env.app.inject({
      method: 'GET',
      url: `/v1/projects/${projA}/cad/sessions/${sessionId}/sheets/${exportId}`,
      headers: { authorization: `Bearer ${client.tokens.accessToken}` },
    });
    expect(svgDownload.statusCode).toBe(200);
    expect(svgDownload.headers['content-type']).toContain('image/svg+xml');
    expect(svgDownload.body).toContain('<svg');

    // Submit Cycles render job & poll to completion
    const renderCreate = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA}/cad/sessions/${sessionId}/renders`,
      { preset: 'hero_three_quarter', width: 960, height: 540, samples: 24 },
    );
    expect(renderCreate.status).toBe(201);
    const renderJobId = renderCreate.json.render.id as string;
    expect(renderCreate.json.render.status).toBe('running');

    const polled = await env.api(
      client.tokens.accessToken,
      'GET',
      `/v1/projects/${projA}/cad/sessions/${sessionId}/renders/${renderJobId}`,
    );
    expect(polled.status).toBe(200);
    expect(polled.json.render.status).toBe('completed');
    expect(polled.json.render.progressPct).toBe(100);
    expect(polled.json.render.imageUrl).toContain('/image');

    const pngRes = await env.app.inject({
      method: 'GET',
      url: `/v1/projects/${projA}/cad/sessions/${sessionId}/renders/${renderJobId}/image`,
      headers: { authorization: `Bearer ${client.tokens.accessToken}` },
    });
    expect(pngRes.statusCode).toBe(200);
    expect(pngRes.headers['content-type']).toBe('image/png');
    expect(pngRes.rawPayload.subarray(0, 4).toString('hex')).toBe('89504e47');

    // Submit another job & cancel it
    const render2 = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA}/cad/sessions/${sessionId}/renders`,
      { preset: 'front_ortho', width: 960, height: 540, samples: 24 },
    );
    const job2Id = render2.json.render.id as string;
    const cancelled = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA}/cad/sessions/${sessionId}/renders/${job2Id}/cancel`,
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.render.status).toBe('cancelled');
  });
});
