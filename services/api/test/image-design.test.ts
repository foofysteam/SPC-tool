import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CadMetadata, CadOp, MaterialProfileDto, SampleStepDto } from '@spc/shared';
import type { ComputeClient } from '../src/compute-client';
import { LocalPrivateStorageDriver } from '../src/storage';
import { createTestEnv, type TestEnv } from './helpers';

function plateMeta(ops: CadOp[] = []): CadMetadata {
  return {
    sourceUnits: 'mm',
    units: 'mm',
    solidCount: 1,
    planarFaceCount: 1,
    bbox: { min: [0, 0, 0], max: [600, 12, 220], size: [600, 12, 220] },
    parts: [
      {
        partId: 'part_0',
        name: 'SignBackplate',
        materialId: 'brushed_aluminum',
        volumeMm3: 1000,
        surfaceAreaMm2: 1000,
        bbox: { min: [0, 0, 0], max: [600, 12, 220], size: [600, 12, 220] },
        planarFaces: [
          {
            faceId: 'part_0_face_0',
            partId: 'part_0',
            normal: [0, -1, 0],
            origin: [300, -27.5, 110],
            uAxis: [1, 0, 0],
            vAxis: [0, 0, 1],
            bounds2d: { uMin: -300, uMax: 300, vMin: -110, vMax: 110 },
            areaMm2: 132000,
          },
        ],
      },
    ],
    faceMaterialOverrides: {},
    uvDecals: [],
    dfmIssues: [],
    appliedOpsCount: ops.filter((op) => op.type !== 'part_spec').length,
    warnings: [],
  };
}

function lightboxMeta(ops: CadOp[] = []): CadMetadata {
  const plate = plateMeta(ops);
  return {
    ...plate,
    solidCount: 2,
    bbox: { min: [0, 0, 0], max: [500, 65, 240], size: [500, 65, 240] },
    parts: [
      {
        ...plate.parts[0]!,
        partId: 'part_0',
        name: 'LightboxCabinet',
        planarFaces: [
          {
            ...plate.parts[0]!.planarFaces[0]!,
            faceId: 'part_0_face_0',
            partId: 'part_0',
            origin: [250, -27.5, 120],
            areaMm2: 120000,
          },
        ],
      },
      {
        ...plate.parts[0]!,
        partId: 'part_1',
        name: 'AcrylicDiffuserFace',
        materialId: 'frosted_opal_acrylic',
        planarFaces: [
          {
            ...plate.parts[0]!.planarFaces[0]!,
            faceId: 'part_1_face_0',
            partId: 'part_1',
            origin: [250, -37.5, 120],
            bounds2d: { uMin: -230, uMax: 230, vMin: -100, vMax: 100 },
            areaMm2: 92000,
          },
        ],
      },
    ],
  };
}

const rebuildCalls: CadOp[][] = [];
const rebuiltByStep = new Map<string, { sampleId: string; ops: CadOp[] }>();

function applyOps(metadata: CadMetadata, ops: CadOp[]): CadMetadata {
  const next = structuredClone(metadata);
  for (const op of ops) {
    if (op.type === 'material_swap') {
      const part = next.parts.find((item) => item.partId === op.partId);
      if (part) part.materialId = op.materialId;
    }
  }
  next.appliedOpsCount = ops.filter((op) => op.type !== 'part_spec').length;
  return next;
}

