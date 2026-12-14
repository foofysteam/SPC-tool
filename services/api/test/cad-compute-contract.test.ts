import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateOpsSchema, type SheetSnapshot } from '@spc/shared';
import { HttpComputeClient } from '../src/compute-client';
import { createTestEnv } from './helpers';

afterEach(() => vi.unstubAllGlobals());

describe('CAD compute response validation', () => {
  it('rejects a worker success payload without the required CAD metadata', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          sourceSha256: 'a'.repeat(64),
          glbBase64: 'Z2xURg==',
          metadata: { sourceUnits: 'mm', bbox: { size: [600, 12, 220] } },
        }),
      ),
    );
    const compute = new HttpComputeClient('http://compute.test');
    await expect(compute.ingestStep('plate.step', Buffer.from('dummy'))).rejects.toMatchObject({
      status: 502,
      code: 'compute_invalid_response',
    });
  });

  it('does not admit unverified SVG geometry into the authored replay stack', () => {
    const svgContent = '<svg><rect width="20" height="10"/></svg>';
    const target = { partId: 'part_0', faceId: 'part_0_face_0', svgContent };
    for (const op of [
      { ...target, type: 'cutout', shape: 'svg' },
      { ...target, type: 'artwork', source: 'svg' },
    ]) {
      expect(updateOpsSchema.safeParse({ ops: [op] }).success).toBe(false);
    }
  });

  const snapshot: SheetSnapshot = {
    modelRevision: 'a'.repeat(64),
    partSchedule: [
      {
        partId: 'part_0',
        name: 'Panel',
        finish: 'satin brass',
        stock: 'Aluminum',
        thicknessMm: 2,
        screws: { mode: 'none' },
      },
    ],
  };

  it.each([
    ['wrong paper and mode', { paperSize: 'A3', sheetMode: 'permit' }],
    ['legacy worker', { partSchedule: undefined, modelRevision: undefined }],
    ['wrong CAD revision', { modelRevision: 'b'.repeat(64) }],
    ['wrong stock', { partSchedule: [{ ...snapshot.partSchedule[0], stock: 'Steel' }] }],
  ])('rejects sheet response: %s', async (_, mismatch) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          format: 'svg',
          fileBase64: 'PHN2Zy8+',
          meta: {
            contractVersion: 1,
            format: 'svg',
            artifactKind: 'scaled_drawing',
            scaleRatio: '1:4',
            units: 'mm',
            paperSize: 'A1',
            sheetMode: 'fabrication',
            projection: 'first_angle',
            title: 'Sample',
            revision: 'D',
            bboxMm: [600, 12, 220],
            views: {},
            ...snapshot,
            ...mismatch,
          },
        }),
      ),
    );
    const compute = new HttpComputeClient('http://compute.test');
    await expect(
      compute.exportSheet(
        Buffer.from('dummy'),
        {},
        {
          format: 'svg',
          sheetSize: 'A1',
          purpose: 'fabrication',
          projection: 'first_angle',
          title: 'Sample',
          revision: 'D',
          includeIsometric: false,
          ...snapshot,
        },
      ),
    ).rejects.toMatchObject({ status: 502, code: 'compute_invalid_response' });
  });
});

const workerUrl = process.env.SPC_CAD_TEST_WORKER_URL;

