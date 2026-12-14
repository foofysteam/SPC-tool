import { describe, expect, it } from 'vitest';
import { computeScaleCalibration, generateTrueScaleDxf, generateTrueScaleSvg } from './calibration';
import {
  compileDeterministicGroundedPrompt,
  filterCompatibleOptions,
  validateManufacturability,
  type DfmCheckInput,
} from './dfm';
import { DEFAULT_KB_CATALOG } from './kb';

describe('Knowledge Base & DFM validator', () => {
  it('records screw requests as advisory, without deducing fit or placement from gauge', () => {
    const input: DfmCheckInput = {
      archetypeId: 'halo_channel_letter',
      environment: 'indoor',
      dimensionsMm: { width: 1200, height: 420, depth: 75 },
      materialId: 'ss-304',
      thicknessMm: 3,
      finishId: 'brushed-metal',
      processIds: ['general_fab'],
    };
    const check = (screws?: DfmCheckInput['screws']) =>
      validateManufacturability(DEFAULT_KB_CATALOG, { ...input, screws });
    expect(check()).toEqual(check({ mode: 'unspecified' }));
    expect(check({ mode: 'none' })).toMatchObject({
      status: 'pass',
      compiledConstraintsSummary: expect.stringContaining('No screws'),
    });

    const screws = { mode: 'specified' as const, size: 'M3', lengthMm: 2, count: 4 };
    const report = check(screws);
    expect(report.status).toBe('pass_with_warnings');
    expect(report.violations.map((v) => v.code)).toEqual(['SCREW_REVIEW_REQUIRED']);
    const prompt = compileDeterministicGroundedPrompt({ ...input, screws, userPrompt: 'Sign' });
    expect(prompt.compiledPrompt).toContain('4 × M3 · 2 mm long');
    expect(prompt.compiledPrompt).toContain('Screw fit, retention and placement are unchecked');
    expect(prompt.negativeConstraints).toContain('Do not infer fasteners');
  });

  it('marks default shop specs with [PLACEHOLDER] notes', () => {
    expect(DEFAULT_KB_CATALOG.machines.cncRouter.placeholderSpec).toBe(true);
    expect(DEFAULT_KB_CATALOG.machines.cncRouter.specNote).toContain('[PLACEHOLDER');
    expect(DEFAULT_KB_CATALOG.machines.channelBender.specNote).toContain('[PLACEHOLDER');
    expect(DEFAULT_KB_CATALOG.machines.welding.specNote).toContain('[PLACEHOLDER');
    expect(DEFAULT_KB_CATALOG.machines.paintShop.specNote).toContain('[PLACEHOLDER');
  });

  it('hard-blocks PVC vinyl on CO2 laser and polycarbonate on CO2 laser', () => {
    const pvcResult = validateManufacturability(DEFAULT_KB_CATALOG, {
      archetypeId: 'dimensional_mural',
      environment: 'indoor',
      dimensionsMm: { width: 800, height: 400, depth: 3 },
      materialId: 'vinyl-pvc',
      thicknessMm: 0.2,
      finishId: 'pu-satin',
      processIds: ['laser_co2'],
    });
    expect(pvcResult.valid).toBe(false);
    expect(pvcResult.violations.some((v) => v.code === 'PVC_ON_LASER_BLOCKED')).toBe(true);

    const pcResult = validateManufacturability(DEFAULT_KB_CATALOG, {
      archetypeId: 'push_through_lightbox',
      environment: 'outdoor',
      dimensionsMm: { width: 800, height: 400, depth: 80 },
      materialId: 'polycarbonate',
      thicknessMm: 5,
      finishId: 'frosted-opal',
      processIds: ['laser_co2'],
    });
    expect(pcResult.valid).toBe(false);
    expect(pcResult.violations.some((v) => v.process === 'laser_co2')).toBe(true);
  });

  it('enforces powder-coat oven cure before acrylic/LED mounting', () => {
    const res = validateManufacturability(DEFAULT_KB_CATALOG, {
      archetypeId: 'halo_channel_letter',
      environment: 'outdoor',
      dimensionsMm: { width: 1200, height: 400, depth: 75 },
      materialId: 'aluminum-sheet',
      thicknessMm: 2.0,
      finishId: 'powder-coat',
      processIds: ['laser_fiber', 'channel_bender', 'welding', 'paint_shop'],
      paintSpec: { assemblySequence: 'paint_after_assembly' },
    });
    expect(res.valid).toBe(false);
    expect(res.violations.some((v) => v.code === 'OVEN_CURE_ASSEMBLY_ORDER')).toBe(true);
  });

  it('flags aluminum burn-through, channel bender limits, and shallow LED cavity', () => {
    const res = validateManufacturability(DEFAULT_KB_CATALOG, {
      archetypeId: 'halo_channel_letter',
      environment: 'outdoor',
      dimensionsMm: { width: 2000, height: 500, depth: 35 },
      materialId: 'aluminum-sheet',
      thicknessMm: 1.0,
      finishId: 'pu-satin',
      ledModuleId: 'led-indoor-strip',
      cavityDepthMm: 35,
      processIds: ['channel_bender', 'welding', 'paint_shop'],
      channelSpec: {
        returnHeightMm: 20,
        minBendRadiusMm: 4,
        letterHeightMm: 100,
      },
      weldSpec: { torchClearanceMm: 15, structuralSubframe: false },
    });
    expect(res.valid).toBe(false);
    const codes = new Set(res.violations.map((v) => v.code));
    expect(codes.has('WELD_ALUMINUM_BURN_THROUGH')).toBe(true);
    expect(codes.has('CHANNEL_RETURN_HEIGHT_OUT_OF_RANGE')).toBe(true);
    expect(codes.has('CHANNEL_BEND_RADIUS_TIGHT')).toBe(true);
    expect(codes.has('CHANNEL_LETTER_HEIGHT_SMALL')).toBe(true);
    expect(codes.has('WELD_TORCH_ACCESS_TIGHT')).toBe(true);
    expect(codes.has('STRUCTURAL_SUBFRAME_REQUIRED')).toBe(true);
    expect(codes.has('LED_CAVITY_SHALLOW')).toBe(true);
    expect(codes.has('OUTDOOR_LED_IP65_REQUIRED')).toBe(true);
  });

  it('passes valid halo channel letter assembly and filters indoor materials outdoors', () => {
    const outdoor = filterCompatibleOptions(DEFAULT_KB_CATALOG, 'dimensional_mural', 'outdoor');
    expect(outdoor.materials.some((m) => m.id === 'mdf-hdhmr')).toBe(false);

    const ok = validateManufacturability(DEFAULT_KB_CATALOG, {
      archetypeId: 'halo_channel_letter',
      environment: 'outdoor',
      dimensionsMm: { width: 1200, height: 420, depth: 75 },
      materialId: 'aluminum-sheet',
      thicknessMm: 2.0,
      finishId: 'powder-coat',
      ledModuleId: 'led-3000k-ip65',
      cavityDepthMm: 75,
      processIds: ['laser_fiber', 'channel_bender', 'welding', 'paint_shop', 'general_fab'],
      channelSpec: {
        returnHeightMm: 75,
        coilGaugeMm: 1.0,
        minBendRadiusMm: 8,
        strokeClearanceMm: 22,
        letterHeightMm: 300,
      },
      weldSpec: { torchClearanceMm: 30, structuralSubframe: true },
      paintSpec: { assemblySequence: 'paint_before_acrylic_led' },
    });
    expect(ok.valid).toBe(true);
    expect(ok.status).toBe('pass');
  });
});

