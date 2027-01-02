import sharp from 'sharp';
import {
  IMAGE_DESIGN_NOTICE,
  inferredImageDesignSchema,
  type ImageDesignBounds,
  type ImageDesignProductType,
  type ImageDesignRegion,
  type InferredImageDesign,
} from '@spc/shared';
import { inspectRaster } from './reference-validation';

const WORK_LONG_SIDE = 240;

type Rgb = { r: number; g: number; b: number };
type Component = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
  color: Rgb;
};

function hex({ r, g, b }: Rgb) {
  return `#${[r, g, b]
    .map((n) =>
      Math.max(0, Math.min(255, Math.round(n)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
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

function pixelAt(pixels: Rgb[], width: number, x: number, y: number) {
  return pixels[y * width + x]!;
}

function components(mask: boolean[], pixels: Rgb[], width: number, height: number): Component[] {
  const seen = new Uint8Array(mask.length);
  const found: Component[] = [];
  const dirs = [1, -1, width, -width];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let count = 0;
    const colors: Rgb[] = [];
    while (stack.length) {
      const index = stack.pop()!;
      const x = index % width;
      const y = Math.floor(index / width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      count += 1;
      colors.push(pixels[index]!);
      for (const delta of dirs) {
        const next = index + delta;
        if (next < 0 || next >= mask.length || seen[next] || !mask[next]) continue;
        const nx = next % width;
        if (Math.abs(nx - x) + Math.abs(Math.floor(next / width) - y) !== 1) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    found.push({ minX, minY, maxX, maxY, count, color: mean(colors) });
  }
  return found.sort((a, b) => b.count - a.count);
}

function boundsFromComponent(
  component: Component,
  workWidth: number,
  workHeight: number,
  imageWidth: number,
  imageHeight: number,
): ImageDesignBounds {
  const scaleX = imageWidth / workWidth;
  const scaleY = imageHeight / workHeight;
  const x = Math.max(0, Math.round(component.minX * scaleX));
  const y = Math.max(0, Math.round(component.minY * scaleY));
  const width = Math.max(1, Math.round((component.maxX - component.minX + 1) * scaleX));
  const height = Math.max(1, Math.round((component.maxY - component.minY + 1) * scaleY));
  return {
    x: Math.min(x, imageWidth - 1),
    y: Math.min(y, imageHeight - 1),
    width: Math.min(width, imageWidth - Math.min(x, imageWidth - 1)),
    height: Math.min(height, imageHeight - Math.min(y, imageHeight - 1)),
  };
}

function regionFromComponent(component: Component, face: Component): ImageDesignRegion {
  const faceW = Math.max(1, face.maxX - face.minX + 1);
  const faceH = Math.max(1, face.maxY - face.minY + 1);
  const x = Math.max(0, Math.min(1, (component.minX - face.minX) / faceW));
  const y = Math.max(0, Math.min(1, (component.minY - face.minY) / faceH));
  return {
    x,
    y,
    width: Math.max(0.0001, Math.min(1 - x, (component.maxX - component.minX + 1) / faceW)),
    height: Math.max(0.0001, Math.min(1 - y, (component.maxY - component.minY + 1) / faceH)),
    colorHex: hex(component.color),
  };
}

function outlineKind(component: Component, mask: boolean[], width: number) {
  const corners = [
    [component.minX, component.minY],
    [component.maxX, component.minY],
    [component.minX, component.maxY],
    [component.maxX, component.maxY],
  ];
  const missing = corners.filter(
    ([x, y]) => x !== undefined && y !== undefined && !mask[y * width + x],
  ).length;
  return missing >= 2 ? 'rounded_rectangle' : 'rectangle';
}

function luminance({ r, g, b }: Rgb) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function medianColor(pixels: Rgb[]): Rgb {
  if (!pixels.length) return { r: 0, g: 0, b: 0 };
  const channel = (key: keyof Rgb) =>
    [...pixels.map((pixel) => pixel[key])].sort((a, b) => a - b)[Math.floor(pixels.length / 2)]!;
  return { r: channel('r'), g: channel('g'), b: channel('b') };
}

function componentBox(component: Component) {
  return {
    minX: component.minX,
    minY: component.minY,
    maxX: component.maxX,
    maxY: component.maxY,
    count: component.count,
    color: component.color,
  };
}

function maskForComponent(source: boolean[], component: Component, width: number, height: number) {
  const mask = Array.from({ length: width * height }, () => false);
  let seed = -1;
  for (let y = component.minY; y <= component.maxY && seed < 0; y++) {
    for (let x = component.minX; x <= component.maxX; x++) {
      const index = y * width + x;
      if (source[index]) {
        seed = index;
        break;
      }
    }
  }
  if (seed < 0) return mask;
  const stack = [seed];
  mask[seed] = true;
  const dirs = [1, -1, width, -width];
  while (stack.length) {
    const index = stack.pop()!;
    const x = index % width;
    const y = Math.floor(index / width);
    for (const delta of dirs) {
      const next = index + delta;
      if (next < 0 || next >= source.length || mask[next] || !source[next]) continue;
      const nx = next % width;
      if (Math.abs(nx - x) + Math.abs(Math.floor(next / width) - y) !== 1) continue;
      mask[next] = true;
      stack.push(next);
    }
  }
  return mask;
}

function insetBox(part: Component, frac: number) {
  const width = part.maxX - part.minX + 1;
  const height = part.maxY - part.minY + 1;
  const dx = Math.max(1, Math.round(width * frac));
  const dy = Math.max(1, Math.round(height * frac));
  return {
    minX: Math.min(part.maxX, part.minX + dx),
    minY: Math.min(part.maxY, part.minY + dy),
    maxX: Math.max(part.minX, part.maxX - dx),
    maxY: Math.max(part.minY, part.maxY - dy),
  };
}

function medianInRect(
  pixels: Rgb[],
  width: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
) {
  const sampled: Rgb[] = [];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      sampled.push(pixelAt(pixels, width, x, y));
    }
  }
  return medianColor(sampled);
}

export async function analyzeDesignImage(bytes: Buffer, mimeType: string, _filename: string) {
  const inspected = await inspectRaster(bytes, mimeType);
  const scale = WORK_LONG_SIDE / Math.max(inspected.widthPx, inspected.heightPx);
  const workWidth = Math.max(8, Math.round(inspected.widthPx * scale));
  const workHeight = Math.max(8, Math.round(inspected.heightPx * scale));
  const { data, info } = await sharp(bytes, { failOn: 'warning' })
    .rotate()
    .resize(workWidth, workHeight, { fit: 'fill' })
    .flatten({ background: { r: 248, g: 249, b: 250 } })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels: Rgb[] = [];
  for (let i = 0; i < data.length; i += info.channels) {
    pixels.push({ r: data[i]!, g: data[i + 1]!, b: data[i + 2]! });
  }

  const corners = [
    pixelAt(pixels, info.width, 1, 1),
    pixelAt(pixels, info.width, info.width - 2, 1),
    pixelAt(pixels, info.width, 1, info.height - 2),
    pixelAt(pixels, info.width, info.width - 2, info.height - 2),
  ];
  const background = medianColor(corners);
  const bgLum = luminance(background);
  const area = info.width * info.height;
  const contrastingMask = pixels.map((pixel) => dist(pixel, background) >= 28);
  const contrasting = components(contrastingMask, pixels, info.width, info.height).filter(
    (part) => part.count > area * 0.08,
  );
  const lightFaceMask = pixels.map(
    (pixel) => luminance(pixel) >= bgLum + 48 && dist(pixel, background) >= 36,
  );
  const lightFaces = components(lightFaceMask, pixels, info.width, info.height).filter(
    (part) => part.count > area * 0.08,
  );
  const lightFace = lightFaces[0];
  let nestedFrame = false;
  let ringMean = background;
  let innerMean = background;
  let sign = {
    minX: 0,
    minY: 0,
    maxX: info.width - 1,
    maxY: info.height - 1,
    count: area,
    color: mean(pixels),
  };
  let face = sign;
  let signMask = pixels.map(() => true);

  // A dark frame on a light canvas is a ring: the interior differs from the frame colour
  // even when the face is not brighter than the background.
  for (const candidate of contrasting) {
    const inner = insetBox(candidate, 0.22);
    if (inner.maxX - inner.minX < 2 || inner.maxY - inner.minY < 2) continue;
    const sampledInner = medianInRect(
      pixels,
      info.width,
      inner.minX,
      inner.minY,
      inner.maxX,
      inner.maxY,
    );
    if (dist(sampledInner, candidate.color) < 42) continue;
    nestedFrame = true;
    sign = componentBox(candidate);
    face = {
      minX: inner.minX,
      minY: inner.minY,
      maxX: inner.maxX,
      maxY: inner.maxY,
      count: (inner.maxX - inner.minX + 1) * (inner.maxY - inner.minY + 1),
      color: sampledInner,
    };
    ringMean = candidate.color;
    innerMean = sampledInner;
    signMask = maskForComponent(contrastingMask, candidate, info.width, info.height);
    break;
  }

  if (!nestedFrame && lightFace) {
    const padX = Math.max(3, Math.round((lightFace.maxX - lightFace.minX) * 0.08));
    const padY = Math.max(3, Math.round((lightFace.maxY - lightFace.minY) * 0.08));
    const ring: Rgb[] = [];
    for (
      let y = Math.max(0, lightFace.minY - padY);
      y <= Math.min(info.height - 1, lightFace.maxY + padY);
      y++
    ) {
      for (
        let x = Math.max(0, lightFace.minX - padX);
        x <= Math.min(info.width - 1, lightFace.maxX + padX);
        x++
      ) {
        const insideFace =
          x >= lightFace.minX && x <= lightFace.maxX && y >= lightFace.minY && y <= lightFace.maxY;
        if (!insideFace) ring.push(pixelAt(pixels, info.width, x, y));
      }
    }
    ringMean = medianColor(ring);
    innerMean = lightFace.color;
    nestedFrame =
      dist(ringMean, innerMean) >= 42 && luminance(innerMean) > luminance(ringMean) + 28;
    if (nestedFrame) {
      const frameMask = pixels.map((pixel, index) => {
        const x = index % info.width;
        const y = Math.floor(index / info.width);
        const inPad =
          x >= Math.max(0, lightFace.minX - padX) &&
          x <= Math.min(info.width - 1, lightFace.maxX + padX) &&
          y >= Math.max(0, lightFace.minY - padY) &&
          y <= Math.min(info.height - 1, lightFace.maxY + padY);
        return inPad && (dist(pixel, ringMean) < 40 || dist(pixel, innerMean) < 40);
      });
      const framed = components(frameMask, pixels, info.width, info.height)[0];
      sign = framed ? componentBox(framed) : componentBox(lightFace);
      face = componentBox(lightFace);
      signMask = frameMask;
    }
  }

  if (!nestedFrame) {
    signMask = pixels.map((pixel) => dist(pixel, background) >= 22);
    const signParts = components(signMask, pixels, info.width, info.height);
    const foreground = signParts[0];
    if (foreground && foreground.count > area * 0.08 && foreground.count < area * 0.92) {
      sign = componentBox(foreground);
    } else {
      sign = {
        minX: 0,
        minY: 0,
        maxX: info.width - 1,
        maxY: info.height - 1,
        count: area,
        color: background,
      };
      signMask = pixels.map(() => true);
    }
    face = sign;
    innerMean = medianColor(
      pixels.filter((_, index) => {
        const x = index % info.width;
        const y = Math.floor(index / info.width);
        return x >= face.minX && x <= face.maxX && y >= face.minY && y <= face.maxY;
      }),
    );
    ringMean = innerMean;
  }

  const signAspect = (sign.maxX - sign.minX + 1) / Math.max(1, sign.maxY - sign.minY + 1);
  const elongated = signAspect >= 1.55 || signAspect <= 0.65;
  const productType: ImageDesignProductType = nestedFrame
    ? elongated
      ? 'dimensional_sign'
      : 'dimensional_object'
    : elongated
      ? 'flat_sign'
      : 'flat_object';
  const productTypeReason = nestedFrame
    ? elongated
      ? 'The pixels show a contrasting outer frame around an inner face. Confirm whether this is a dimensional sign.'
      : 'The pixels show a framed or box-like object that is not a wide sign. Confirm the starting solid and real size. One image cannot reconstruct hidden construction.'
    : elongated
      ? 'The pixels show one continuous sign face without a distinct cabinet frame. Confirm whether this is a flat sign.'
      : 'The pixels show a compact object rather than a wide sign face. Studio will start from a blank plate, not a traced 3D reconstruction.';

  const faceMean = nestedFrame
    ? innerMean
    : medianColor(
        pixels.filter((_, index) => {
          const x = index % info.width;
          const y = Math.floor(index / info.width);
          return x >= face.minX && x <= face.maxX && y >= face.minY && y <= face.maxY;
        }),
      );
  const artworkMask = pixels.map((pixel, index) => {
    const x = index % info.width;
    const y = Math.floor(index / info.width);
    if (x < face.minX + 1 || x > face.maxX - 1 || y < face.minY + 1 || y > face.maxY - 1) {
      return false;
    }
    return dist(pixel, faceMean) >= 38;
  });
  const faceArea = Math.max(1, (face.maxX - face.minX + 1) * (face.maxY - face.minY + 1));
  const artworkRegions = components(artworkMask, pixels, info.width, info.height)
    .filter((part) => part.count >= Math.max(8, faceArea * 0.008))
    .filter((part) => part.count <= faceArea * 0.45)
    .filter((part) => {
      const boxW = part.maxX - part.minX + 1;
      const boxH = part.maxY - part.minY + 1;
      const faceW = face.maxX - face.minX + 1;
      const faceH = face.maxY - face.minY + 1;
      if (boxW * boxH > faceArea * 0.82) return false;
      if (boxW >= faceW * 0.85 && boxH >= faceH * 0.55) return false;
      if (boxW >= faceW * 0.9 && boxH <= faceH * 0.06) return false;
      if (boxH >= faceH * 0.9 && boxW <= faceW * 0.06) return false;
      return true;
    })
    .slice(0, 8)
    .map((part) => regionFromComponent(part, face));

  const buckets = new Map<string, { color: Rgb; count: number }>();
  for (const pixel of pixels) {
    const key = `${pixel.r >> 4}-${pixel.g >> 4}-${pixel.b >> 4}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.count += 1;
    else buckets.set(key, { color: pixel, count: 1 });
  }
  const colorsHex = [...buckets.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map(({ color }) => hex(color));

  const signBoundsPx = boundsFromComponent(
    sign,
    info.width,
    info.height,
    inspected.widthPx,
    inspected.heightPx,
  );
  const faceBoundsPx = boundsFromComponent(
    face,
    info.width,
    info.height,
    inspected.widthPx,
    inspected.heightPx,
  );
  const assumedWidthMm =
    productType === 'dimensional_sign'
      ? 500
      : productType === 'flat_sign'
        ? 600
        : productType === 'dimensional_object'
          ? 240
          : 200;
  const aspect = signBoundsPx.height / signBoundsPx.width;
  const heightMm = Math.max(0.1, Math.min(25000, Math.round(assumedWidthMm * aspect * 10) / 10));
  const depthMm =
    productType === 'dimensional_sign'
      ? 65
      : productType === 'dimensional_object'
        ? 80
        : productType === 'flat_object'
          ? 8
          : 12;
  const plateMaterial = nearestMaterial(faceMean, 'flat_sign');
  const cabinetMaterial = nearestMaterial(
    ringMean,
    productType === 'dimensional_sign' ? 'dimensional_sign' : productType,
  );

  const inferred: InferredImageDesign = inferredImageDesignSchema.parse({
    productType,
    productTypeReason,
    assumedWidthMm,
    widthMm: assumedWidthMm,
    heightMm,
    depthMm,
    colorsHex,
    artworkText: null,
    artworkRegions,
    signBoundsPx,
    faceBoundsPx,
    outline: outlineKind(sign, signMask, info.width),
    nestedFrame,
    suggestedMaterials:
      productType === 'dimensional_sign'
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
              role: productType === 'dimensional_object' ? 'body' : 'plate',
              materialId:
                productType === 'dimensional_object'
                  ? cabinetMaterial.materialId
                  : plateMaterial.materialId,
              stock:
                productType === 'dimensional_object' ? cabinetMaterial.stock : plateMaterial.stock,
              thicknessMm:
                productType === 'dimensional_object'
                  ? cabinetMaterial.thicknessMm
                  : plateMaterial.thicknessMm,
            },
          ],
    suggestedHardware:
      productType === 'dimensional_sign' || productType === 'dimensional_object'
        ? 'Fixings are not visible in a photo. Confirm screw size, count and length, or mark none.'
        : 'Mounting hardware is not visible in a photo. Confirm screw size, count and length, or mark none.',
  });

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
