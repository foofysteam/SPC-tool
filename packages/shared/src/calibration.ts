import { z } from 'zod';

export const normalizedPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type NormalizedPoint = z.infer<typeof normalizedPointSchema>;

export const targetRegionSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().positive().max(1),
  height: z.number().positive().max(1),
});
export type NormalizedRegion = z.infer<typeof targetRegionSchema>;

export const scaleCalibrationInputSchema = z
  .object({
    pointA: normalizedPointSchema,
    pointB: normalizedPointSchema,
    knownLengthMm: z.number().positive().max(200_000),
    imageWidthPx: z.number().int().positive().max(32_000),
    imageHeightPx: z.number().int().positive().max(32_000),
    referenceLabel: z.string().max(120).optional(),
    targetRegion: targetRegionSchema.optional(),
    artifactDepthMm: z.number().positive().max(2000).optional(),
    materialLabel: z.string().max(120).optional(),
    finishLabel: z.string().max(120).optional(),
    ledLabel: z.string().max(120).optional(),
    generateArtifacts: z.boolean().optional(),
  })
  .refine(
    (d) => Math.hypot(d.pointA.x - d.pointB.x, d.pointA.y - d.pointB.y) > 0.001,
    'Calibration points A and B must be distinct',
  );
export type ScaleCalibrationInput = z.infer<typeof scaleCalibrationInputSchema>;

export const conceptDimensionSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual') }),
  z.object({
    kind: z.literal('photo_calibration'),
    calibratedAt: z.iso.datetime(),
  }),
]);
export type ConceptDimensionSource = z.infer<typeof conceptDimensionSourceSchema>;