describe('2-point site-photo scale calibrator & true-scale artifacts', () => {
  it('computes pxPerMm and target artifact dimensions accurately', () => {
    const cal = computeScaleCalibration(
      {
        pointA: { x: 0.1, y: 0.5 },
        pointB: { x: 0.6, y: 0.5 },
        knownLengthMm: 2000,
        imageWidthPx: 2000,
        imageHeightPx: 1000,
        referenceLabel: 'Fascia beam',
        targetRegion: { x: 0.2, y: 0.2, width: 0.3, height: 0.15 },
        artifactDepthMm: 80,
      },
      new Date('2026-12-04T00:00:00Z'),
    );
    expect(cal.pixelDistance).toBe(1000);
    expect(cal.pxPerMm).toBe(0.5);
    expect(cal.mmPerPx).toBe(2);
    expect(cal.photoRealWidthMm).toBe(4000);
    expect(cal.photoRealHeightMm).toBe(2000);
    expect(cal.targetArtifactMm).toEqual({
      widthMm: 1200,
      heightMm: 300,
      depthMm: 80,
      offsetXMm: 800,
      offsetYMm: 400,
    });

    const svg = generateTrueScaleSvg({
      projectName: 'Apex Flagship',
      calibration: cal,
      materialLabel: '2 mm Aluminum',
      finishLabel: 'RAL 9005 Satin PU',
      ledLabel: '3000K IP65',
    });
    expect(svg).toContain('width="4240mm"');
    expect(svg).toContain('1200 × 300 × 80 mm');

    const dxf = generateTrueScaleDxf({
      projectName: 'Apex Flagship',
      calibration: cal,
    });
    expect(dxf).toContain('$INSUNITS');
    expect(dxf).toContain('SIGN_ENVELOPE');
    expect(dxf).toContain('MOUNTING_HOLES');
    expect(dxf).toContain('SIGN 1200x300x80mm');
  });
});
