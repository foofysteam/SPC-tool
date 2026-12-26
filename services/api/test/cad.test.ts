import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { partSpecsFor } from '@spc/shared';
import type {
  CadMetadata,
  CadOp,
  CadSessionDto,
  MaterialProfileDto,
  SampleStepDto,
} from '@spc/shared';
import type { ComputeClient, ComputeRenderJob } from '../src/compute-client';
import { cadExports, cadSessions, renderJobs } from '../src/db/schema';
import { LocalPrivateStorageDriver } from '../src/storage';
import { createTestEnv, type TestEnv } from './helpers';

function deferred() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  return { ready, release };
}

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
        materialId:
          ops.find((op) => op.type === 'material_swap')?.materialId ?? 'powder_coat_black',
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
      {
        partId: 'part_1',
        name: 'Panel',
        materialId: 'opal_acrylic',
        volumeMm3: 1000,
        surfaceAreaMm2: 500,
        bbox: { min: [0, 0, 0], max: [10, 10, 10], size: [10, 10, 10] },
        planarFaces: [],
      },
    ],
    faceMaterialOverrides: {},
    uvDecals: [],
    dfmIssues: [
      { code: 'tig_weld_min_thickness', severity: 'warning', message: 'Finish-derived gauge' },
      { code: 'cnc_bed_envelope', severity: 'warning', message: 'Check bed size' },
    ],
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
        sourceSha256: `sha:${step.toString('utf8').slice(0, 12)}`,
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
      return {
        format,
        file: Buffer.from(body),
        meta: {
          contractVersion: 1,
          format,
          units: 'mm',
          scaleRatio: format === 'dxf' ? '1:1' : '1:5',
          paperSize: format === 'dxf' ? null : options.sheetSize,
          sheetMode: options.purpose,
          projection: options.projection,
          title: options.title ?? 'Test sheet',
          revision: options.revision,
          modelRevision: options.modelRevision,
          partSchedule: structuredClone(options.partSchedule),
          artifactKind: format === 'dxf' ? 'model_space_projection' : 'scaled_drawing',
          bboxMm: [500, 60, 240],
          views: {},
        },
      };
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
const storage = new LocalPrivateStorageDriver(':memory:', 'tests-only', 'http://localhost');

