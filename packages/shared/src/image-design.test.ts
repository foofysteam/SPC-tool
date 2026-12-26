import { describe, expect, it } from 'vitest';
import { IMAGE_DESIGN_NOTICE, buildImageDesignSchema, sampleIdForProduct } from './image-design';

describe('image design contract', () => {
  it('maps confirmed product types onto existing CAD samples', () => {
    expect(sampleIdForProduct('flat_sign')).toBe('channel_sign_plate');
    expect(sampleIdForProduct('dimensional_sign')).toBe('layered_lightbox');
    expect(IMAGE_DESIGN_NOTICE).toMatch(/does not determine exact geometry/);
  });

  it('rejects a build that skips manufacturing confirmation', () => {
    const parsed = buildImageDesignSchema.safeParse({
      assetId: '11111111-1111-4111-8111-111111111111',
      productType: 'flat_sign',
      widthMm: 600,
      heightMm: 220,
      depthMm: 3,
      parts: [
        {
          materialId: 'brushed_aluminum',
          spec: { stock: 'Aluminum sheet', thicknessMm: 3, screws: { mode: 'none' } },
        },
      ],
      manufacturingConfirmed: false,
    });
    expect(parsed.success).toBe(false);
  });
});
