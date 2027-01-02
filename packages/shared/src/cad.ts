import { z } from 'zod';
import { fabricationSpecSchema, type FabricationSpec } from './fabrication';

export interface MaterialProfileDto {
  id: string;
  name: string;
  category: 'metal' | 'acrylic' | 'led' | 'paint' | 'substrate';
  baseColor: string;
  metallic: number;
  roughness: number;
  transmission: number;
  ior: number;
  subsurface: number;
  clearcoat: number;
  anisotropic: number;
  emissiveColor?: string | null;
  emissiveStrength: number;
  thicknessOptionsMm: number[];
  maxSheetMm: [number, number];
  outdoorRated: boolean;
  notes: string;
}

export interface SampleStepDto {
  id: string;
  name: string;
  description: string;
  defaultTitle?: string;
}

export const scaleOpSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  type: z.literal('scale'),
  mode: z.enum(['uniform', 'axis', 'target_dims']).default('uniform'),
  factor: z.number().positive().max(100).optional(),
  fx: z.number().positive().max(100).optional(),
  fy: z.number().positive().max(100).optional(),
  fz: z.number().positive().max(100).optional(),
  targetX: z.number().positive().max(25000).optional(),
  targetY: z.number().positive().max(25000).optional(),
  targetZ: z.number().positive().max(25000).optional(),
});

export const materialSwapOpSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  type: z.literal('material_swap'),
  partId: z.string().min(1).max(128).optional(),
  faceId: z.string().min(1).max(128).optional(),
  materialId: z.string().min(1).max(128),
  customHex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
});

export const cutoutOpSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  type: z.literal('cutout'),
  partId: z.string().min(1).max(128),
  faceId: z.string().min(1).max(128),
  shape: z.enum(['circle', 'rect', 'rounded_rect', 'slot', 'hole_pattern', 'svg']),
  xMm: z.number().min(-25000).max(25000).default(0),
  yMm: z.number().min(-25000).max(25000).default(0),
  diameterMm: z.number().positive().max(10000).optional(),
  widthMm: z.number().positive().max(10000).optional(),
  heightMm: z.number().positive().max(10000).optional(),
  cornerRadiusMm: z.number().min(0).max(1000).optional(),
  lengthMm: z.number().positive().max(10000).optional(),
  throughAll: z.boolean().default(true),
  depthMm: z.number().positive().max(5000).optional(),
  cols: z.number().int().min(1).max(50).optional(),
  rows: z.number().int().min(1).max(50).optional(),
  pitchXMm: z.number().positive().max(5000).optional(),
  pitchYMm: z.number().positive().max(5000).optional(),
  svgContent: z.string().max(512_000).optional(),
});

export const artworkOpSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  type: z.literal('artwork'),
  partId: z.string().min(1).max(128),
  faceId: z.string().min(1).max(128),
  source: z.enum(['text', 'svg']).default('text'),
  mode: z.enum(['emboss', 'deboss', 'mounted_layer', 'uv_decal']).default('emboss'),
  text: z.string().min(1).max(200).optional(),
  fontSizeMm: z.number().positive().max(5000).default(40),
  svgContent: z.string().max(512_000).optional(),
  xMm: z.number().min(-25000).max(25000).default(0),
  yMm: z.number().min(-25000).max(25000).default(0),
  widthMm: z.number().positive().max(10000).optional(),
  heightMm: z.number().positive().max(10000).optional(),
  depthMm: z.number().positive().max(500).default(3),
  materialId: z.string().min(1).max(128).optional(),
  customHex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
});

export const partSpecOpSchema = z.strictObject({
  id: z.string().min(1).max(64).optional(),
  type: z.literal('part_spec'),
  partId: z.string().min(1).max(128),
  spec: fabricationSpecSchema,
});

export const cadOpSchema = z.discriminatedUnion('type', [
  scaleOpSchema,
  materialSwapOpSchema,
  cutoutOpSchema,
  artworkOpSchema,
  partSpecOpSchema,
]);
export type CadOp = z.infer<typeof cadOpSchema>;

/** Each edit replaces the complete spec. Undo replays the remaining history. */
export function partSpecsFor(ops: CadOp[]): Map<string, FabricationSpec> {
  const specs = new Map<string, FabricationSpec>();
  for (const op of ops) {
    if (op.type === 'part_spec') specs.set(op.partId, op.spec);
  }
  return specs;
}

export const updateOpsSchema = z.object({
  ops: z
    .array(
      cadOpSchema.refine(
        (op) =>
          !(op.type === 'cutout' && op.shape === 'svg') &&
          !(op.type === 'artwork' && op.source === 'svg'),
        'SVG CAD operations are unavailable until SVG geometry import is verified.',
      ),
    )
    .max(200),
});
export type UpdateOpsInput = z.infer<typeof updateOpsSchema>;