export interface ScaleCalibrationResult {
  pointA: NormalizedPoint;
  pointB: NormalizedPoint;
  knownLengthMm: number;
  imageWidthPx: number;
  imageHeightPx: number;
  pixelDistance: number;
  pxPerMm: number;
  mmPerPx: number;
  photoRealWidthMm: number;
  photoRealHeightMm: number;
  referenceLabel: string;
  targetRegion?: NormalizedRegion;
  targetArtifactMm?: {
    widthMm: number;
    heightMm: number;
    depthMm: number;
    offsetXMm: number;
    offsetYMm: number;
  };
  calibratedAt: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computeScaleCalibration(
  input: ScaleCalibrationInput,
  now = new Date(),
): ScaleCalibrationResult {
  const dx = (input.pointB.x - input.pointA.x) * input.imageWidthPx;
  const dy = (input.pointB.y - input.pointA.y) * input.imageHeightPx;
  const pixelDistance = Math.hypot(dx, dy);
  if (pixelDistance <= 0) {
    throw new Error('Calibration points must have a non-zero pixel distance');
  }
  const pxPerMm = pixelDistance / input.knownLengthMm;
  const mmPerPx = input.knownLengthMm / pixelDistance;
  const photoRealWidthMm = input.imageWidthPx * mmPerPx;
  const photoRealHeightMm = input.imageHeightPx * mmPerPx;

  const targetArtifactMm = input.targetRegion
    ? {
        widthMm: round2(input.targetRegion.width * input.imageWidthPx * mmPerPx),
        heightMm: round2(input.targetRegion.height * input.imageHeightPx * mmPerPx),
        depthMm: round2(input.artifactDepthMm ?? 75),
        offsetXMm: round2(input.targetRegion.x * input.imageWidthPx * mmPerPx),
        offsetYMm: round2(input.targetRegion.y * input.imageHeightPx * mmPerPx),
      }
    : undefined;

  return {
    pointA: input.pointA,
    pointB: input.pointB,
    knownLengthMm: round2(input.knownLengthMm),
    imageWidthPx: input.imageWidthPx,
    imageHeightPx: input.imageHeightPx,
    pixelDistance: round2(pixelDistance),
    pxPerMm: Math.round(pxPerMm * 10000) / 10000,
    mmPerPx: Math.round(mmPerPx * 10000) / 10000,
    photoRealWidthMm: round2(photoRealWidthMm),
    photoRealHeightMm: round2(photoRealHeightMm),
    referenceLabel: input.referenceLabel?.trim() || 'Reference Span',
    targetRegion: input.targetRegion,
    targetArtifactMm,
    calibratedAt: now.toISOString(),
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export interface TrueScaleArtifactOptions {
  projectName: string;
  calibration: ScaleCalibrationResult;
  materialLabel?: string;
  finishLabel?: string;
  ledLabel?: string;
}

/**
 * Generates a 1:1 millimeter SVG review drawing of a photo estimate (`1 user unit = 1 mm`).
 */
export function generateTrueScaleSvg(opts: TrueScaleArtifactOptions): string {
  const { calibration, projectName } = opts;
  const wallW = calibration.photoRealWidthMm;
  const wallH = calibration.photoRealHeightMm;
  const art = calibration.targetArtifactMm ?? {
    widthMm: round2(wallW * 0.4),
    heightMm: round2(wallH * 0.2),
    depthMm: 75,
    offsetXMm: round2(wallW * 0.3),
    offsetYMm: round2(wallH * 0.35),
  };

  const margin = 120;
  const titleBlockH = 180;
  const totalW = round2(wallW + margin * 2);
  const totalH = round2(wallH + margin * 2 + titleBlockH);

  const ax = round2(margin + calibration.pointA.x * wallW);
  const ay = round2(margin + calibration.pointA.y * wallH);
  const bx = round2(margin + calibration.pointB.x * wallW);
  const by = round2(margin + calibration.pointB.y * wallH);

  const sx = round2(margin + art.offsetXMm);
  const sy = round2(margin + art.offsetYMm);
  const sw = art.widthMm;
  const sh = art.heightMm;

  const holeInset = Math.min(35, Math.min(sw, sh) * 0.12);
  const holeR = 4;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}mm" height="${totalH}mm" viewBox="0 0 ${totalW} ${totalH}">
  <title>${escapeXml(projectName)} — 1:1 Photo Estimate (mm)</title>
  <rect x="0" y="0" width="${totalW}" height="${totalH}" fill="#ffffff" stroke="#1e293b" stroke-width="2" />
  <g id="WALL_ENVELOPE">
    <rect x="${margin}" y="${margin}" width="${wallW}" height="${wallH}" fill="#f8fafc" stroke="#94a3b8" stroke-width="2" stroke-dasharray="18 10" />
    <text x="${margin + 16}" y="${margin + 36}" font-family="sans-serif" font-size="28" fill="#475569">Site Elevation Envelope: ${wallW} mm × ${wallH} mm</text>
  </g>
  <g id="CALIBRATION_REFERENCE">
    <line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="#2563eb" stroke-width="4" />
    <circle cx="${ax}" cy="${ay}" r="10" fill="#2563eb" />
    <circle cx="${bx}" cy="${by}" r="10" fill="#2563eb" />
    <text x="${round2((ax + bx) / 2)}" y="${round2((ay + by) / 2 - 16)}" text-anchor="middle" font-family="sans-serif" font-size="26" font-weight="bold" fill="#1d4ed8">${escapeXml(calibration.referenceLabel)}: ${calibration.knownLengthMm} mm (${calibration.pxPerMm} px/mm)</text>
  </g>
  <g id="SIGN_ENVELOPE">
    <rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" fill="#e2e8f0" fill-opacity="0.45" stroke="#0f172a" stroke-width="3" />
    <circle cx="${round2(sx + holeInset)}" cy="${round2(sy + holeInset)}" r="${holeR}" fill="none" stroke="#dc2626" stroke-width="2" />
    <circle cx="${round2(sx + sw - holeInset)}" cy="${round2(sy + holeInset)}" r="${holeR}" fill="none" stroke="#dc2626" stroke-width="2" />
    <circle cx="${round2(sx + holeInset)}" cy="${round2(sy + sh - holeInset)}" r="${holeR}" fill="none" stroke="#dc2626" stroke-width="2" />
    <circle cx="${round2(sx + sw - holeInset)}" cy="${round2(sy + sh - holeInset)}" r="${holeR}" fill="none" stroke="#dc2626" stroke-width="2" />
    <line x1="${sx}" y1="${round2(sy - 28)}" x2="${round2(sx + sw)}" y2="${round2(sy - 28)}" stroke="#dc2626" stroke-width="2" />
    <text x="${round2(sx + sw / 2)}" y="${round2(sy - 36)}" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="bold" fill="#b91c1c">${sw} mm</text>
    <line x1="${round2(sx - 28)}" y1="${sy}" x2="${round2(sx - 28)}" y2="${round2(sy + sh)}" stroke="#dc2626" stroke-width="2" />
    <text x="${round2(sx - 38)}" y="${round2(sy + sh / 2)}" text-anchor="middle" transform="rotate(-90 ${round2(sx - 38)} ${round2(sy + sh / 2)})" font-family="sans-serif" font-size="28" font-weight="bold" fill="#b91c1c">${sh} mm</text>
    <text x="${round2(sx + sw / 2)}" y="${round2(sy + sh / 2)}" text-anchor="middle" font-family="sans-serif" font-size="30" font-weight="bold" fill="#0f172a">ARTIFACT 1:1 (${sw} × ${sh} × ${art.depthMm} mm)</text>
  </g>
  <g id="TITLE_BLOCK">
    <rect x="${margin}" y="${round2(margin + wallH + 24)}" width="${wallW}" height="${titleBlockH - 44}" fill="#f1f5f9" stroke="#0f172a" stroke-width="2" />
    <text x="${margin + 20}" y="${round2(margin + wallH + 68)}" font-family="sans-serif" font-size="28" font-weight="bold" fill="#0f172a">SpaceCrafter Studio — 1:1 Photo Estimate (mm) · Not for fabrication</text>
    <text x="${margin + 20}" y="${round2(margin + wallH + 108)}" font-family="sans-serif" font-size="24" fill="#334155">Project: ${escapeXml(projectName)} | Material: ${escapeXml(opts.materialLabel ?? 'TBD')} | Finish: ${escapeXml(opts.finishLabel ?? 'TBD')}</text>
    <text x="${margin + 20}" y="${round2(margin + wallH + 144)}" font-family="sans-serif" font-size="22" fill="#475569">LED: ${escapeXml(opts.ledLabel ?? 'None')} | Site and hole locations unverified | Calibrated: ${escapeXml(calibration.calibratedAt)}</text>
  </g>
</svg>
`;
}

/**
 * Generates a 1:1 millimeter ASCII DXF (`$INSUNITS = 4`) for reviewing the estimated
 * sign envelope, illustrative hole locations and reference line, not a CNC toolpath.
 */
export function generateTrueScaleDxf(opts: TrueScaleArtifactOptions): string {
  const { calibration } = opts;
  const wallW = calibration.photoRealWidthMm;
  const wallH = calibration.photoRealHeightMm;
  const art = calibration.targetArtifactMm ?? {
    widthMm: round2(wallW * 0.4),
    heightMm: round2(wallH * 0.2),
    depthMm: 75,
    offsetXMm: round2(wallW * 0.3),
    offsetYMm: round2(wallH * 0.35),
  };

  // Flip Y so DXF origin (0,0) is bottom-left of the wall in millimeters.
  const x1 = art.offsetXMm;
  const x2 = round2(art.offsetXMm + art.widthMm);
  const yTop = round2(wallH - art.offsetYMm);
  const yBottom = round2(wallH - (art.offsetYMm + art.heightMm));

  const holeInset = Math.min(35, Math.min(art.widthMm, art.heightMm) * 0.12);
  const holeR = 4;
  const holes = [
    [round2(x1 + holeInset), round2(yTop - holeInset)],
    [round2(x2 - holeInset), round2(yTop - holeInset)],
    [round2(x1 + holeInset), round2(yBottom + holeInset)],
    [round2(x2 - holeInset), round2(yBottom + holeInset)],
  ];

  const refAx = round2(calibration.pointA.x * wallW);
  const refAy = round2(wallH - calibration.pointA.y * wallH);
  const refBx = round2(calibration.pointB.x * wallW);
  const refBy = round2(wallH - calibration.pointB.y * wallH);

  const lines: string[] = [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$ACADVER',
    '1',
    'AC1015',
    '9',
    '$INSUNITS',
    '70',
    '4',
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    // Closed LWPOLYLINE for SIGN_ENVELOPE (1:1 mm)
    '0',
    'LWPOLYLINE',
    '8',
    'SIGN_ENVELOPE',
    '90',
    '4',
    '70',
    '1',
    '10',
    String(x1),
    '20',
    String(yBottom),
    '10',
    String(x2),
    '20',
    String(yBottom),
    '10',
    String(x2),
    '20',
    String(yTop),
    '10',
    String(x1),
    '20',
    String(yTop),
  ];

  for (const [hx, hy] of holes) {
    lines.push(
      '0',
      'CIRCLE',
      '8',
      'MOUNTING_HOLES',
      '10',
      String(hx),
      '20',
      String(hy),
      '40',
      String(holeR),
    );
  }

  lines.push(
    '0',
    'LINE',
    '8',
    'WALL_REFERENCE',
    '10',
    String(refAx),
    '20',
    String(refAy),
    '11',
    String(refBx),
    '21',
    String(refBy),
    '0',
    'TEXT',
    '8',
    'ANNOTATIONS',
    '10',
    String(x1),
    '20',
    String(round2(yTop + 20)),
    '40',
    '24',
    '1',
    `PHOTO ESTIMATE - SITE AND HOLES UNVERIFIED - NOT FOR FABRICATION | SIGN ${art.widthMm}x${art.heightMm}x${art.depthMm}mm | REF ${calibration.knownLengthMm}mm`,
    '0',
    'ENDSEC',
    '0',
    'EOF',
    '',
  );

  return lines.join('\n');
}
