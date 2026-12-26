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
            origin: [300, 0, 110],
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
      { ...plate.parts[0]!, partId: 'part_0', name: 'LightboxCabinet' },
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
          },
        ],
      },
    ],
  };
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
    async ingestStep() {
      throw new Error('unused');
    },
    async rebuildCad(sourceStep: Buffer, ops: CadOp[]) {
      const sampleId = sourceStep.toString('utf8').includes('layered_lightbox')
        ? 'layered_lightbox'
        : 'channel_sign_plate';
      const scale = ops.find((op) => op.type === 'scale');
      const metadata = sampleId === 'layered_lightbox' ? lightboxMeta(ops) : plateMeta(ops);
      if (scale?.type === 'scale' && scale.mode === 'target_dims') {
        metadata.bbox.size = [scale.targetX ?? 1, scale.targetY ?? 1, scale.targetZ ?? 1];
      }
      return {
        sourceSha256: `sha:${sampleId}`,
        metadata,
        step: Buffer.from(`${sourceStep.toString('utf8')}|OPS:${ops.length}`),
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
    return sharp({
      create: { width: 600, height: 220, channels: 3, background: { r: 200, g: 206, b: 214 } },
    })
      .png()
      .toBuffer();
  }
  const canvas = sharp({
    create: { width: 500, height: 240, channels: 3, background: { r: 28, g: 31, b: 38 } },
  });
  const face = await sharp({
    create: { width: 420, height: 170, channels: 3, background: { r: 244, g: 247, b: 251 } },
  })
    .png()
    .toBuffer();
  return canvas
    .composite([{ input: face, left: 40, top: 35 }])
    .png()
    .toBuffer();
}

let env: TestEnv;
let projectId: string;
const storage = new LocalPrivateStorageDriver(':memory:', 'tests-only', 'http://localhost');

beforeAll(async () => {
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
        filename: 'lobby-flat-plate.png',
        mimeType: 'image/png',
        dataBase64: image.toString('base64'),
      },
    );
    expect(proposed.status).toBe(201);
    expect(proposed.json.proposal.liveAi).toBe(false);
    expect(proposed.json.proposal.analyzer).toBe('deterministic-local');
    expect(proposed.json.proposal.inferred.productType).toBe('flat_sign');
    expect(proposed.json.proposal.inferred.artworkText).toBeNull();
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
        filename: 'halo-lightbox.png',
        mimeType: 'image/png',
        dataBase64: image.toString('base64'),
      },
    );
    expect(proposed.status).toBe(201);
    expect(proposed.json.proposal.inferred.productType).toBe('dimensional_sign');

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
    expect(built.json.session.ops.some((op: CadOp) => op.type === 'scale')).toBe(true);
    expect(built.json.session.ops.filter((op: CadOp) => op.type === 'part_spec')).toHaveLength(2);
    expect(built.json.session.metadata.bbox.size).toEqual([900, 80, 400]);
  });
});