/** Add to a CAD write request to pin it to the session snapshot shown in the UI. */
export const cadRevisionPreconditionSchema = z.object({
  expectedRevision: z.string().min(1).max(128),
});
export type CadRevisionPrecondition = z.infer<typeof cadRevisionPreconditionSchema>;

export const createSampleSessionSchema = z.object({
  sampleId: z.enum([
    'channel_sign_plate',
    'layered_lightbox',
    'mounting_bracket',
    'blank_plate',
    'blank_box',
  ]),
  name: z.string().min(1).max(160).optional(),
});

export const uploadStepSessionSchema = z.object({
  name: z.string().min(1).max(160),
  filename: z.string().min(1).max(200),
  stepBase64: z.string().min(16),
});

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const bboxSchema = z.object({
  min: vec3,
  max: vec3,
  size: vec3,
  center: vec3.optional(),
});
const materialAssignmentSchema = z.object({
  materialId: z.string().min(1),
  customHex: z.string().nullable().optional(),
});
const planarFaceMetadataSchema = z.object({
  faceId: z.string().min(1),
  partId: z.string().min(1),
  normal: vec3,
  origin: vec3,
  uAxis: vec3,
  vAxis: vec3,
  bounds2d: z
    .object({
      uMin: z.number(),
      uMax: z.number(),
      vMin: z.number(),
      vMax: z.number(),
    })
    .refine((b) => b.uMin <= b.uMax && b.vMin <= b.vMax),
  areaMm2: z.number().nonnegative(),
  centroid: vec3.optional(),
});
export type PlanarFaceMetadata = z.infer<typeof planarFaceMetadataSchema>;

const partMetadataSchema = materialAssignmentSchema.extend({
  partId: z.string().min(1),
  name: z.string(),
  volumeMm3: z.number().nonnegative(),
  surfaceAreaMm2: z.number().nonnegative(),
  bbox: bboxSchema,
  planarFaces: z.array(planarFaceMetadataSchema),
  bboxSize: vec3.optional(),
  centroid: vec3.optional(),
  faceIds: z.array(z.string()).optional(),
});
export type PartMetadata = z.infer<typeof partMetadataSchema>;

const dfmIssueSchema = z.object({
  severity: z.enum(['info', 'warning', 'error']),
  code: z.string().min(1),
  message: z.string().min(1),
  partId: z.string().nullable().optional(),
  opId: z.string().nullable().optional(),
  process: z.string().optional(),
  fixHint: z.string().optional(),
});
export type DfmIssue = z.infer<typeof dfmIssueSchema>;

const cadMetadataSchema = z.object({
  contractVersion: z.literal(1).optional(),
  sourceUnits: z.string().min(1),
  units: z.literal('mm'),
  solidCount: z.number().int().nonnegative(),
  planarFaceCount: z.number().int().nonnegative(),
  bbox: bboxSchema,
  parts: z.array(partMetadataSchema),
  faceMaterialOverrides: z.record(z.string(), materialAssignmentSchema),
  uvDecals: z.array(
    materialAssignmentSchema.extend({
      opId: z.string().min(1),
      partId: z.string().min(1),
      faceId: z.string().min(1),
      source: z.enum(['text', 'svg']),
      text: z.string().nullable().optional(),
      xMm: z.number(),
      yMm: z.number(),
      fontSizeMm: z.number().positive(),
    }),
  ),
  dfmIssues: z.array(dfmIssueSchema),
  dfmCoverage: z
    .object({
      rulesVersion: z.string().min(1),
      notChecked: z.array(z.string().min(1)).min(1),
    })
    .optional(),
  appliedOpsCount: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
  volumeMm3: z.number().nonnegative().optional(),
  surfaceAreaMm2: z.number().nonnegative().optional(),
  planarFaces: z.array(planarFaceMetadataSchema).optional(),
  appliedMaterials: z.record(z.string(), materialAssignmentSchema).optional(),
});
export type CadMetadata = z.infer<typeof cadMetadataSchema>;

// The live worker must include coverage and version even though pre-contract rows
// and other CadMetadata callers may not have those fields.
export const cadComputeMetadataSchema = cadMetadataSchema.required({
  contractVersion: true,
  dfmCoverage: true,
  volumeMm3: true,
  surfaceAreaMm2: true,
  planarFaces: true,
  appliedMaterials: true,
});

