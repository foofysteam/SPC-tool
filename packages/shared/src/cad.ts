import { z } from 'zod';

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

export const cadOpSchema = z.discriminatedUnion('type', [
  scaleOpSchema,
  materialSwapOpSchema,
  cutoutOpSchema,
  artworkOpSchema,
]);
export type CadOp = z.infer<typeof cadOpSchema>;

export const updateOpsSchema = z.object({
  ops: z.array(cadOpSchema).max(200),
});
export type UpdateOpsInput = z.infer<typeof updateOpsSchema>;

/** Add to a CAD write request to pin it to the session snapshot shown in the UI. */
export const cadRevisionPreconditionSchema = z.object({
  expectedRevision: z.string().min(1).max(128),
});
export type CadRevisionPrecondition = z.infer<typeof cadRevisionPreconditionSchema>;

export const createSampleSessionSchema = z.object({
  sampleId: z.enum(['channel_sign_plate', 'layered_lightbox', 'mounting_bracket']),
  name: z.string().min(1).max(160).optional(),
});

export const uploadStepSessionSchema = z.object({
  name: z.string().min(1).max(160),
  filename: z.string().min(1).max(200),
  stepBase64: z.string().min(16),
});

export interface PlanarFaceMetadata {
  faceId: string;
  partId: string;
  normal: [number, number, number];
  origin: [number, number, number];
  uAxis: [number, number, number];
  vAxis: [number, number, number];
  bounds2d: { uMin: number; uMax: number; vMin: number; vMax: number };
  areaMm2: number;
}

export interface PartMetadata {
  partId: string;
  name: string;
  materialId: string;
  customHex?: string | null;
  volumeMm3: number;
  surfaceAreaMm2: number;
  bbox: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
  planarFaces: PlanarFaceMetadata[];
}

export interface DfmIssue {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  partId?: string | null;
}

export interface CadMetadata {
  sourceUnits: string;
  units: 'mm';
  solidCount: number;
  planarFaceCount: number;
  bbox: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
  parts: PartMetadata[];
  faceMaterialOverrides: Record<string, { materialId: string; customHex?: string | null }>;
  uvDecals: Array<{
    opId: string;
    partId: string;
    faceId: string;
    source: string;
    text?: string | null;
    xMm: number;
    yMm: number;
    fontSizeMm: number;
    materialId: string;
    customHex?: string | null;
  }>;
  dfmIssues: DfmIssue[];
  appliedOpsCount: number;
  warnings: string[];
}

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

export const sheetExportRequestSchema = z.object({
  format: sheetExportFormatSchema.default('pdf'),
  projection: sheetProjectionSchema.default('third_angle'),
  sheetSize: sheetSizeSchema.default('A3'),
  purpose: z.enum(['permit', 'fabrication']).default('permit'),
  includeIsometric: z.boolean().default(true),
  title: z.string().min(1).max(160).optional(),
  projectName: z.string().min(1).max(160).optional(),
  clientName: z.string().min(1).max(160).optional(),
  revision: z.string().min(1).max(16).default('A'),
  author: z.string().min(1).max(120).optional(),
});
export type SheetExportRequest = z.infer<typeof sheetExportRequestSchema>;

export interface CadExportDto {
  id: string;
  sessionId: string;
  projectId: string;
  /** Null for sheets created before revision tracking. */
  revisionId: string | null;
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