beforeAll(async () => {
  env = await createTestEnv({}, { computeClient: fake.client, storage });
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

async function createSample(): Promise<{ base: string; session: CadSessionDto }> {
  const sessions = `/v1/projects/${projA}/cad/sessions`;
  const response = await env.api(env.adminToken, 'POST', `${sessions}/sample`, {
    sampleId: 'layered_lightbox',
  });
  expect(response.status).toBe(201);
  const session: CadSessionDto = response.json.session;
  expect(session.metadata.dfmIssues).toContainEqual(
    expect.objectContaining({ code: 'incomplete_part_spec', partId: 'part_0' }),
  );
  return { base: `${sessions}/${session.id}`, session };
}

function artifact(url: string) {
  return env.app.inject({ url, headers: { authorization: `Bearer ${env.adminToken}` } });
}

describe('Revisioned part specifications', () => {
  const spec = {
    stock: 'Aluminum 5052',
    thicknessMm: 3,
    screws: { mode: 'specified', size: 'M4', lengthMm: 3, count: 8 },
  } as const;
  const op = { type: 'part_spec', partId: 'part_0', spec } as const;

  it('replays only worker ops with original IDs, replaces specs, and restores them on undo', async () => {
    const { base, session } = await createSample();
    const save = async (from: CadSessionDto, ops: CadOp[]) => {
      const res = await env.api(env.adminToken, 'POST', `${base}/ops`, {
        expectedRevision: from.revisionId,
        ops,
      });
      expect(res.status, JSON.stringify(res.json.error)).toBe(200);
      return res.json.session as CadSessionDto;
    };
    const replay = vi.spyOn(fake.client, 'rebuildCad');
    try {
      const first = await save(session, [op]);
      expect(first.revisionId).not.toBe(session.revisionId);
      expect(first.metadata.parts).toEqual(session.metadata.parts);
      expect(first.metadata.appliedOpsCount).toBe(1);
      expect(replay).toHaveBeenLastCalledWith(expect.any(Buffer), []);
      expect(first.metadata.dfmIssues).toContainEqual(
        expect.objectContaining({
          code: 'screw_length_vs_stock',
          partId: 'part_0',
          severity: 'warning',
        }),
      );
      expect(first.metadata.dfmCoverage?.notChecked).toContain(
        'screw_fit_clearance_and_thread_engagement',
      );
      const codes = first.metadata.dfmIssues.map((issue) => issue.code);
      expect(codes).not.toContain('tig_weld_min_thickness');
      expect(codes).toContain('cnc_bed_envelope');
      const finish = {
        type: 'material_swap',
        id: 'appearance',
        partId: 'part_0',
        materialId: 'satin_brass',
      } as const;
      const second = await save(first, [...first.ops, finish]);
      expect(replay).toHaveBeenLastCalledWith(expect.any(Buffer), [finish]);
      const replacement = { stock: null, thicknessMm: null, screws: { mode: 'none' } } as const;
      const third = await save(second, [...second.ops, { ...op, spec: replacement }]);
      expect(partSpecsFor(third.ops).get(op.partId)).toEqual(replacement);
      expect(third.metadata.dfmIssues.map((issue) => issue.code)).not.toContain(
        'screw_length_vs_stock',
      );
      const restored = await save(third, third.ops.slice(0, -1));
      expect(partSpecsFor(restored.ops).get(op.partId)).toEqual(spec);
      expect(restored.metadata).toEqual(second.metadata);
      expect((await env.api(env.adminToken, 'GET', base)).json.session).toEqual(restored);
      expect(
        (
          await env.api(env.adminToken, 'POST', `${base}/ops`, {
            expectedRevision: third.revisionId,
            ops: [],
          })
        ).status,
      ).toBe(409);
      expect(replay).toHaveBeenCalledTimes(4);
    } finally {
      replay.mockRestore();
    }
  });

  it('rejects invalid input and unknown or reassigned part targets without publication', async () => {
    const { base, session } = await createSample();
    const save = (edit: unknown) =>
      env.api(env.adminToken, 'POST', `${base}/ops`, {
        expectedRevision: session.revisionId,
        ops: [edit],
      });
    const original = fake.client.rebuildCad.bind(fake.client);
    const replay = vi.spyOn(fake.client, 'rebuildCad');
    try {
      for (const edit of [
        { ...op, partId: 'part_99' },
        { ...op, faceId: 'part_0_face_0' },
        { ...op, spec: { ...spec, thicknessMm: -1 } },
        { ...op, spec: { ...spec, screws: { ...spec.screws, count: 1.5 } } },
      ])
        expect((await save(edit)).status).toBe(400);
      expect(replay).not.toHaveBeenCalled();
      replay.mockImplementationOnce(async (...args) => {
        const result = await original(...args);
        result.metadata.parts[0]!.name = 'Other component';
        return result;
      });
      expect((await save(op)).status).toBe(400);
      replay.mockImplementationOnce(async (...args) => ({
        ...(await original(...args)),
        sourceSha256: 'stale',
      }));
      expect((await save(op)).status).toBe(502);
      expect((await env.api(env.adminToken, 'GET', base)).json.session).toEqual(session);
    } finally {
      replay.mockRestore();
    }
  });

  it('pins all parts, rejects ignored or altered snapshot fields and isolates obsolete drawings', async () => {
    const { base, session } = await createSample();
    const save = await env.api(env.adminToken, 'POST', `${base}/ops`, {
      expectedRevision: session.revisionId,
      ops: [op],
    });
    expect(save.status).toBe(200);
    const revision = save.json.session.revisionId as string;
    const path = `${base}/sheets`;
    const exportSheet = () =>
      env.api(env.adminToken, 'POST', path, {
        expectedRevision: revision,
        modelRevision: 'spoofed',
        partSchedule: [],
        revision: 'B',
      });
    const original = fake.client.exportSheet.bind(fake.client);
    const worker = vi.spyOn(fake.client, 'exportSheet');
    try {
      for (const mismatch of [
        { modelRevision: session.revisionId },
        { partSchedule: undefined },
        { partSchedule: [] },
      ]) {
        worker.mockImplementationOnce(async (...args) => {
          const result = await original(...args);
          Object.assign(result.meta, mismatch);
          return result;
        });
        expect((await exportSheet()).status).toBe(502);
      }
      expect((await env.api(env.adminToken, 'GET', path)).json.exports).toEqual([]);
      const response = await exportSheet();
      expect(response.status).toBe(201);
      const sheet = response.json.export;
      expect(sheet.filename).toContain(revision.slice(0, 12));
      expect(sheet.drawing).toMatchObject({ revision: 'B', modelRevision: revision });
      expect(sheet.drawing.partSchedule).toEqual([
        { partId: 'part_0', name: 'Cabinet', finish: 'powder coat black', ...spec },
        {
          partId: 'part_1',
          name: 'Panel',
          finish: 'opal acrylic',
          stock: null,
          thicknessMm: null,
          screws: { mode: 'unspecified' },
        },
      ]);
      expect((await artifact(sheet.downloadUrl)).statusCode).toBe(200);
      const scoped = `${path}?revision=${revision}`;
      expect((await env.api(env.adminToken, 'GET', scoped)).json.exports).toEqual([sheet]);
      const undo = await env.api(env.adminToken, 'POST', `${base}/ops`, {
        expectedRevision: revision,
        ops: [],
      });
      expect(undo.status).toBe(200);
      expect((await exportSheet()).status).toBe(409);
      expect((await artifact(sheet.downloadUrl)).statusCode).toBe(409);
      const latest = `${path}?revision=${undo.json.session.revisionId}`;
      expect((await env.api(env.adminToken, 'GET', latest)).json.exports).toEqual([]);
      const history = await env.api(env.adminToken, 'GET', path);
      expect(history.json.exports[0].drawing).toEqual(sheet.drawing);
      // A pre-schedule or mismatched row cannot be offered as a verified current drawing.
      await env.handle.db
        .update(cadExports)
        .set({ revisionId: undo.json.session.revisionId })
        .where(eq(cadExports.id, sheet.id));
      expect((await env.api(env.adminToken, 'GET', latest)).json.exports).toEqual([]);
      expect(
        (await artifact(`${path}/${sheet.id}?revision=${undo.json.session.revisionId}`)).statusCode,
      ).toBe(409);
    } finally {
      worker.mockRestore();
    }
  });
});

describe('CAD revision isolation', () => {
  const scale: CadOp = { type: 'scale', mode: 'uniform', factor: 2 };

  it('does not publish either rebuilt artifact when the second write fails, and accepts a retry', async () => {
    const { base, session } = await createSample();
    const [before] = await env.handle.db
      .select()
      .from(cadSessions)
      .where(eq(cadSessions.id, session.id));
    const originalPut = storage.putObject.bind(storage);
    const attemptedKeys: string[] = [];
    const put = vi.spyOn(storage, 'putObject').mockImplementation(async (key, bytes) => {
      attemptedKeys.push(key);
      if (key.endsWith('.glb')) throw new Error('injected GLB write failure');
      return originalPut(key, bytes);
    });

    try {
      const failed = await env.api(env.adminToken, 'POST', `${base}/ops`, {
        expectedRevision: session.revisionId,
        ops: [scale],
      });
      expect(failed.status).toBe(500);
      expect(attemptedKeys).toHaveLength(2);
      const current = await env.api(env.adminToken, 'GET', base);
      expect(current.json.session).toEqual(session);
      expect((await artifact(session.stepUrl)).body).not.toContain('|OPS:');
      expect((await artifact(session.glbUrl)).body).toBe('glTF-SAMPLE');
      expect(await storage.headObject(attemptedKeys[0]!)).toBeNull();
    } finally {
      put.mockRestore();
    }

    const retry = await env.api(env.adminToken, 'POST', `${base}/ops`, {
      expectedRevision: session.revisionId,
      ops: [scale],
    });
    expect(retry.status).toBe(200);
    expect(retry.json.session.revisionId).not.toBe(session.revisionId);
    expect((await artifact(retry.json.session.stepUrl)).body).toContain('|OPS:1');
    expect((await artifact(retry.json.session.glbUrl)).body).toBe('glTF-REBUILT-1');
    expect((await storage.getObject(before!.currentStepKey))?.toString()).not.toContain('|OPS:');
    expect((await storage.getObject(before!.currentGlbKey))?.toString()).toBe('glTF-SAMPLE');
    expect((await artifact(session.stepUrl)).statusCode).toBe(409);
    expect((await artifact(session.glbUrl)).statusCode).toBe(409);
  });

  it('publishes exactly one of two saves that computed from the same revision', async () => {
    const { base, session } = await createSample();
    const firstStarted = deferred();
    const resumeFirst = deferred();
    const originalRebuild = fake.client.rebuildCad.bind(fake.client);
    const rebuild = vi.spyOn(fake.client, 'rebuildCad').mockImplementation(async (source, ops) => {
      if (ops.length === 1) {
        firstStarted.release();
        await resumeFirst.ready;
      }
      return originalRebuild(source, ops);
    });
    const write = vi.spyOn(storage, 'putObject');
    const first = env.api(env.adminToken, 'POST', `${base}/ops`, {
      expectedRevision: session.revisionId,
      ops: [scale],
    });

    try {
      await firstStarted.ready;
      const second = await env.api(env.adminToken, 'POST', `${base}/ops`, {
        expectedRevision: session.revisionId,
        ops: [scale, { type: 'material_swap', partId: 'part_0', materialId: 'satin_brass' }],
      });
      expect(second.status).toBe(200);
      resumeFirst.release();
      const losing = await first;
      expect(losing).toMatchObject({
        status: 409,
        json: { error: { code: 'stale_cad_revision' } },
      });
      const current = await env.api(env.adminToken, 'GET', base);
      expect(current.json.session).toEqual(second.json.session);
      expect(current.json.session.metadata.parts[0].materialId).toBe('satin_brass');
      expect((await artifact(current.json.session.stepUrl)).body).toContain('|OPS:2');
      expect((await artifact(current.json.session.glbUrl)).body).toBe('glTF-REBUILT-2');
      const writtenKeys = write.mock.calls.map(([key]) => key);
      expect(new Set(writtenKeys).size).toBe(4);
      expect(await Promise.all(writtenKeys.map((key) => storage.headObject(key)))).toEqual([
        expect.any(Object),
        expect.any(Object),
        null,
        null,
      ]);
      expect(
        await env.api(env.adminToken, 'POST', `${base}/ops`, {
          expectedRevision: session.revisionId,
          ops: [scale],
        }),
      ).toMatchObject({ status: 409 });
      expect(rebuild).toHaveBeenCalledTimes(2);
    } finally {
      resumeFirst.release();
      await first;
      rebuild.mockRestore();
      write.mockRestore();
    }
  });

  it('pins worker inputs but rejects publishing an outdated drawing after an intervening rebuild', async () => {
    const { base, session } = await createSample();
    for (const kind of ['ops', 'sheets', 'renders']) {
      expect(await env.api(env.adminToken, 'POST', `${base}/${kind}`, { ops: [] })).toMatchObject({
        status: 400,
      });
    }
    const pin = await env.api(env.adminToken, 'POST', `${base}/ops`, {
      expectedRevision: session.revisionId,
      ops: [{ type: 'material_swap', partId: 'part_0', materialId: 'satin_brass' }],
    });
    expect(pin.status).toBe(200);

    const pinned: CadSessionDto = pin.json.session;
    const [snapshot] = await env.handle.db
      .select()
      .from(cadSessions)
      .where(eq(cadSessions.id, session.id));
    const inputsReading = deferred();
    const resumeReads = deferred();
    let blocked = 0;
    const originalGet = storage.getObject.bind(storage);
    const get = vi.spyOn(storage, 'getObject').mockImplementation(async (key) => {
      if (key === snapshot!.currentStepKey || key === snapshot!.currentGlbKey) {
        if (++blocked === 2) inputsReading.release();
        await resumeReads.ready;
      }
      return originalGet(key);
    });
    const exportSheet = vi.spyOn(fake.client, 'exportSheet');
    const submitRender = vi.spyOn(fake.client, 'submitRender');
    const paths = { sheets: `${base}/sheets`, renders: `${base}/renders` };
    const sheet = env.api(env.adminToken, 'POST', paths.sheets, {
      expectedRevision: pinned.revisionId,
      format: 'svg',
      revision: 'B',
    });
    const render = env.api(env.adminToken, 'POST', paths.renders, {
      expectedRevision: pinned.revisionId,
    });

    try {
      await inputsReading.ready;
      const latest = await env.api(env.adminToken, 'POST', `${base}/ops`, {
        expectedRevision: pinned.revisionId,
        ops: [scale, { type: 'material_swap', partId: 'part_0', materialId: 'brushed_aluminum' }],
      });
      expect(latest.status).toBe(200);
      resumeReads.release();

      const [sheetResponse, renderResponse] = await Promise.all([sheet, render]);
      expect(sheetResponse).toMatchObject({
        status: 409,
        json: { error: { code: 'stale_cad_revision' } },
      });
      expect(renderResponse).toMatchObject({
        status: 201,
        json: { render: { revisionId: pinned.revisionId } },
      });
      const materials = {
        'part:part_0': { materialId: 'satin_brass' },
        'part:part_1': { materialId: 'opal_acrylic' },
      };
      expect(exportSheet).toHaveBeenCalledWith(
        expect.any(Buffer),
        materials,
        expect.objectContaining({ revision: 'B', modelRevision: pinned.revisionId }),
      );
      expect(exportSheet.mock.calls[0]![0].toString()).toContain('|OPS:1');
      expect(submitRender).toHaveBeenCalledWith(
        expect.objectContaining({
          glb: Buffer.from('glTF-REBUILT-1'),
          appliedMaterials: materials,
        }),
      );
      for (const path of Object.values(paths)) {
        expect(
          await env.api(env.adminToken, 'POST', path, { expectedRevision: pinned.revisionId }),
        ).toMatchObject({ status: 409, json: { error: { code: 'stale_cad_revision' } } });
      }
      expect(exportSheet).toHaveBeenCalledTimes(1);
      expect(submitRender).toHaveBeenCalledTimes(1);
      const listedSheets = await env.api(env.adminToken, 'GET', paths.sheets);
      const listedRenders = await env.api(env.adminToken, 'GET', paths.renders);
      expect(listedSheets.json.exports).toEqual([]);
      expect(listedRenders.json.renders).toMatchObject([
        { revisionId: pinned.revisionId, status: 'completed' },
      ]);
      expect((await artifact(listedRenders.json.renders[0].imageUrl)).statusCode).toBe(200);
    } finally {
      resumeReads.release();
      await Promise.all([sheet, render]);
      get.mockRestore();
      exportSheet.mockRestore();
      submitRender.mockRestore();
    }
  });

  it('reads legacy session keys and leaves the provenance of legacy exports and renders unknown', async () => {
    const { base, session } = await createSample();
    const currentStepKey = `cad/${projA}/${session.id}/current.step`;
    const currentGlbKey = `cad/${projA}/${session.id}/current.glb`;
    await storage.putObject(currentStepKey, Buffer.from('old STEP'));
    await storage.putObject(currentGlbKey, Buffer.from('old GLB'));
    await env.handle.db
      .update(cadSessions)
      .set({ currentStepKey, currentGlbKey })
      .where(eq(cadSessions.id, session.id));
    await env.handle.db.insert(cadExports).values({
      sessionId: session.id,
      projectId: projA,
      format: 'svg',
      filename: 'legacy.svg',
      projection: 'third_angle',
      sheetSize: 'A3',
      purpose: 'permit',
      fileKey: 'legacy.svg',
    });
    await env.handle.db.insert(renderJobs).values({
      sessionId: session.id,
      projectId: projA,
      computeJobId: 'legacy-render',
      preset: 'hero_three_quarter',
      status: 'completed',
      width: 1280,
      height: 720,
      samples: 48,
      imageKey: 'legacy.png',
    });
    const legacy = await env.api(env.adminToken, 'GET', base);
    expect(legacy.json.session.revisionId).toEqual(expect.any(String));
    expect((await artifact(legacy.json.session.stepUrl)).body).toBe('old STEP');
    expect((await artifact(legacy.json.session.glbUrl)).body).toBe('old GLB');
    const sheetList = await env.api(env.adminToken, 'GET', `${base}/sheets`);
    const renderList = await env.api(env.adminToken, 'GET', `${base}/renders`);
    expect(sheetList.json.exports).toMatchObject([{ revisionId: null }]);
    expect(renderList.json.renders).toMatchObject([{ revisionId: null }]);
    const rebuilt = await env.api(env.adminToken, 'POST', `${base}/ops`, {
      expectedRevision: legacy.json.session.revisionId,
      ops: [scale],
    });
    expect(rebuilt.status).toBe(200);
    expect(rebuilt.json.session.revisionId).not.toBe(legacy.json.session.revisionId);
    expect((await storage.getObject(currentStepKey))?.toString()).toBe('old STEP');
    expect((await storage.getObject(currentGlbKey))?.toString()).toBe('old GLB');
  });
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
    const revisionPath = `/v1/projects/${projA}/cad/sessions/${sessionId}/ops`;
    const ambiguous = await env.api(designer.tokens.accessToken, 'POST', revisionPath, {
      ops,
      expectedRevision: created.json.session.revisionId,
    });
    expect(ambiguous.status).toBe(400);

    let rebuilt = created;
    for (const op of ops) {
      rebuilt = await env.api(designer.tokens.accessToken, 'POST', revisionPath, {
        ops: [...rebuilt.json.session.ops, op],
        expectedRevision: rebuilt.json.session.revisionId,
      });
      expect(rebuilt.status).toBe(200);
    }
    expect(rebuilt.json.session.ops).toHaveLength(4);
    expect(rebuilt.json.session.metadata.appliedOpsCount).toBe(4);
    const reordered = await env.api(designer.tokens.accessToken, 'POST', revisionPath, {
      ops: rebuilt.json.session.ops.slice(1),
      expectedRevision: rebuilt.json.session.revisionId,
    });
    expect(reordered.status).toBe(400);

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
      {
        format: 'svg',
        projection: 'third_angle',
        sheetSize: 'A3',
        purpose: 'permit',
        expectedRevision: rebuilt.json.session.revisionId,
      },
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
      {
        preset: 'hero_three_quarter',
        width: 960,
        height: 540,
        samples: 24,
        expectedRevision: rebuilt.json.session.revisionId,
      },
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
      {
        preset: 'front_ortho',
        width: 960,
        height: 540,
        samples: 24,
        expectedRevision: rebuilt.json.session.revisionId,
      },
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
