import { z } from 'zod';
import {
  conceptDimensionSourceSchema,
  type ConceptDimensionSource,
  type ScaleCalibrationResult,
} from './calibration';
import type { InferredImageDesign } from './image-design';
import type { DfmCheckInput, DfmReport } from './dfm';
import { screwSpecSchema, stockThicknessSchema } from './fabrication';
import { SHOP_PROCESSES, type ShopProcessId } from './kb';
import type { ModelProviderId } from './model-router';

export const ASSET_KINDS = [
  'site_photo',
  'brand_logo',
  'style_ref',
  'brand_pdf',
  'generated_concept',
  'true_scale_svg',
  'true_scale_dxf',
  'pdf_page_preview',
  'geometry_guide',
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

// Keep these output bounds in sync with services/compute/spc_compute/pdf_ingest.py.
const pdfTableCellSchema = z
  .string()
  .min(1)
  .max(240)
  .refine((value) => [...value].length <= 120 && !value.includes('\0'))
  .nullable();
export const pdfTableExtractionSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('complete'),
    tables: z
      .array(z.object({ rows: z.array(z.array(pdfTableCellSchema).min(1).max(8)).min(1).max(12) }))
      .max(3),
    truncated: z.boolean(),
  }),
  z.object({ status: z.literal('unavailable') }),
]);
export type PdfTableExtraction = z.infer<typeof pdfTableExtractionSchema>;

export interface PdfPageSummary {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  textPreview: string;
  extractedColorsHex: string[];
  fonts: string[];
  imageCount: number;
  thumbnailAssetId?: string;
  thumbnailUrl?: string;
  /** Omitted for preview-only requests and briefs saved before table extraction. */
  tableExtraction?: PdfTableExtraction;
}

export interface PdfExtractedBrief {
  brandName?: string;
  colorsHex: string[];
  typography: string[];
  dimensionsMentioned: string[];
  materialCues: string[];
  summary: string;
  extractedBy: string;
  warning?: string;
}

export interface PdfIngestMetadata {
  pageCount: number;
  selectedPages: number[];
  pages: PdfPageSummary[];
  brief?: PdfExtractedBrief;
  workerEngine: string;
  ingestedAt: string;
}

export interface AssetMetadata {
  calibration?: ScaleCalibrationResult;
  generatedArtifactIds?: {
    svgAssetId?: string;
    dxfAssetId?: string;
  };
  pdf?: PdfIngestMetadata;
  sourceAssetId?: string;
  conceptId?: string;
  notes?: string;
  imageDesign?: {
    analyzer: 'deterministic-local';
    liveAi: false;
    inferred: InferredImageDesign;
  };
}

export interface AssetDto {
  id: string;
  projectId: string;
  orgId: string;
  uploadedBy: string;
  kind: AssetKind;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  widthPx: number | null;
  heightPx: number | null;
  status: 'pending_upload' | 'ready' | 'processing' | 'failed';
  metadata: AssetMetadata | null;
  signedUrl: string | null;
  signedUrlExpiresAt: string | null;
  createdAt: string;
}

export const createUploadUrlSchema = z.object({
  kind: z.enum(ASSET_KINDS),
  filename: z.string().min(1).max(240),
  mimeType: z.string().min(3).max(120),
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(25 * 1024 * 1024),
  widthPx: z.number().int().positive().max(32_000).optional(),
  heightPx: z.number().int().positive().max(32_000).optional(),
});
export type CreateUploadUrlInput = z.infer<typeof createUploadUrlSchema>;

export const directUploadSchema = z.object({
  kind: z.enum(ASSET_KINDS),
  filename: z.string().min(1).max(240),
  mimeType: z.string().min(3).max(120),
  dataBase64: z.string().min(1),
  widthPx: z.number().int().positive().max(32_000).optional(),
  heightPx: z.number().int().positive().max(32_000).optional(),
});
export type DirectUploadInput = z.infer<typeof directUploadSchema>;

export const ingestPdfRequestSchema = z.object({
  selectedPages: z.array(z.number().int().positive()).max(12).optional(),
  synthesizeBrief: z.boolean().optional().default(true),
});
export type IngestPdfRequest = z.infer<typeof ingestPdfRequestSchema>;

export const generateConceptRequestSchema = z.object({
  prompt: z.string().min(3).max(2000),
  preferredProvider: z.enum(['auto', 'gemini', 'openai']).optional().default('auto'),
  aspectRatio: z.enum(['1:1', '4:3', '3:4', '16:9', '9:16']).optional().default('16:9'),
  archetypeId: z.string().min(1),
  environment: z.enum(['indoor', 'outdoor']),
  materialId: z.string().min(1),
  thicknessMm: stockThicknessSchema,
  screws: screwSpecSchema.optional(),
  finishId: z.string().min(1),
  ledModuleId: z.string().nullable().optional(),
  dimensionsMm: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    depth: z.number().positive(),
  }),
  dimensionSource: conceptDimensionSourceSchema.optional(),
  processIds: z.array(z.enum(SHOP_PROCESSES)).min(1).optional(),
  allowSeamSplit: z.boolean().optional(),
  sitePhotoAssetId: z.string().uuid().nullable().optional(),
  siteMaskDataUrl: z.string().max(1_500_000).nullable().optional(),
  brandLogoAssetIds: z.array(z.string().uuid()).max(4).optional().default([]),
  styleRefAssetIds: z.array(z.string().uuid()).max(4).optional().default([]),
  brandPdfAssetId: z.string().uuid().nullable().optional(),
  selectedPdfPages: z.array(z.number().int().positive()).max(8).optional().default([]),
  compileOnly: z.boolean().optional().default(false),
});
export type GenerateConceptRequest = z.infer<typeof generateConceptRequestSchema>;

export interface ConceptDto {
  id: string;
  projectId: string;
  createdBy: string;
  prompt: string;
  compiledPrompt: string;
  negativeConstraints: string;
  provider: ModelProviderId | null;
  model: string | null;
  promptCompiler: string;
  kbVersion: number;
  status: 'completed' | 'compiled_only' | 'failed';
  errorCode: string | null;
  errorMessage: string | null;
  imageAssetId: string | null;
  imageUrl: string | null;
  dfmReport: DfmReport;
  referenceSummary: {
    sitePhotoAssetId: string | null;
    brandLogoAssetIds: string[];
    styleRefAssetIds: string[];
    brandPdfAssetId: string | null;
    selectedPdfPages: number[];
    processIds: ShopProcessId[];
    /** Effective inputs used for DFM and generation; absent on older concepts. */
    shopSpec?: DfmCheckInput;
    /** Optional when reading concepts recorded before dimension provenance was captured. */
    dimensionsMm?: GenerateConceptRequest['dimensionsMm'];
    dimensionSource?: ConceptDimensionSource;
  };
  createdAt: string;
}