export interface CadSessionDto {
  id: string;
  projectId: string;
  revisionId: string;
  name: string;
  sourceFilename: string;
  sourceSha256: string;
  ops: CadOp[];
  metadata: CadMetadata;
  glbUrl: string;
  stepUrl: string;
  sourceStepUrl: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const sheetExportFormatSchema = z.enum(['dxf', 'pdf', 'svg']);
export type SheetExportFormat = z.infer<typeof sheetExportFormatSchema>;

export const sheetProjectionSchema = z.enum(['third_angle', 'first_angle']);
export type SheetProjection = z.infer<typeof sheetProjectionSchema>;

export const sheetSizeSchema = z.enum(['A3', 'A2', 'A1', 'ANSI_C', 'ANSI_D']);
export type SheetSize = z.infer<typeof sheetSizeSchema>;

const sheetPurposeSchema = z.enum(['permit', 'fabrication']);
export const sheetExportRequestSchema = z.object({
  format: sheetExportFormatSchema.default('pdf'),
  projection: sheetProjectionSchema.default('third_angle'),
  sheetSize: sheetSizeSchema.default('A3'),
  purpose: sheetPurposeSchema.default('permit'),
  includeIsometric: z.boolean().default(true),
  title: z.string().min(1).max(160).optional(),
  projectName: z.string().min(1).max(160).optional(),
  clientName: z.string().min(1).max(160).optional(),
  revision: z.string().min(1).max(16).default('A'),
  author: z.string().min(1).max(120).optional(),
});
export type SheetExportRequest = z.infer<typeof sheetExportRequestSchema>;

// Only the API supplies these values, from the same revision as the STEP bytes.
const sheetSnapshotSchema = z.object({
  modelRevision: z.string().regex(/^[a-f0-9]{64}$/),
  partSchedule: z
    .array(
      fabricationSpecSchema.safeExtend({
        partId: z.string().min(1),
        name: z.string().min(1),
        finish: z.string().min(1),
      }),
    )
    .min(1),
});
export type SheetSnapshot = z.infer<typeof sheetSnapshotSchema>;

export const sheetComputeMetadataSchema = sheetSnapshotSchema.extend({
  contractVersion: z.literal(1),
  format: sheetExportFormatSchema,
  scaleRatio: z.string().regex(/^1:[1-9]\d*(\.\d+)?$/),
  units: z.literal('mm'),
  paperSize: sheetSizeSchema.nullable(),
  sheetMode: sheetPurposeSchema,
  projection: sheetProjectionSchema,
  title: z.string().min(1),
  revision: z.string().min(1),
  artifactKind: z.enum(['scaled_drawing', 'model_space_projection']),
  bboxMm: vec3,
  views: z.record(
    z.string(),
    z.object({ widthMm: z.number().nonnegative(), heightMm: z.number().nonnegative() }),
  ),
  svgPreview: z.string().optional(),
});

// Legacy drawing rows predate the schedule. New worker responses require both fields.
export const persistedDrawingSchema = sheetComputeMetadataSchema
  .omit({ svgPreview: true })
  .partial({ modelRevision: true, partSchedule: true });
export type PersistedDrawing = z.infer<typeof persistedDrawingSchema>;

export interface CadExportDto {
  id: string;
  sessionId: string;
  projectId: string;
  /** Null for sheets created before revision tracking. */
  revisionId: string | null;
  /** Null for drawings created before worker metadata was persisted. */
  drawing: PersistedDrawing | null;
  format: SheetExportFormat;
  filename: string;
  projection: SheetProjection;
  sheetSize: SheetSize;
  purpose: 'permit' | 'fabrication';
  downloadUrl: string;
  createdAt: string;
}

export const renderPresetSchema = z.enum([
  'hero_three_quarter',
  'front_ortho',
  'detail_closeup',
  'wall_backdrop',
  'transparent_png',
]);
export type RenderPreset = z.infer<typeof renderPresetSchema>;

export const renderJobRequestSchema = z.object({
  preset: renderPresetSchema.default('hero_three_quarter'),
  width: z.number().int().min(160).max(3840).default(1280),
  height: z.number().int().min(120).max(2160).default(720),
  samples: z.number().int().min(4).max(512).default(48),
});
export type RenderJobRequest = z.infer<typeof renderJobRequestSchema>;

export interface RenderJobDto {
  id: string;
  sessionId: string;
  projectId: string;
  /** Null for renders created before revision tracking. */
  revisionId: string | null;
  preset: RenderPreset;
  width: number;
  height: number;
  samples: number;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progressPct: number;
  stage: string;
  cacheHit: boolean;
  error: string | null;
  imageUrl: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}