function fakeCompute(): ComputeClient {
  const materials: MaterialProfileDto[] = [
    {
      id: 'brushed_aluminum',
      name: 'Brushed Aluminum',
      category: 'metal',
      baseColor: '#c8ced6',
      metallic: 0.9,
      roughness: 0.3,
      transmission: 0,
      ior: 1.45,
      subsurface: 0,
      clearcoat: 0,
      anisotropic: 0,
      emissiveStrength: 0,
      thicknessOptionsMm: [3],
      maxSheetMm: [1220, 2440],
      outdoorRated: true,
      notes: '',
    },
    {
      id: 'powder_coat_black',
      name: 'Powder Coat Black',
      category: 'paint',
      baseColor: '#1c1f26',
      metallic: 0.1,
      roughness: 0.4,
      transmission: 0,
      ior: 1.45,
      subsurface: 0,
      clearcoat: 0,
      anisotropic: 0,
      emissiveStrength: 0,
      thicknessOptionsMm: [2],
      maxSheetMm: [1220, 2440],
      outdoorRated: true,
      notes: '',
    },
    {
      id: 'frosted_opal_acrylic',
      name: 'Frosted Opal Acrylic',
      category: 'acrylic',
      baseColor: '#f4f7fb',
      metallic: 0,
      roughness: 0.4,
      transmission: 0.6,
      ior: 1.49,
      subsurface: 0.4,
      clearcoat: 0,
      anisotropic: 0,
      emissiveStrength: 0,
      thicknessOptionsMm: [5],
      maxSheetMm: [1220, 2440],
      outdoorRated: true,
      notes: '',
    },
  ];
  return {
    async getMaterials() {
      return materials;
    },
    async getSamples(): Promise<SampleStepDto[]> {
      return [];
    },
    async generateSample(sampleId: string) {
      const step = Buffer.from(`ISO-10303-21;SAMPLE:${sampleId};`);
      return {
        filename: `${sampleId}.step`,
        step,
        glb: Buffer.from('glTF-SAMPLE'),
        sourceSha256: `sha:${sampleId}`,
        metadata: sampleId === 'layered_lightbox' ? lightboxMeta() : plateMeta(),
      };
    },
    async ingestStep(_filename: string, step: Buffer) {
      const rebuilt = rebuiltByStep.get(step.toString('utf8'));
      if (!rebuilt) {
        throw new Error('ingestStep received a STEP that was not produced by rebuildCad');
      }
      return {
        sourceSha256: `sha-ingested:${rebuilt.sampleId}`,
        metadata: applyOps(
          rebuilt.sampleId === 'layered_lightbox' ? lightboxMeta() : plateMeta(),
          rebuilt.ops,
        ),
        glb: Buffer.from('glTF-ingest'),
      };
    },
    async rebuildCad(sourceStep: Buffer, ops: CadOp[]) {
      rebuildCalls.push(ops);
      const sampleId = sourceStep.toString('utf8').includes('layered_lightbox')
        ? 'layered_lightbox'
        : sourceStep.toString('utf8').includes('blank_box')
          ? 'blank_box'
          : sourceStep.toString('utf8').includes('blank_plate')
            ? 'blank_plate'
            : 'channel_sign_plate';
      const scale = ops.find((op) => op.type === 'scale');
      const metadata = applyOps(
        sampleId === 'layered_lightbox' ? lightboxMeta(ops) : plateMeta(ops),
        ops,
      );
      if (scale?.type === 'scale' && scale.mode === 'target_dims') {
        metadata.bbox.size = [scale.targetX ?? 1, scale.targetY ?? 1, scale.targetZ ?? 1];
      }
      const step = Buffer.from(`${sourceStep.toString('utf8')}|OPS:${ops.length}`);
      rebuiltByStep.set(step.toString('utf8'), { sampleId, ops });
      return {
        sourceSha256: `sha:${sampleId}`,
        metadata,
        step,
        glb: Buffer.from(`glTF-${ops.length}`),
      };
    },
    async exportSheet() {
      throw new Error('unused');
    },
    async submitRender() {
      throw new Error('unused');
    },
    async getRenderJob() {
      throw new Error('unused');
    },
    async cancelRenderJob() {
      throw new Error('unused');
    },
    async getRenderResult() {
      throw new Error('unused');
    },
  };
}

async function png(kind: 'flat' | 'dimensional') {
  if (kind === 'flat') {
    const plate = await sharp({
      create: { width: 520, height: 180, channels: 3, background: { r: 200, g: 206, b: 214 } },
    })
      .png()
      .toBuffer();
    const bar = await sharp({
      create: { width: 360, height: 22, channels: 3, background: { r: 31, g: 41, b: 51 } },
    })
      .png()
      .toBuffer();
    return sharp({
      create: { width: 600, height: 220, channels: 3, background: { r: 232, g: 236, b: 240 } },
    })
      .composite([
        { input: plate, left: 40, top: 20 },
        { input: bar, left: 120, top: 88 },
      ])
      .png()
      .toBuffer();
  }
  const canvas = sharp({
    create: { width: 500, height: 240, channels: 3, background: { r: 18, g: 22, b: 30 } },
  });
  const cabinet = await sharp({
    create: { width: 460, height: 200, channels: 3, background: { r: 28, g: 31, b: 38 } },
  })
    .png()
    .toBuffer();
  const face = await sharp({
    create: { width: 380, height: 130, channels: 3, background: { r: 244, g: 247, b: 251 } },
  })
    .png()
    .toBuffer();
  const bar = await sharp({
    create: { width: 260, height: 18, channels: 3, background: { r: 37, g: 99, b: 168 } },
  })
    .png()
    .toBuffer();
  return canvas
    .composite([
      { input: cabinet, left: 20, top: 20 },
      { input: face, left: 60, top: 55 },
      { input: bar, left: 120, top: 108 },
    ])
    .png()
    .toBuffer();
}

let env: TestEnv;
let projectId: string;
const storage = new LocalPrivateStorageDriver(':memory:', 'tests-only', 'http://localhost');

