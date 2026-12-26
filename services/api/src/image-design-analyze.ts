import sharp from 'sharp';
import {
  IMAGE_DESIGN_NOTICE,
  type ImageDesignProductType,
  type InferredImageDesign,
} from '@spc/shared';
import { inspectRaster } from './reference-validation';

const SAMPLE = 48;

type Rgb = { r: number; g: number; b: number };

function hex({ r, g, b }: Rgb) {
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

function dist(a: Rgb, b: Rgb) {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function mean(pixels: Rgb[]): Rgb {
  const total = pixels.reduce((acc, p) => ({ r: acc.r + p.r, g: acc.g + p.g, b: acc.b + p.b }), {
    r: 0,
    g: 0,
    b: 0,
  });
  const n = Math.max(pixels.length, 1);
  return { r: total.r / n, g: total.g / n, b: total.b / n };
}

function nearestMaterial(color: Rgb, productType: ImageDesignProductType) {
  const palette: Array<{ materialId: string; stock: string; thicknessMm: number; rgb: Rgb }> =
    productType === 'dimensional_sign'
      ? [
          {
            materialId: 'powder_coat_black',
            stock: 'Powder coated aluminum',
            thicknessMm: 2,
            rgb: { r: 28, g: 31, b: 38 },
          },
          {
            materialId: 'frosted_opal_acrylic',
            stock: 'Cast acrylic',
            thicknessMm: 5,
            rgb: { r: 244, g: 247, b: 251 },
          },
          {
            materialId: 'powder_coat_white',
            stock: 'Powder coated aluminum',
            thicknessMm: 2,
            rgb: { r: 238, g: 240, b: 243 },
          },
        ]
      : [
          {
            materialId: 'brushed_aluminum',
            stock: 'Aluminum sheet',
            thicknessMm: 3,
            rgb: { r: 200, g: 206, b: 214 },
          },
          {
            materialId: 'brushed_ss_304',
            stock: 'Stainless sheet',
            thicknessMm: 2,
            rgb: { r: 183, g: 188, b: 196 },
          },
          {
            materialId: 'powder_coat_black',
            stock: 'Powder coated aluminum',
            thicknessMm: 2,
            rgb: { r: 28, g: 31, b: 38 },
          },
          {
            materialId: 'powder_coat_white',
            stock: 'Powder coated aluminum',
            thicknessMm: 2,
            rgb: { r: 238, g: 240, b: 243 },
          },
          {
            materialId: 'satin_brass',
            stock: 'Brass sheet',
            thicknessMm: 2,
            rgb: { r: 200, g: 162, b: 88 },
          },
        ];
  return palette.reduce((best, candidate) =>
    dist(color, candidate.rgb) < dist(color, best.rgb) ? candidate : best,
  );
}

function proposeProductType(
  border: Rgb,
  interior: Rgb,
  filename: string,
): {
  productType: ImageDesignProductType;
  reason: string;
} {
  const name = filename.toLowerCase();
  if (/\b(lightbox|cabinet|dimensional|halo|channel[-_ ]?letter)\b/.test(name)) {
    return {
      productType: 'dimensional_sign',
      reason:
        'The filename suggests a dimensional sign. This is a hint only; confirm the product type.',
    };
  }
  if (/\b(flat|plaque|plate|fascia|panel)\b/.test(name)) {
    return {
      productType: 'flat_sign',
      reason: 'The filename suggests a flat sign. This is a hint only; confirm the product type.',
    };
  }
  if (dist(border, interior) >= 48) {
    return {
      productType: 'dimensional_sign',
      reason:
        'The outer band of the image differs from the inner face, which can look like a cabinet around a diffuser. Confirm whether this is a dimensional sign.',
    };
  }
  return {
    productType: 'flat_sign',
    reason:
      'The image reads as a single face without a distinct cabinet border. Confirm whether this is a flat sign.',
  };
}

export async function analyzeDesignImage(bytes: Buffer, mimeType: string, filename: string) {
  const inspected = await inspectRaster(bytes, mimeType);
  const { data, info } = await sharp(bytes, { failOn: 'warning' })
    .rotate()
    .resize(SAMPLE, SAMPLE, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels: Rgb[] = [];
  for (let i = 0; i < data.length; i += info.channels) {
    pixels.push({ r: data[i]!, g: data[i + 1]!, b: data[i + 2]! });
  }

  const border: Rgb[] = [];
  const interior: Rgb[] = [];
  const buckets = new Map<string, { color: Rgb; count: number }>();
  for (let y = 0; y < SAMPLE; y++) {
    for (let x = 0; x < SAMPLE; x++) {
      const pixel = pixels[y * SAMPLE + x]!;
      const edge = x < 6 || y < 6 || x >= SAMPLE - 6 || y >= SAMPLE - 6;
      const inner = x >= 12 && x < SAMPLE - 12 && y >= 12 && y < SAMPLE - 12;
      if (edge) border.push(pixel);
      if (inner) interior.push(pixel);
      const key = `${pixel.r >> 4}-${pixel.g >> 4}-${pixel.b >> 4}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.count += 1;
      else buckets.set(key, { color: pixel, count: 1 });
    }
  }

  const colorsHex = [...buckets.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map(({ color }) => hex(color));
  const borderMean = mean(border);
  const interiorMean = mean(interior);
  const proposed = proposeProductType(borderMean, interiorMean, filename);
  const assumedWidthMm = proposed.productType === 'dimensional_sign' ? 500 : 600;
  const aspect = inspected.heightPx / inspected.widthPx;
  const heightMm = Math.round(assumedWidthMm * aspect * 10) / 10;
  const depthMm = proposed.productType === 'dimensional_sign' ? 65 : 12;
  const plateMaterial = nearestMaterial(interiorMean, 'flat_sign');
  const cabinetMaterial = nearestMaterial(borderMean, 'dimensional_sign');

  const inferred: InferredImageDesign = {
    productType: proposed.productType,
    productTypeReason: proposed.reason,
    assumedWidthMm,
    widthMm: assumedWidthMm,
    heightMm,
    depthMm,
    colorsHex,
    artworkText: null,
    suggestedMaterials:
      proposed.productType === 'dimensional_sign'
        ? [
            {
              role: 'cabinet',
              materialId: cabinetMaterial.materialId,
              stock: cabinetMaterial.stock,
              thicknessMm: cabinetMaterial.thicknessMm,
            },
            {
              role: 'face',
              materialId: 'frosted_opal_acrylic',
              stock: 'Cast acrylic',
              thicknessMm: 5,
            },
          ]
        : [
            {
              role: 'plate',
              materialId: plateMaterial.materialId,
              stock: plateMaterial.stock,
              thicknessMm: plateMaterial.thicknessMm,
            },
          ],
    suggestedHardware:
      proposed.productType === 'dimensional_sign'
        ? 'Cabinet fixings are not visible in a photo. Confirm screw size, count and length, or mark none.'
        : 'Mounting hardware is not visible in a photo. Confirm screw size, count and length, or mark none.',
  };

  return {
    mimeType: inspected.mimeType,
    widthPx: inspected.widthPx,
    heightPx: inspected.heightPx,
    analyzer: 'deterministic-local' as const,
    liveAi: false as const,
    notice: IMAGE_DESIGN_NOTICE,
    inferred,
  };
}
