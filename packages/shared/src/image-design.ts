import { z } from 'zod';
import { fabricationSpecSchema } from './fabrication';

export const IMAGE_DESIGN_NOTICE =
  'A photo or generated image does not determine exact geometry, hidden construction, or surveyed size. Studio proposes a starting CAD solid from the visible pixels. Confirm real dimensions, materials, thickness and hardware before manufacturing use. One image cannot reconstruct a complete 3D model.';

export const imageDesignProductTypeSchema = z.enum([
  'flat_sign',
  'dimensional_sign',
  'flat_object',
  'dimensional_object',
]);
export type ImageDesignProductType = z.infer<typeof imageDesignProductTypeSchema>;

export const scratchStartingSolidSchema = z.enum(['blank_plate', 'blank_box']);
export type ScratchStartingSolid = z.infer<typeof scratchStartingSolidSchema>;

export const imageDesignAnalyzerSchema = z.literal('deterministic-local');
export type ImageDesignAnalyzer = z.infer<typeof imageDesignAnalyzerSchema>;

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const mm = z.number().positive().max(25000);
const unit = z.number().min(0).max(1);

export const imageDesignRegionSchema = z
  .object({
    x: unit,
    y: unit,
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
    colorHex: hexColor,
  })
  .strict()
  .refine((region) => region.x + region.width <= 1, {
    message: 'Region exceeds the face width.',
    path: ['width'],
  })
  .refine((region) => region.y + region.height <= 1, {
    message: 'Region exceeds the face height.',
    path: ['height'],
  });
export type ImageDesignRegion = z.infer<typeof imageDesignRegionSchema>;

export const imageDesignBoundsSchema = z
  .object({
    x: z.number().int().min(0),
    y: z.number().int().min(0),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict();
export type ImageDesignBounds = z.infer<typeof imageDesignBoundsSchema>;

export const inferredImageDesignSchema = z
  .object({
    productType: imageDesignProductTypeSchema,
    productTypeReason: z.string().min(1).max(400),
    assumedWidthMm: mm,
    widthMm: mm,
    heightMm: mm,
    depthMm: mm,
    colorsHex: z.array(hexColor).max(6),
    artworkText: z.null(),
    artworkRegions: z.array(imageDesignRegionSchema).max(8),
    signBoundsPx: imageDesignBoundsSchema,
    faceBoundsPx: imageDesignBoundsSchema,
    outline: z.enum(['rectangle', 'rounded_rectangle']),
    nestedFrame: z.boolean(),
    suggestedMaterials: z
      .array(
        z
          .object({
            role: z.string().min(1).max(40),
            materialId: z.string().min(1).max(128),
            stock: z.string().min(1).max(40),
            thicknessMm: z.number().positive().max(1000),
          })
          .strict(),
      )
      .min(1)
      .max(4),
    suggestedHardware: z.string().min(1).max(200),
  })
  .strict();
export type InferredImageDesign = z.infer<typeof inferredImageDesignSchema>;

export const proposeImageDesignSchema = z
  .object({
    filename: z.string().min(1).max(240),
    mimeType: z.string().min(3).max(120),
    dataBase64: z.string().min(1),
  })
  .strict();
export type ProposeImageDesignInput = z.infer<typeof proposeImageDesignSchema>;

export const confirmImageDesignPartSchema = z
  .object({
    materialId: z.string().min(1).max(128),
    spec: fabricationSpecSchema,
  })
  .strict();
export type ConfirmImageDesignPart = z.infer<typeof confirmImageDesignPartSchema>;

export const buildImageDesignSchema = z
  .object({
    assetId: z.string().uuid(),
    productType: imageDesignProductTypeSchema,
    widthMm: mm,
    heightMm: mm,
    depthMm: mm,
    artworkText: z.string().trim().min(1).max(200).optional(),
    parts: z.array(confirmImageDesignPartSchema).min(1).max(4),
    manufacturingConfirmed: z.literal(true),
  })
  .strict();
export type BuildImageDesignInput = z.infer<typeof buildImageDesignSchema>;

export const createScratchDesignSchema = z
  .object({
    startingSolid: scratchStartingSolidSchema,
    name: z.string().trim().min(1).max(160).optional(),
    widthMm: mm,
    heightMm: mm,
    depthMm: mm,
    parts: z.array(confirmImageDesignPartSchema).min(1).max(4),
    manufacturingConfirmed: z.literal(true),
  })
  .strict();
export type CreateScratchDesignInput = z.infer<typeof createScratchDesignSchema>;

export interface ImageDesignProposalDto {
  assetId: string;
  filename: string;
  mimeType: string;
  widthPx: number;
  heightPx: number;
  analyzer: ImageDesignAnalyzer;
  liveAi: false;
  notice: string;
  inferred: InferredImageDesign;
}

export const SAMPLE_FOR_PRODUCT: Record<
  ImageDesignProductType,
  'channel_sign_plate' | 'layered_lightbox' | 'blank_plate' | 'blank_box'
> = {
  flat_sign: 'channel_sign_plate',
  dimensional_sign: 'layered_lightbox',
  flat_object: 'blank_plate',
  dimensional_object: 'blank_box',
};

export function sampleIdForProduct(productType: ImageDesignProductType) {
  return SAMPLE_FOR_PRODUCT[productType];
}

export function isSignProduct(productType: ImageDesignProductType) {
  return productType === 'flat_sign' || productType === 'dimensional_sign';
}

export function isDimensionalProduct(productType: ImageDesignProductType) {
  return productType === 'dimensional_sign' || productType === 'dimensional_object';
}

export function defaultDepthMmForProduct(productType: ImageDesignProductType) {
  if (productType === 'dimensional_sign') return 65;
  if (productType === 'dimensional_object') return 80;
  if (productType === 'flat_object') return 8;
  return 12;
}

export function productTypeLabel(productType: ImageDesignProductType) {
  switch (productType) {
    case 'flat_sign':
      return 'Flat sign';
    case 'dimensional_sign':
      return 'Dimensional sign';
    case 'flat_object':
      return 'Flat object';
    case 'dimensional_object':
      return 'Dimensional object';
  }
}

export function artworkPlacementFromRegion(
  region: ImageDesignRegion,
  faceWidthMm: number,
  faceHeightMm: number,
) {
  const x = Math.min(Math.max(region.x, 0), 1);
  const y = Math.min(Math.max(region.y, 0), 1);
  const width = Math.min(region.width, 1 - x);
  const height = Math.min(region.height, 1 - y);
  const widthMm = Math.max(1, width * faceWidthMm);
  const heightMm = Math.max(1, height * faceHeightMm);
  return {
    widthMm,
    heightMm,
    xMm: (x + width / 2 - 0.5) * faceWidthMm,
    yMm: (0.5 - (y + height / 2)) * faceHeightMm,
    svgContent: `<svg xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${widthMm.toFixed(2)}" height="${heightMm.toFixed(2)}" fill="${region.colorHex}"/></svg>`,
  };
}