beforeAll(async () => {
  rebuildCalls.length = 0;
  rebuiltByStep.clear();
  env = await createTestEnv({}, { computeClient: fakeCompute(), storage });
  const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
    name: 'Image Org',
    kind: 'internal',
  });
  projectId = (
    await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Image Design',
      orgId: org.json.org.id,
    })
  ).json.project.id;
});

afterAll(async () => {
  await env.close();
});

describe('image to editable fabrication design', () => {
  it('proposes inferred data without treating it as confirmed manufacturing input', async () => {
    const image = await png('flat');
    const proposed = await env.api(
      env.adminToken,
      'POST',
      `/v1/projects/${projectId}/image-designs/propose`,
      {
        filename: 'dimensional-lightbox-concept.png',
        mimeType: 'image/png',
        dataBase64: image.toString('base64'),
      },
    );
    expect(proposed.status).toBe(201);
    expect(proposed.json.proposal.liveAi).toBe(false);
    expect(proposed.json.proposal.analyzer).toBe('deterministic-local');
    expect(proposed.json.proposal.inferred.productType).toBe('flat_sign');
    expect(proposed.json.proposal.inferred.productTypeReason).not.toMatch(/filename/i);
    expect(proposed.json.proposal.inferred.artworkText).toBeNull();
    expect(proposed.json.proposal.inferred.artworkRegions.length).toBeGreaterThan(0);
    expect(proposed.json.proposal.inferred.nestedFrame).toBe(false);
    expect(proposed.json.proposal.notice).toMatch(/does not determine exact geometry/);

    const refused = await env.api(
      env.adminToken,
      'POST',
      `/v1/projects/${projectId}/image-designs/build`,
      {
        assetId: proposed.json.proposal.assetId,
        productType: 'flat_sign',
        widthMm: 800,
        heightMm: 300,
        depthMm: 3,
        manufacturingConfirmed: false,
        parts: [
          {
            materialId: 'brushed_aluminum',
            spec: {
              stock: 'Aluminum sheet',
              thicknessMm: 3,
              screws: { mode: 'specified', size: 'M4 pan head', count: 4, lengthMm: 16 },
            },
          },
        ],
      },
    );
    expect(refused.status).toBe(400);
  });

  it('builds a confirmed dimensional model from a framed image', async () => {
    const image = await png('dimensional');
    const proposed = await env.api(
      env.adminToken,
      'POST',
      `/v1/projects/${projectId}/image-designs/propose`,
      {
        filename: 'flat-plate-concept.png',
        mimeType: 'image/png',
        dataBase64: image.toString('base64'),
      },
    );
    expect(proposed.status).toBe(201);
    expect(proposed.json.proposal.inferred.productType).toBe('dimensional_sign');
    expect(proposed.json.proposal.inferred.productTypeReason).not.toMatch(/filename/i);
    expect(proposed.json.proposal.inferred.nestedFrame).toBe(true);
    expect(proposed.json.proposal.inferred.artworkRegions.length).toBeGreaterThan(0);

    const built = await env.api(
      env.adminToken,
      'POST',
      `/v1/projects/${projectId}/image-designs/build`,
      {
        assetId: proposed.json.proposal.assetId,
        productType: 'dimensional_sign',
        widthMm: 900,
        heightMm: 400,
        depthMm: 80,
        artworkText: 'LOBBY',
        manufacturingConfirmed: true,
        parts: [
          {
            materialId: 'powder_coat_black',
            spec: {
              stock: 'Powder coated aluminum',
              thicknessMm: 2,
              screws: { mode: 'specified', size: 'M4 pan head', count: 4, lengthMm: 16 },
            },
          },
          {
            materialId: 'frosted_opal_acrylic',
            spec: { stock: 'Cast acrylic', thicknessMm: 5, screws: { mode: 'none' } },
          },
        ],
      },
    );
    expect(built.status).toBe(201);
    expect(built.json.session.ops.filter((op: CadOp) => op.type === 'part_spec')).toHaveLength(2);
    expect(built.json.session.sourceSha256).toMatch(/^sha-ingested:/);
    expect(
      built.json.session.metadata.parts.map((part: { materialId: string }) => part.materialId),
    ).toEqual(['powder_coat_black', 'frosted_opal_acrylic']);
    expect(
      built.json.session.metadata.dfmIssues.some(
        (issue: { code: string }) => issue.code === 'fabrication_not_checked',
      ),
    ).toBe(true);
    const artworkOps = rebuildCalls
      .flat()
      .filter((op): op is Extract<CadOp, { type: 'artwork' }> => op.type === 'artwork');
    expect(artworkOps.length).toBeGreaterThan(0);
    expect(artworkOps.every((op) => op.partId === 'part_1' && op.faceId === 'part_1_face_0')).toBe(
      true,
    );
    const materialOps = rebuildCalls
      .flat()
      .filter((op): op is Extract<CadOp, { type: 'material_swap' }> => op.type === 'material_swap');
    expect(materialOps.map((op) => [op.partId, op.materialId])).toEqual(
      expect.arrayContaining([
        ['part_0', 'powder_coat_black'],
        ['part_1', 'frosted_opal_acrylic'],
      ]),
    );
  });

  it('builds a confirmed blank plate from scratch without an image', async () => {
    const refused = await env.api(
      env.adminToken,
      'POST',
      `/v1/projects/${projectId}/designs/scratch`,
      {
        startingSolid: 'blank_plate',
        widthMm: 320,
        heightMm: 240,
        depthMm: 6,
        manufacturingConfirmed: false,
        parts: [
          {
            materialId: 'brushed_aluminum',
            spec: { stock: 'Aluminum sheet', thicknessMm: 3, screws: { mode: 'none' } },
          },
        ],
      },
    );
    expect(refused.status).toBe(400);

    const built = await env.api(
      env.adminToken,
      'POST',
      `/v1/projects/${projectId}/designs/scratch`,
      {
        startingSolid: 'blank_plate',
        name: 'Desk coaster blank',
        widthMm: 320,
        heightMm: 240,
        depthMm: 6,
        manufacturingConfirmed: true,
        parts: [
          {
            materialId: 'brushed_aluminum',
            spec: { stock: 'Aluminum sheet', thicknessMm: 3, screws: { mode: 'none' } },
          },
        ],
      },
    );
    expect(built.status).toBe(201);
    expect(built.json.session.name).toBe('Desk coaster blank');
    expect(built.json.session.sourceFilename).toBe('blank_plate-from-scratch.step');
    expect(rebuildCalls.at(-1)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'scale',
          mode: 'target_dims',
          targetX: 320,
          targetY: 6,
          targetZ: 240,
        }),
        expect.objectContaining({
          type: 'material_swap',
          partId: 'part_0',
          materialId: 'brushed_aluminum',
        }),
      ]),
    );
    expect(built.json.session.ops.filter((op: CadOp) => op.type === 'part_spec')).toHaveLength(1);
  });

  it('converts a compact non-sign image into an editable blank-plate model', async () => {
    const disc = await sharp({
      create: { width: 220, height: 220, channels: 3, background: { r: 214, g: 168, b: 92 } },
    })
      .png()
      .toBuffer();
    const mark = await sharp({
      create: { width: 70, height: 70, channels: 3, background: { r: 48, g: 36, b: 28 } },
    })
      .png()
      .toBuffer();
    const image = await sharp({
      create: { width: 360, height: 360, channels: 3, background: { r: 236, g: 239, b: 242 } },
    })
      .composite([
        { input: disc, left: 70, top: 70 },
        { input: mark, left: 145, top: 145 },
      ])
      .png()
      .toBuffer();
    const proposed = await env.api(
      env.adminToken,
      'POST',
      `/v1/projects/${projectId}/image-designs/propose`,
      {
        filename: 'generated-coaster.png',
        mimeType: 'image/png',
        dataBase64: image.toString('base64'),
      },
    );
    expect(proposed.status).toBe(201);
    expect(proposed.json.proposal.inferred.productType).toBe('flat_object');
    expect(proposed.json.proposal.inferred.artworkRegions.length).toBeGreaterThan(0);
    expect(proposed.json.proposal.notice).toMatch(/does not determine exact geometry/);

    const rebuildCount = rebuildCalls.length;
    const built = await env.api(
      env.adminToken,
      'POST',
      `/v1/projects/${projectId}/image-designs/build`,
      {
        assetId: proposed.json.proposal.assetId,
        productType: 'flat_object',
        widthMm: 180,
        heightMm: 180,
        depthMm: 6,
        manufacturingConfirmed: true,
        parts: [
          {
            materialId: 'brushed_aluminum',
            spec: { stock: 'Aluminum sheet', thicknessMm: 3, screws: { mode: 'none' } },
          },
        ],
      },
    );
    expect(built.status).toBe(201);
    expect(built.json.session.name).toMatch(/Flat object from generated-coaster/);
    expect(built.json.session.sourceFilename).toBe('flat-object-from-image.step');
    const artworkOps = rebuildCalls
      .slice(rebuildCount)
      .flat()
      .filter((op): op is Extract<CadOp, { type: 'artwork' }> => op.type === 'artwork');
    expect(artworkOps.some((op) => op.source === 'svg' && op.mode === 'emboss')).toBe(true);
    expect(built.json.session.ops.filter((op: CadOp) => op.type === 'part_spec')).toHaveLength(1);
  });
});
