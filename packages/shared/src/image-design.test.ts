import { describe, expect, it } from 'vitest';
import {
  IMAGE_DESIGN_NOTICE,
  artworkPlacementFromRegion,
  buildImageDesignSchema,
  imageDesignRegionSchema,
  sampleIdForProduct,
} from './image-design';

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

  it('places inferred artwork marks on the confirmed face', () => {
    const placed = artworkPlacementFromRegion(
      { x: 0.1, y: 0.25, width: 0.8, height: 0.1, colorHex: '#1f2933' },
      600,
      200,
    );
    expect(placed.widthMm).toBe(480);
    expect(placed.heightMm).toBe(20);
    expect(placed.xMm).toBe(0);
    expect(placed.yMm).toBe(40);
    expect(placed.svgContent).toContain('<rect');
  });

  it('rejects artwork regions that extend past the face', () => {
    expect(
      imageDesignRegionSchema.safeParse({
        x: 0.4,
        y: 0.2,
        width: 0.7,
        height: 0.1,
        colorHex: '#1f2933',
      }).success,
    ).toBe(false);
    expect(
      imageDesignRegionSchema.safeParse({
        x: 0.1,
        y: 0.8,
        width: 0.2,
        height: 0.3,
        colorHex: '#1f2933',
      }).success,
    ).toBe(false);
  });
});