describe.skipIf(!workerUrl)('Fastify → live OCCT worker contract', () => {
  it('reports real geometry and produces a matching A1 fabrication drawing', async () => {
    const env = await createTestEnv({}, { computeClient: new HttpComputeClient(workerUrl!) });
    try {
      const { adminToken } = env;
      const org = await env.api(adminToken, 'POST', '/v1/admin/orgs', {
        name: 'CAD Contract',
        kind: 'client',
      });
      expect(org.status).toBe(201);
      const project = await env.api(adminToken, 'POST', '/v1/admin/projects', {
        name: 'Fixture Project',
        orgId: org.json.org.id,
      });
      expect(project.status).toBe(201);
      const root = `/v1/projects/${project.json.project.id}/cad/sessions`;
      const created = await env.api(adminToken, 'POST', `${root}/sample`, {
        sampleId: 'channel_sign_plate',
      });
      expect(created.status).toBe(201);
      const initial = created.json.session.metadata;
      expect(initial).toMatchObject({
        units: 'mm',
        sourceUnits: 'mm',
        warnings: expect.any(Array),
        dfmCoverage: {
          rulesVersion: expect.any(String),
          notChecked: expect.arrayContaining(['actual_led_cavity_depth']),
        },
      });
      const face = initial.parts[0].planarFaces[0];
      expect(face.bounds2d).toMatchObject({
        uMin: expect.any(Number),
        uMax: expect.any(Number),
        vMin: expect.any(Number),
        vMax: expect.any(Number),
      });

      const sessionUrl = `${root}/${created.json.session.id}`;
      const scaled = await env.api(adminToken, 'POST', `${sessionUrl}/ops`, {
        expectedRevision: created.json.session.revisionId,
        ops: [{ type: 'scale', mode: 'target_dims', targetX: 900, targetY: 18, targetZ: 330 }],
      });
      expect(scaled.status, JSON.stringify(scaled.json.error)).toBe(200);
      const scaledMeta = scaled.json.session.metadata;
      expect(scaledMeta.bbox.size).toEqual([900, 18, 330]);
      const scaledFace = scaledMeta.parts[0].planarFaces[0];
      const cut = await env.api(adminToken, 'POST', `${sessionUrl}/ops`, {
        expectedRevision: scaled.json.session.revisionId,
        ops: [
          ...scaled.json.session.ops,
          {
            type: 'cutout',
            partId: scaledFace.partId,
            faceId: scaledFace.faceId,
            shape: 'circle',
            xMm: 100,
            yMm: -30,
            diameterMm: 20,
            throughAll: false,
            depthMm: 2,
          },
        ],
      });
      expect(cut.status, JSON.stringify(cut.json.error)).toBe(200);
      const spec = {
        stock: 'Aluminum 5052',
        thicknessMm: 2.5,
        screws: { mode: 'specified', size: 'M4', lengthMm: 16, count: 8 },
      };
      const rebuilt = await env.api(adminToken, 'POST', `${sessionUrl}/ops`, {
        expectedRevision: cut.json.session.revisionId,
        ops: [...cut.json.session.ops, { type: 'part_spec', partId: scaledFace.partId, spec }],
      });
      expect(rebuilt.status, JSON.stringify(rebuilt.json.error)).toBe(200);
      expect(rebuilt.json.session.metadata.parts).toEqual(cut.json.session.metadata.parts);
      const volumeRemoved =
        scaledMeta.parts[0].volumeMm3 - rebuilt.json.session.metadata.parts[0].volumeMm3;
      expect(volumeRemoved).toBeCloseTo(200 * Math.PI, 1);
      const step = await env.app.inject({
        method: 'GET',
        url: `${sessionUrl}/step`,
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(step.statusCode).toBe(200);
      const reimported = await env.api(adminToken, 'POST', root, {
        filename: 'reimported.step',
        name: 'Reimported fixture',
        stepBase64: step.rawPayload.toString('base64'),
      });
      expect(reimported.status).toBe(201);
      expect(reimported.json.session.metadata.bbox.size).toEqual([900, 18, 330]);
      expect(reimported.json.session.metadata.parts[0].volumeMm3).toBe(
        rebuilt.json.session.metadata.parts[0].volumeMm3,
      );

      for (const format of ['svg', 'pdf'] as const) {
        const exported = await env.api(adminToken, 'POST', `${sessionUrl}/sheets`, {
          expectedRevision: rebuilt.json.session.revisionId,
          format,
          sheetSize: 'A1',
          projection: 'first_angle',
          purpose: 'fabrication',
          title: 'Offset Blind Hole',
          revision: 'C7',
          includeIsometric: false,
        });
        expect(exported.status, JSON.stringify(exported.json.error)).toBe(201);
        expect(exported.json.export).toMatchObject({
          format,
          sheetSize: 'A1',
          purpose: 'fabrication',
          projection: 'first_angle',
        });
        expect(exported.json.meta).toMatchObject({
          modelRevision: rebuilt.json.session.revisionId,
          partSchedule: [expect.objectContaining({ partId: scaledFace.partId, ...spec })],
          format,
          paperSize: 'A1',
          sheetMode: 'fabrication',
          projection: 'first_angle',
          title: 'Offset Blind Hole',
          revision: 'C7',
          scaleRatio: '1:2',
          units: 'mm',
        });
        const download = await env.app.inject({
          method: 'GET',
          url: `${sessionUrl}/sheets/${exported.json.export.id}`,
          headers: { authorization: `Bearer ${adminToken}` },
        });
        expect(download.statusCode).toBe(200);
        let drawing = download.rawPayload.toString('latin1');
        if (format === 'svg') {
          expect(drawing).toMatch(/width="841(?:\.0+)?mm" height="594(?:\.0+)?mm"/);
        } else {
          expect(drawing).toMatch(/\/MediaBox\s*\[\s*0 0 2383\.937 1683\.78\s*\]/);
          // ReportLab normally ASCII85 + Flate encodes its page stream. The fixture
          // also accepts an uncompressed stream if the backend is switched to one.
          const stream = /\/ASCII85Decode\s*\/FlateDecode[\s\S]+?stream\r?\n([\s\S]+?)~>/.exec(
            drawing,
          )?.[1];
          if (stream) {
            const compressed: number[] = [];
            for (const group of stream
              .replace(/\s/g, '')
              .replace(/z/g, '!!!!!')
              .match(/.{1,5}/g) ?? []) {
              const value = [...group.padEnd(5, 'u')].reduce(
                (sum, character) => sum * 85 + character.charCodeAt(0) - 33,
                0,
              );
              for (let i = 0; i < group.length - 1; i++)
                compressed.push((value >>> (24 - i * 8)) & 255);
            }
            drawing = inflateSync(Buffer.from(compressed)).toString('latin1');
          }
        }
        expect(drawing).toContain('FABRICATION HANDOFF');
        expect(drawing).toContain(`MODEL REV: ${rebuilt.json.session.revisionId.slice(0, 8)}`);
        expect(drawing).toContain(spec.stock);
        expect(drawing).toContain('2.5 mm');
        expect(drawing).toContain('M4 x 16 mm / qty 8');
        expect(drawing).toContain('Offset Blind Hole');
        expect(drawing).toContain('REV: C7');
        expect(drawing).toContain('1ST ANGLE PROJECTION');
        expect(drawing).toContain('SCALE: 1:2');
        expect(drawing).not.toContain('ISOMETRIC');
      }

      const listed = await env.api(
        adminToken,
        'GET',
        `${sessionUrl}/sheets?revision=${rebuilt.json.session.revisionId}`,
      );
      expect(listed.json.exports).toHaveLength(2);
      expect(listed.json.exports).toEqual(
        expect.arrayContaining([
          ...(['svg', 'pdf'] as const).map((format) =>
            expect.objectContaining({
              sheetSize: 'A1',
              purpose: 'fabrication',
              format,
              revisionId: rebuilt.json.session.revisionId,
              drawing: expect.objectContaining({
                paperSize: 'A1',
                sheetMode: 'fabrication',
                projection: 'first_angle',
                title: 'Offset Blind Hole',
                revision: 'C7',
                scaleRatio: '1:2',
              }),
            }),
          ),
        ]),
      );

      const shop = await env.api(adminToken, 'POST', `${sessionUrl}/sheets`, {
        expectedRevision: rebuilt.json.session.revisionId,
        format: 'dxf',
        sheetSize: 'A1',
        projection: 'first_angle',
        purpose: 'fabrication',
      });
      expect(shop.status, JSON.stringify(shop.json.error)).toBe(201);
      expect(shop.json.export.filename).toMatch(/-fabrication-model-space\.dxf$/);
      expect(shop.json.export.drawing).toMatchObject({
        modelRevision: rebuilt.json.session.revisionId,
        partSchedule: [expect.objectContaining({ partId: scaledFace.partId, ...spec })],
        artifactKind: 'model_space_projection',
        scaleRatio: '1:1',
        units: 'mm',
      });
    } finally {
      await env.close();
    }
  }, 45_000);
});
