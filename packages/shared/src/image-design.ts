import { z } from 'zod';
import { fabricationSpecSchema } from './fabrication';

export const IMAGE_DESIGN_NOTICE =
  'A photo or generated image does not determine exact geometry, hidden construction, or surveyed size. Studio proposes a starting CAD template from local image reading. Confirm real dimensions, materials, thickness and hardware before manufacturing use.';

export const imageDesignProductTypeSchema = z.enum(['flat_sign', 'dimensional_sign']);
export type ImageDesignProductType = z.infer<typeof imageDesignProductTypeSchema>;

export const imageDesignAnalyzerSchema = z.literal('deterministic-local');
export type ImageDesignAnalyzer = z.infer<typeof imageDesignAnalyzerSchema>;

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const mm = z.number().positive().max(25000);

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
  'channel_sign_plate' | 'layered_lightbox'
> = {
  flat_sign: 'channel_sign_plate',
  dimensional_sign: 'layered_lightbox',
};

export function sampleIdForProduct(productType: ImageDesignProductType) {
  return SAMPLE_FOR_PRODUCT[productType];
}
