import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { analyzeDesignImage } from '../src/image-design-analyze';

async function flatSign() {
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

async function dimensionalSign() {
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
  return sharp({
    create: { width: 500, height: 240, channels: 3, background: { r: 18, g: 22, b: 30 } },
  })
    .composite([
      { input: cabinet, left: 20, top: 20 },
      { input: face, left: 60, top: 55 },
      { input: bar, left: 120, top: 108 },
    ])
    .png()
    .toBuffer();
}

describe('pixel image design reading', () => {
  it('classifies a flat plate from pixels even when the filename says lightbox', async () => {
    const result = await analyzeDesignImage(await flatSign(), 'image/png', 'halo-lightbox.png');
    expect(result.inferred.productType).toBe('flat_sign');
    expect(result.inferred.productTypeReason).not.toMatch(/filename/i);
    expect(result.inferred.nestedFrame).toBe(false);
    expect(result.inferred.artworkRegions.length).toBeGreaterThan(0);
    expect(result.inferred.signBoundsPx.width).toBeLessThan(600);
  });

  it('classifies a framed face from pixels even when the filename says flat plate', async () => {
    const result = await analyzeDesignImage(await dimensionalSign(), 'image/png', 'flat-plate.png');
    expect(result.inferred.productType).toBe('dimensional_sign');
    expect(result.inferred.nestedFrame).toBe(true);
    expect(result.inferred.artworkRegions.length).toBeGreaterThan(0);
    expect(result.liveAi).toBe(false);
  });

  it('clamps an extreme aspect-ratio height to the 25,000 mm build limit', async () => {
    const image = await sharp({
      create: { width: 8, height: 800, channels: 3, background: { r: 200, g: 206, b: 214 } },
    })
      .png()
      .toBuffer();
    const result = await analyzeDesignImage(image, 'image/png', 'tall-strip.png');
    expect(result.inferred.heightMm).toBeLessThanOrEqual(25000);
    expect(result.inferred.heightMm).toBeGreaterThan(0);
  });

  it('classifies a dark frame on a light background as a dimensional sign', async () => {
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
    const image = await sharp({
      create: { width: 700, height: 420, channels: 3, background: { r: 236, g: 239, b: 242 } },
    })
      .composite([
        { input: cabinet, left: 120, top: 110 },
        { input: face, left: 160, top: 145 },
        { input: bar, left: 220, top: 198 },
      ])
      .png()
      .toBuffer();
    const result = await analyzeDesignImage(image, 'image/png', 'flat-plate.png');
    expect(result.inferred.productType).toBe('dimensional_sign');
    expect(result.inferred.nestedFrame).toBe(true);
    expect(result.inferred.signBoundsPx.width).toBeLessThan(700);
    expect(result.inferred.signBoundsPx.height).toBeLessThan(420);
    expect(result.inferred.artworkRegions.length).toBeGreaterThan(0);
  });

  it('keeps a rounded dark frame outline instead of filling its bounding box', async () => {
    const image = await sharp(
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="700" height="420">
        <rect width="700" height="420" fill="#eceff2"/>
        <rect x="120" y="110" width="460" height="200" rx="56" ry="56" fill="#1c1f26"/>
        <rect x="168" y="148" width="364" height="124" rx="36" ry="36" fill="#f4f7fb"/>
        <rect x="220" y="198" width="260" height="18" fill="#2563a8"/>
      </svg>`),
    )
      .png()
      .toBuffer();
    const result = await analyzeDesignImage(image, 'image/png', 'flat-plate.png');
    expect(result.inferred.productType).toBe('dimensional_sign');
    expect(result.inferred.nestedFrame).toBe(true);
    expect(result.inferred.outline).toBe('rounded_rectangle');
  });

  it('extracts a photographed sign from a dominant plain background', async () => {
    const plate = await sharp({
      create: { width: 360, height: 140, channels: 3, background: { r: 200, g: 206, b: 214 } },
    })
      .png()
      .toBuffer();
    const bar = await sharp({
      create: { width: 240, height: 18, channels: 3, background: { r: 31, g: 41, b: 51 } },
    })
      .png()
      .toBuffer();
    const image = await sharp({
      create: { width: 800, height: 500, channels: 3, background: { r: 232, g: 236, b: 240 } },
    })
      .composite([
        { input: plate, left: 220, top: 180 },
        { input: bar, left: 280, top: 236 },
      ])
      .png()
      .toBuffer();
    const result = await analyzeDesignImage(image, 'image/png', 'shop-photo.png');
    expect(result.inferred.productType).toBe('flat_sign');
    expect(result.inferred.nestedFrame).toBe(false);
    expect(result.inferred.signBoundsPx.x).toBeGreaterThan(100);
    expect(result.inferred.signBoundsPx.width).toBeLessThan(500);
    expect(result.inferred.signBoundsPx.height).toBeLessThan(250);
    expect(result.inferred.artworkRegions.length).toBeGreaterThan(0);
  });

  it('classifies a compact non-sign object as a flat object, not a sign', async () => {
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
    const result = await analyzeDesignImage(image, 'image/png', 'flat-sign.png');
    expect(result.inferred.productType).toBe('flat_object');
    expect(result.inferred.productTypeReason).not.toMatch(/filename/i);
    expect(result.inferred.nestedFrame).toBe(false);
    expect(result.inferred.assumedWidthMm).toBe(200);
    expect(result.inferred.artworkRegions.length).toBeGreaterThan(0);
    expect(result.notice).toMatch(/cannot reconstruct a complete 3D model/);
  });

  it('suggests a body material from the object palette for a compact framed object', async () => {
    const body = await sharp({
      create: { width: 240, height: 240, channels: 3, background: { r: 200, g: 162, b: 88 } },
    })
      .png()
      .toBuffer();
    const face = await sharp({
      create: { width: 160, height: 160, channels: 3, background: { r: 244, g: 247, b: 251 } },
    })
      .png()
      .toBuffer();
    const image = await sharp({
      create: { width: 320, height: 320, channels: 3, background: { r: 236, g: 239, b: 242 } },
    })
      .composite([
        { input: body, left: 40, top: 40 },
        { input: face, left: 80, top: 80 },
      ])
      .png()
      .toBuffer();
    const result = await analyzeDesignImage(image, 'image/png', 'brass-box.png');
    expect(result.inferred.productType).toBe('dimensional_object');
    expect(result.inferred.nestedFrame).toBe(true);
    expect(result.inferred.suggestedMaterials).toEqual([
      expect.objectContaining({
        role: 'body',
        materialId: 'satin_brass',
        stock: 'Brass sheet',
      }),
    ]);
  });

  it('composites transparent pixels onto a neutral background before reading colour', async () => {
    const image = await sharp({
      create: {
        width: 80,
        height: 40,
        channels: 4,
        background: { r: 220, g: 20, b: 20, alpha: 0 },
      },
    })
      .png()
      .toBuffer();
    const result = await analyzeDesignImage(image, 'image/png', 'transparent.png');
    expect(result.inferred.colorsHex.join(' ')).not.toMatch(/#d[0-9a-f]14/i);
    expect(result.inferred.colorsHex.some((hex) => hex.toLowerCase() >= '#e0e0e0')).toBe(true);
  });
});
