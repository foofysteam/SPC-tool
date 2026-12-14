import { z } from 'zod';
import type { ConceptDimensionSource } from './calibration';
import { formatScrews, screwSpecSchema, stockThicknessSchema, type ScrewSpec } from './fabrication';
import {
  SHOP_PROCESSES,
  type KbArchetype,
  type KbCatalogData,
  type KbFinish,
  type KbLedModule,
  type KbMaterial,
  type ShopProcessId,
} from './kb';

export const dfmCheckInputSchema = z.object({
  archetypeId: z.string().min(1),
  environment: z.enum(['indoor', 'outdoor']),
  dimensionsMm: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    depth: z.number().positive(),
  }),
  materialId: z.string().min(1),
  thicknessMm: stockThicknessSchema,
  screws: screwSpecSchema.optional(),
  finishId: z.string().min(1),
  processIds: z.array(z.enum(SHOP_PROCESSES)).min(1),
  ledModuleId: z.string().nullable().optional(),
  cavityDepthMm: z.number().positive().nullable().optional(),
  allowSeamSplit: z.boolean().optional(),
  internalCornerRadiusMm: z.number().positive().nullable().optional(),
  channelSpec: z
    .object({
      letterHeightMm: z.number().positive().optional(),
      returnHeightMm: z.number().positive().optional(),
      coilGaugeMm: z.number().positive().optional(),
      minBendRadiusMm: z.number().positive().optional(),
      strokeClearanceMm: z.number().positive().optional(),
    })
    .optional(),
  weldSpec: z
    .object({
      torchClearanceMm: z.number().positive().optional(),
      structuralSubframe: z.boolean().optional(),
    })
    .optional(),
  paintSpec: z
    .object({
      assemblySequence: z.enum(['paint_before_acrylic_led', 'paint_after_assembly']).optional(),
      includesAcrylicOrLedDuringCure: z.boolean().optional(),
    })
    .optional(),
});
export type DfmCheckInput = z.infer<typeof dfmCheckInputSchema>;

export interface DfmViolation {
  severity: 'error' | 'warning';
  code: string;
  process: ShopProcessId;
  title: string;
  message: string;
  actualValue: string;
  limitValue: string;
  placeholderSpec: boolean;
  suggestedFix: string;
}

export interface DfmReport {
  valid: boolean;
  status: 'pass' | 'pass_with_warnings' | 'fail';
  violations: DfmViolation[];
  compiledConstraintsSummary: string;
  provenance?: {
    kbVersion: number;
    scope: 'submitted_inputs_only';
    dimensionsMm: DfmCheckInput['dimensionsMm'];
    dimensionSource: ConceptDimensionSource;
    usesPlaceholderSpecs: boolean;
    notChecked: string[];
    notice: string;
  };
  remediation?: {
    provider?: string;
    model?: string;
    summary?: string;
    unavailableReason?: string;
  };
}

export interface CompatibleOptions {
  materials: KbMaterial[];
  finishes: KbFinish[];
  ledModules: KbLedModule[];
  archetype: KbArchetype | null;
}

/** Preventative UI & compiler filtering based on archetype and indoor/outdoor rating. */
export function filterCompatibleOptions(
  catalog: KbCatalogData,
  archetypeId: string,
  environment: 'indoor' | 'outdoor',
): CompatibleOptions {
  const archetype = catalog.archetypes.find((a) => a.id === archetypeId) ?? null;
  const materials = catalog.materials.filter((m) => {
    if (environment === 'outdoor' && !m.outdoorRated) return false;
    if (!archetype) return true;
    return archetype.recommendedMaterialIds.includes(m.id);
  });
  const allowedCategories = new Set(materials.map((m) => m.category));
  const finishes = catalog.finishes.filter((f) => {
    if (environment === 'outdoor' && !f.outdoorRated) return false;
    if (!f.compatibleCategories.some((c) => allowedCategories.has(c))) return false;
    if (!archetype) return true;
    return archetype.recommendedFinishIds.includes(f.id);
  });
  const ledModules = catalog.ledModules.filter((l) => {
    if (environment === 'outdoor' && !l.outdoorRated) return false;
    if (!archetype || archetype.recommendedLedIds.length === 0) return true;
    return archetype.recommendedLedIds.includes(l.id);
  });
  return { materials, finishes, ledModules, archetype };
}

function fitsBed(w: number, h: number, bedW: number, bedL: number): boolean {
  return (w <= bedW && h <= bedL) || (h <= bedW && w <= bedL);
}

const SCREW_NOTICE = 'Screw fit, retention and placement are unchecked.';

function screwSummary(screws: ScrewSpec = { mode: 'unspecified' }): string {
  const choice = formatScrews(screws);
  return `${screws.mode === 'specified' ? `Requested screws: ${choice}` : choice}. ${SCREW_NOTICE}`;
}

export function validateManufacturability(catalog: KbCatalogData, input: DfmCheckInput): DfmReport {
  const violations: DfmViolation[] = [];
  const material = catalog.materials.find((m) => m.id === input.materialId);
  const finish = catalog.finishes.find((f) => f.id === input.finishId);
  const led = input.ledModuleId
    ? catalog.ledModules.find((l) => l.id === input.ledModuleId)
    : undefined;
  const { machines } = catalog;
  const { width, height, depth } = input.dimensionsMm;

  if (!material) {
    violations.push({
      severity: 'error',
      code: 'UNKNOWN_MATERIAL',
      process: 'general_fab',
      title: 'Unknown substrate material',
      message: `Material "${input.materialId}" is not in the shop Knowledge Base.`,
      actualValue: input.materialId,
      limitValue: 'Known KB material',
      placeholderSpec: false,
      suggestedFix: 'Select a valid substrate from the SpaceCrafter Knowledge Base.',
    });
  }

  if (!finish) {
    violations.push({
      severity: 'error',
      code: 'UNKNOWN_FINISH',
      process: 'paint_shop',
      title: 'Unknown finish',
      message: `Finish "${input.finishId}" is not in the shop Knowledge Base.`,
      actualValue: input.finishId,
      limitValue: 'Known KB finish',
      placeholderSpec: false,
      suggestedFix: 'Select a valid finish from the Knowledge Base.',
    });
  }

  if (input.ledModuleId && !led) {
    violations.push({
      severity: 'error',
      code: 'UNKNOWN_LED_MODULE',
      process: 'general_fab',
      title: 'Unknown LED module',
      message: `LED module "${input.ledModuleId}" is not in the shop Knowledge Base; illumination checks were not run.`,
      actualValue: input.ledModuleId,
      limitValue: 'Known KB LED module',
      placeholderSpec: false,
      suggestedFix: 'Choose a listed LED module or explicitly select non-illuminated.',
    });
  }

  if (material) {
    if (input.environment === 'outdoor' && !material.outdoorRated) {
      violations.push({
        severity: 'error',
        code: 'INDOOR_ONLY_MATERIAL',
        process: 'general_fab',
        title: 'Material not rated for outdoor exposure',
        message: `${material.name} (${material.ipRating}) is indoor-only and will delaminate or swell outdoors.`,
        actualValue: `${material.name} (outdoor=false)`,
        limitValue: 'Outdoor-rated substrate',
        placeholderSpec: material.placeholderSpec,
        suggestedFix: 'Switch to Aluminum Sheet, SS 304, ACP, or Cast Acrylic for outdoor signage.',
      });
    }

    if (!material.thicknessesMm.includes(input.thicknessMm)) {
      violations.push({
        severity: 'warning',
        code: 'NON_STANDARD_THICKNESS',
        process: 'general_fab',
        title: 'Non-standard sheet thickness',
        message: `${input.thicknessMm} mm is outside standard stocked gauges for ${material.name}.`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `${material.thicknessesMm.join(', ')} mm`,
        placeholderSpec: material.placeholderSpec,
        suggestedFix: `Use a stocked thickness (${material.thicknessesMm.join(' / ')} mm) or confirm custom mill order.`,
      });
    }

    // Forbidden material/process combinations (e.g., PVC on CO2 laser)
    for (const proc of input.processIds) {
      const forbidden = material.forbiddenProcesses.find((fp) => fp.process === proc);
      if (forbidden) {
        violations.push({
          severity: 'error',
          code:
            material.id === 'vinyl-pvc' && (proc === 'laser_co2' || proc === 'laser_fiber')
              ? 'PVC_ON_LASER_BLOCKED'
              : `FORBIDDEN_PROCESS_${proc.toUpperCase()}`,
          process: proc,
          title: `${material.name} blocked on ${proc.replace('_', ' ')}`,
          message: forbidden.reason,
          actualValue: `${material.id} + ${proc}`,
          limitValue: `Allowed: ${material.allowedProcesses.join(', ')}`,
          placeholderSpec: material.placeholderSpec,
          suggestedFix: `Remove ${proc} and route using an allowed process (${material.allowedProcesses.join(', ')}).`,
        });
      }
    }

    // Raw sheet envelope check
    if (!fitsBed(width, height, material.maxSheetMm.width, material.maxSheetMm.height)) {
      violations.push({
        severity: input.allowSeamSplit ? 'warning' : 'error',
        code: 'EXCEEDS_RAW_SHEET_ENVELOPE',
        process: 'general_fab',
        title: 'Artifact exceeds single raw sheet size',
        message: `${width}×${height} mm exceeds ${material.name} sheet (${material.maxSheetMm.width}×${material.maxSheetMm.height} mm).`,
        actualValue: `${width}×${height} mm`,
        limitValue: `${material.maxSheetMm.width}×${material.maxSheetMm.height} mm`,
        placeholderSpec: material.placeholderSpec,
        suggestedFix: input.allowSeamSplit
          ? 'Seam-split joinery enabled; add backing cleats/splice plates at panel joints.'
          : 'Enable multi-panel seam splitting or reduce panel dimensions to fit stocked sheets.',
      });
    }
  }

  // Finish compatibility & paint shop rules
  if (finish && material) {
    if (!finish.compatibleCategories.includes(material.category)) {
      violations.push({
        severity: 'error',
        code: 'INCOMPATIBLE_FINISH_SUBSTRATE',
        process: 'paint_shop',
        title: 'Finish incompatible with substrate',
        message: `${finish.name} cannot be applied directly to ${material.category} (${material.name}).`,
        actualValue: `${finish.id} on ${material.category}`,
        limitValue: `Compatible: ${finish.compatibleCategories.join(', ')}`,
        placeholderSpec: finish.placeholderSpec,
        suggestedFix: 'Select a compatible finish for this substrate category.',
      });
    }
    if (input.environment === 'outdoor' && !finish.outdoorRated) {
      violations.push({
        severity: 'error',
        code: 'INDOOR_ONLY_FINISH',
        process: 'paint_shop',
        title: 'Finish not rated for outdoor UV/weather',
        message: `${finish.name} lacks outdoor UV protection.`,
        actualValue: `${finish.id} (outdoor=false)`,
        limitValue: 'Outdoor-rated finish',
        placeholderSpec: finish.placeholderSpec,
        suggestedFix: 'Select PU spray paint, automotive metallic, or architectural powder coat.',
      });
    }
  }

  // 1. CNC Router
  if (input.processIds.includes('cnc_router')) {
    const cnc = machines.cncRouter;
    if (!fitsBed(width, height, cnc.bedWidthMm, cnc.bedLengthMm)) {
      violations.push({
        severity: input.allowSeamSplit ? 'warning' : 'error',
        code: 'CNC_BED_EXCEEDED',
        process: 'cnc_router',
        title: 'Exceeds CNC router bed envelope',
        message: `Panel ${width}×${height} mm exceeds CNC bed (${cnc.bedWidthMm}×${cnc.bedLengthMm} mm).`,
        actualValue: `${width}×${height} mm`,
        limitValue: `${cnc.bedWidthMm}×${cnc.bedLengthMm} mm`,
        placeholderSpec: cnc.placeholderSpec,
        suggestedFix: input.allowSeamSplit
          ? 'Split CNC toolpath across indexed tiles with dowel registration.'
          : 'Enable seam splitting or scale down to fit the CNC router bed.',
      });
    }
    if (input.thicknessMm > cnc.maxCutDepthMm) {
      violations.push({
        severity: 'error',
        code: 'CNC_MAX_DEPTH_EXCEEDED',
        process: 'cnc_router',
        title: 'Exceeds CNC max cut depth',
        message: `${input.thicknessMm} mm exceeds CNC max single-setup depth (${cnc.maxCutDepthMm} mm).`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `<= ${cnc.maxCutDepthMm} mm`,
        placeholderSpec: cnc.placeholderSpec,
        suggestedFix: 'Reduce material thickness or laminate multi-layer slabs after routing.',
      });
    }
    if (
      input.internalCornerRadiusMm !== null &&
      input.internalCornerRadiusMm !== undefined &&
      input.internalCornerRadiusMm < cnc.minInternalCornerRadiusMm
    ) {
      violations.push({
        severity: 'warning',
        code: 'CNC_CORNER_RADIUS_TIGHT',
        process: 'cnc_router',
        title: 'Internal corner radius smaller than router endmill',
        message: `Internal radius ${input.internalCornerRadiusMm} mm is tighter than min endmill radius ${cnc.minInternalCornerRadiusMm} mm.`,
        actualValue: `${input.internalCornerRadiusMm} mm`,
        limitValue: `>= ${cnc.minInternalCornerRadiusMm} mm`,
        placeholderSpec: cnc.placeholderSpec,
        suggestedFix: `Add >= ${cnc.minInternalCornerRadiusMm} mm corner fillets/dogbones or finish corners by laser/hand.`,
      });
    }
  }

  // 2. Laser CO2
  if (input.processIds.includes('laser_co2')) {
    const co2 = machines.laserCo2;
    if (material && co2.blockedCategories.includes(material.category)) {
      const alreadyBlocked = violations.some(
        (v) => v.process === 'laser_co2' && v.severity === 'error',
      );
      if (!alreadyBlocked) {
        violations.push({
          severity: 'error',
          code: 'CO2_LASER_BLOCKED_CATEGORY',
          process: 'laser_co2',
          title: 'Substrate category blocked on CO2 laser',
          message: `${material.category} is unsafe or unsuitable for CO2 laser cutting.`,
          actualValue: material.category,
          limitValue: `Blocked: ${co2.blockedCategories.join(', ')}`,
          placeholderSpec: co2.placeholderSpec,
          suggestedFix: 'Use CNC router or plotter cutting instead of CO2 laser.',
        });
      }
    }
    if (!fitsBed(width, height, co2.bedWidthMm, co2.bedLengthMm)) {
      violations.push({
        severity: input.allowSeamSplit ? 'warning' : 'error',
        code: 'CO2_LASER_BED_EXCEEDED',
        process: 'laser_co2',
        title: 'Exceeds CO2 laser bed',
        message: `${width}×${height} mm exceeds CO2 laser bed (${co2.bedWidthMm}×${co2.bedLengthMm} mm).`,
        actualValue: `${width}×${height} mm`,
        limitValue: `${co2.bedWidthMm}×${co2.bedLengthMm} mm`,
        placeholderSpec: co2.placeholderSpec,
        suggestedFix: 'Enable seam splitting or switch oversized backings to CNC router.',
      });
    }
    if (material?.category === 'acrylic' && input.thicknessMm > co2.maxAcrylicThicknessMm) {
      violations.push({
        severity: 'error',
        code: 'CO2_ACRYLIC_THICKNESS_EXCEEDED',
        process: 'laser_co2',
        title: 'Acrylic exceeds CO2 laser cut thickness',
        message: `${input.thicknessMm} mm acrylic exceeds CO2 max (${co2.maxAcrylicThicknessMm} mm).`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `<= ${co2.maxAcrylicThicknessMm} mm`,
        placeholderSpec: co2.placeholderSpec,
        suggestedFix: 'Use CNC router with flame/diamond polish or reduce acrylic thickness.',
      });
    }
    if (material?.category === 'wood' && input.thicknessMm > co2.maxWoodThicknessMm) {
      violations.push({
        severity: 'error',
        code: 'CO2_WOOD_THICKNESS_EXCEEDED',
        process: 'laser_co2',
        title: 'Wood/HDHMR exceeds CO2 laser cut thickness',
        message: `${input.thicknessMm} mm wood exceeds CO2 max (${co2.maxWoodThicknessMm} mm).`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `<= ${co2.maxWoodThicknessMm} mm`,
        placeholderSpec: co2.placeholderSpec,
        suggestedFix: 'Route thick HDHMR/MDF on the CNC router.',
      });
    }
  }

  // 3. Laser Fiber
  if (input.processIds.includes('laser_fiber')) {
    const fiber = machines.laserFiber;
    if (!fitsBed(width, height, fiber.bedWidthMm, fiber.bedLengthMm)) {
      violations.push({
        severity: input.allowSeamSplit ? 'warning' : 'error',
        code: 'FIBER_LASER_BED_EXCEEDED',
        process: 'laser_fiber',
        title: 'Exceeds fiber laser bed',
        message: `${width}×${height} mm exceeds fiber laser bed (${fiber.bedWidthMm}×${fiber.bedLengthMm} mm).`,
        actualValue: `${width}×${height} mm`,
        limitValue: `${fiber.bedWidthMm}×${fiber.bedLengthMm} mm`,
        placeholderSpec: fiber.placeholderSpec,
        suggestedFix: 'Split oversized fascia panels into modular sections.',
      });
    }
    if (material?.id === 'aluminum-sheet' && input.thicknessMm > fiber.maxAluminumThicknessMm) {
      violations.push({
        severity: 'error',
        code: 'FIBER_ALUMINUM_THICKNESS_EXCEEDED',
        process: 'laser_fiber',
        title: 'Aluminum exceeds fiber laser max thickness',
        message: `${input.thicknessMm} mm aluminum exceeds fiber laser cap (${fiber.maxAluminumThicknessMm} mm).`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `<= ${fiber.maxAluminumThicknessMm} mm`,
        placeholderSpec: fiber.placeholderSpec,
        suggestedFix: 'CNC route thick aluminum plate or reduce gauge.',
      });
    }
    if (material?.id === 'ss-304' && input.thicknessMm > fiber.maxStainlessThicknessMm) {
      violations.push({
        severity: 'error',
        code: 'FIBER_SS_THICKNESS_EXCEEDED',
        process: 'laser_fiber',
        title: 'Stainless steel exceeds fiber laser max thickness',
        message: `${input.thicknessMm} mm SS exceeds fiber laser cap (${fiber.maxStainlessThicknessMm} mm).`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `<= ${fiber.maxStainlessThicknessMm} mm`,
        placeholderSpec: fiber.placeholderSpec,
        suggestedFix: `Use <= ${fiber.maxStainlessThicknessMm} mm SS 304 or outsource waterjet cutting.`,
      });
    }
    if (material?.id === 'mild-steel' && input.thicknessMm > fiber.maxMildSteelThicknessMm) {
      violations.push({
        severity: 'error',
        code: 'FIBER_MS_THICKNESS_EXCEEDED',
        process: 'laser_fiber',
        title: 'Mild steel exceeds fiber laser max thickness',
        message: `${input.thicknessMm} mm mild steel exceeds fiber laser cap (${fiber.maxMildSteelThicknessMm} mm).`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `<= ${fiber.maxMildSteelThicknessMm} mm`,
        placeholderSpec: fiber.placeholderSpec,
        suggestedFix: `Reduce mild steel gauge to <= ${fiber.maxMildSteelThicknessMm} mm.`,
      });
    }
  }

  // 4. Channel Bender
  if (input.processIds.includes('channel_bender')) {
    const bender = machines.channelBender;
    const returnH = input.channelSpec?.returnHeightMm ?? depth;
    if (returnH < bender.minReturnHeightMm || returnH > bender.maxReturnHeightMm) {
      violations.push({
        severity: 'error',
        code: 'CHANNEL_RETURN_HEIGHT_OUT_OF_RANGE',
        process: 'channel_bender',
        title: 'Return height outside channel bender coil range',
        message: `Return depth ${returnH} mm is outside automated coil capacity (${bender.minReturnHeightMm}–${bender.maxReturnHeightMm} mm).`,
        actualValue: `${returnH} mm`,
        limitValue: `${bender.minReturnHeightMm}–${bender.maxReturnHeightMm} mm`,
        placeholderSpec: bender.placeholderSpec,
        suggestedFix: `Adjust return depth within ${bender.minReturnHeightMm}–${bender.maxReturnHeightMm} mm or fabricate returns manually.`,
      });
    }
    if (
      input.channelSpec?.coilGaugeMm !== undefined &&
      (input.channelSpec.coilGaugeMm < bender.minCoilGaugeMm ||
        input.channelSpec.coilGaugeMm > bender.maxCoilGaugeMm)
    ) {
      violations.push({
        severity: 'error',
        code: 'CHANNEL_COIL_GAUGE_OUT_OF_RANGE',
        process: 'channel_bender',
        title: 'Coil gauge unsupported by channel bender',
        message: `Coil gauge ${input.channelSpec.coilGaugeMm} mm is outside ${bender.minCoilGaugeMm}–${bender.maxCoilGaugeMm} mm.`,
        actualValue: `${input.channelSpec.coilGaugeMm} mm`,
        limitValue: `${bender.minCoilGaugeMm}–${bender.maxCoilGaugeMm} mm`,
        placeholderSpec: bender.placeholderSpec,
        suggestedFix: `Specify ${bender.minCoilGaugeMm}–${bender.maxCoilGaugeMm} mm aluminum/SS coil.`,
      });
    }
    if (
      input.channelSpec?.minBendRadiusMm !== undefined &&
      input.channelSpec.minBendRadiusMm < bender.minBendRadiusMm
    ) {
      violations.push({
        severity: 'warning',
        code: 'CHANNEL_BEND_RADIUS_TIGHT',
        process: 'channel_bender',
        title: 'Tight bend radius below automated bender minimum',
        message: `Letter bend radius ${input.channelSpec.minBendRadiusMm} mm is tighter than ${bender.minBendRadiusMm} mm.`,
        actualValue: `${input.channelSpec.minBendRadiusMm} mm`,
        limitValue: `>= ${bender.minBendRadiusMm} mm`,
        placeholderSpec: bender.placeholderSpec,
        suggestedFix:
          'Soften sharp serifs/vertices to >= 7 mm radius or notch and hand-weld corners.',
      });
    }
    if (
      input.channelSpec?.strokeClearanceMm !== undefined &&
      input.channelSpec.strokeClearanceMm < bender.minStrokeClearanceMm
    ) {
      violations.push({
        severity: 'warning',
        code: 'CHANNEL_STROKE_CLEARANCE_LOW',
        process: 'channel_bender',
        title: 'Narrow letter stroke blocks bender head',
        message: `Stroke clearance ${input.channelSpec.strokeClearanceMm} mm is below ${bender.minStrokeClearanceMm} mm.`,
        actualValue: `${input.channelSpec.strokeClearanceMm} mm`,
        limitValue: `>= ${bender.minStrokeClearanceMm} mm`,
        placeholderSpec: bender.placeholderSpec,
        suggestedFix:
          'Increase letter stroke weight or switch to push-through/solid CNC-routed acrylic.',
      });
    }
    if (
      input.channelSpec?.letterHeightMm !== undefined &&
      input.channelSpec.letterHeightMm < bender.minAutomatedLetterHeightMm
    ) {
      violations.push({
        severity: 'warning',
        code: 'CHANNEL_LETTER_HEIGHT_SMALL',
        process: 'channel_bender',
        title: 'Letter height too small for automated channel bending',
        message: `Letter height ${input.channelSpec.letterHeightMm} mm is below ${bender.minAutomatedLetterHeightMm} mm minimum.`,
        actualValue: `${input.channelSpec.letterHeightMm} mm`,
        limitValue: `>= ${bender.minAutomatedLetterHeightMm} mm`,
        placeholderSpec: bender.placeholderSpec,
        suggestedFix: 'Hand-fabricate returns or switch to CNC-routed solid metal/acrylic letters.',
      });
    }
  }

  // 5. Aluminum & Hand Welding
  if (input.processIds.includes('welding')) {
    const weld = machines.welding;
    if (material?.id === 'aluminum-sheet' && input.thicknessMm < weld.minAluminumThicknessMm) {
      violations.push({
        severity: 'error',
        code: 'WELD_ALUMINUM_BURN_THROUGH',
        process: 'welding',
        title: 'Aluminum too thin for TIG/MIG welding',
        message: `${input.thicknessMm} mm aluminum risks burn-through below ${weld.minAluminumThicknessMm} mm.`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `>= ${weld.minAluminumThicknessMm} mm`,
        placeholderSpec: weld.placeholderSpec,
        suggestedFix: `Step up aluminum gauge to >= ${weld.minAluminumThicknessMm} mm or clinch/epoxy-bond returns.`,
      });
    } else if (
      material?.category === 'metal' &&
      material.id !== 'aluminum-sheet' &&
      input.thicknessMm < weld.minSteelThicknessMm
    ) {
      violations.push({
        severity: 'error',
        code: 'WELD_STEEL_THICKNESS_LOW',
        process: 'welding',
        title: 'Steel gauge too thin for hand welding',
        message: `${input.thicknessMm} mm steel is below ${weld.minSteelThicknessMm} mm weld minimum.`,
        actualValue: `${input.thicknessMm} mm`,
        limitValue: `>= ${weld.minSteelThicknessMm} mm`,
        placeholderSpec: weld.placeholderSpec,
        suggestedFix: `Increase steel thickness to >= ${weld.minSteelThicknessMm} mm or spot-tack/braze.`,
      });
    }
    if (
      input.weldSpec?.torchClearanceMm !== undefined &&
      input.weldSpec.torchClearanceMm < weld.minTorchClearanceMm
    ) {
      violations.push({
        severity: 'warning',
        code: 'WELD_TORCH_ACCESS_TIGHT',
        process: 'welding',
        title: 'Insufficient TIG torch clearance inside return',
        message: `Internal cavity clearance ${input.weldSpec.torchClearanceMm} mm is under ${weld.minTorchClearanceMm} mm.`,
        actualValue: `${input.weldSpec.torchClearanceMm} mm`,
        limitValue: `>= ${weld.minTorchClearanceMm} mm`,
        placeholderSpec: weld.placeholderSpec,
        suggestedFix: 'Widen stroke pocket or weld externally and grind flush.',
      });
    }
    if (
      Math.max(width, height) > weld.structuralSubframeSpanThresholdMm &&
      !input.weldSpec?.structuralSubframe
    ) {
      violations.push({
        severity: 'warning',
        code: 'STRUCTURAL_SUBFRAME_REQUIRED',
        process: 'welding',
        title: 'Large span requires welded structural sub-frame',
        message: `Span ${Math.max(width, height)} mm exceeds ${weld.structuralSubframeSpanThresholdMm} mm.`,
        actualValue: `${Math.max(width, height)} mm`,
        limitValue: `> ${weld.structuralSubframeSpanThresholdMm} mm triggers sub-frame`,
        placeholderSpec: weld.placeholderSpec,
        suggestedFix:
          'Include welded SHS/angle-iron internal sub-frame and engineer mounting anchors.',
      });
    }
  }

  // 6. Paint Shop
  if (input.processIds.includes('paint_shop')) {
    const paint = machines.paintShop;
    const fitsBooth =
      width <= paint.boothWidthMm && height <= paint.boothHeightMm && depth <= paint.boothDepthMm;
    if (!fitsBooth) {
      violations.push({
        severity: input.allowSeamSplit ? 'warning' : 'error',
        code: 'PAINT_BOOTH_ENVELOPE_EXCEEDED',
        process: 'paint_shop',
        title: 'Exceeds paint booth / curing oven envelope',
        message: `${width}×${height}×${depth} mm exceeds booth (${paint.boothWidthMm}×${paint.boothHeightMm}×${paint.boothDepthMm} mm).`,
        actualValue: `${width}×${height}×${depth} mm`,
        limitValue: `${paint.boothWidthMm}×${paint.boothHeightMm}×${paint.boothDepthMm} mm`,
        placeholderSpec: paint.placeholderSpec,
        suggestedFix: 'Split assembly into paintable sub-sections before final site assembly.',
      });
    }
    if (
      paint.enforceCureBeforeAcrylicAndLed &&
      finish?.requiresOvenCure &&
      (input.paintSpec?.assemblySequence === 'paint_after_assembly' ||
        input.paintSpec?.includesAcrylicOrLedDuringCure)
    ) {
      violations.push({
        severity: 'error',
        code: 'OVEN_CURE_ASSEMBLY_ORDER',
        process: 'paint_shop',
        title: 'Oven cure violates acrylic/LED assembly order',
        message: `${finish.name} cures at ${finish.cureTempC ?? paint.maxOvenTempC}C and will melt acrylic, vinyl, and LEDs if cured post-assembly.`,
        actualValue: 'paint_after_assembly',
        limitValue: 'paint_before_acrylic_led',
        placeholderSpec: paint.placeholderSpec,
        suggestedFix:
          'Bake powder coat on bare metal housings FIRST; mount acrylic faces, vinyl, and LEDs only after cool-down.',
      });
    }
    if (finish?.requiresEtchPrimerOnMetals && material?.category === 'metal') {
      violations.push({
        severity: 'warning',
        code: 'ETCH_PRIMER_PREP_REQUIRED',
        process: 'paint_shop',
        title: 'Etch primer prep required before PU spray',
        message: `${material.name} requires degreasing, scuff-sanding, and epoxy/etch primer prior to ${finish.name}.`,
        actualValue: material.id,
        limitValue: 'Etch primer + 2K PU system',
        placeholderSpec: finish.placeholderSpec,
        suggestedFix: 'Schedule acid-etch/epoxy primer coat in paint-shop traveller.',
      });
    }
  }

  // 7. LED & General Fabrication
  if (led) {
    const effectiveCavity = input.cavityDepthMm ?? depth;
    if (effectiveCavity < led.minCavityDepthMm) {
      violations.push({
        severity: 'warning',
        code: 'LED_CAVITY_SHALLOW',
        process: 'general_fab',
        title: 'Shallow LED cavity risks hotspots',
        message: `Cavity depth ${effectiveCavity} mm is shallower than ${led.minCavityDepthMm} mm minimum for ${led.name}.`,
        actualValue: `${effectiveCavity} mm`,
        limitValue: `>= ${led.minCavityDepthMm} mm`,
        placeholderSpec: led.placeholderSpec,
        suggestedFix: `Increase return depth to >= ${led.minCavityDepthMm} mm or tighten module pitch below ${led.recommendedPitchMm} mm.`,
      });
    }
    if (
      machines.generalFab.requireIp65OutdoorLed &&
      input.environment === 'outdoor' &&
      !led.outdoorRated
    ) {
      violations.push({
        severity: 'error',
        code: 'OUTDOOR_LED_IP65_REQUIRED',
        process: 'general_fab',
        title: 'Outdoor sign requires IP65+ LED modules',
        message: `${led.name} (${led.ipRating}) is not waterproof for outdoor installation.`,
        actualValue: led.ipRating,
        limitValue: 'IP65 or higher',
        placeholderSpec: led.placeholderSpec,
        suggestedFix: 'Switch to IP65 3000K or 6500K waterproof modules.',
      });
    }
  }

  if (input.screws?.mode === 'specified') {
    violations.push({
      severity: 'warning',
      code: 'SCREW_REVIEW_REQUIRED',
      process: 'general_fab',
      title: 'Screw specification requires shop review',
      message: SCREW_NOTICE,
      actualValue: formatScrews(input.screws),
      limitValue: 'No fastening rules applied',
      placeholderSpec: false,
      suggestedFix: 'Have the shop review the requested screws against the actual assembly.',
    });
  }

  const hasError = violations.some((v) => v.severity === 'error');
  const hasWarning = violations.some((v) => v.severity === 'warning');
  const status: DfmReport['status'] = hasError
    ? 'fail'
    : hasWarning
      ? 'pass_with_warnings'
      : 'pass';

  const summaryParts = [
    `${width}×${height}×${depth} mm (${input.environment})`,
    `${input.thicknessMm} mm ${material?.name ?? input.materialId}`,
    finish ? finish.name : input.finishId,
    led
      ? `${led.kelvin}K ${led.ipRating} LED`
      : input.ledModuleId
        ? `Unknown LED module: ${input.ledModuleId}`
        : 'Non-illuminated',
    `Processes: ${input.processIds.join(', ')}`,
    screwSummary(input.screws),
  ];

  return {
    valid: !hasError,
    status,
    violations,
    compiledConstraintsSummary: summaryParts.join(' | '),
  };
}

export interface PromptCompilationContext {
  userPrompt: string;
  archetype?: KbArchetype | null;
  material?: KbMaterial | null;
  finish?: KbFinish | null;
  ledModule?: KbLedModule | null;
  environment: 'indoor' | 'outdoor';
  dimensionsMm: { width: number; height: number; depth: number };
  thicknessMm: number;
  screws?: ScrewSpec;
  brandColorsHex?: string[];
  brandNotes?: string;
  calibrationSummary?: string;
  dfmSummary?: string;
}

export function compileDeterministicGroundedPrompt(ctx: PromptCompilationContext): {
  compiledPrompt: string;
  negativeConstraints: string;
} {
  const parts: string[] = [];
  if (ctx.archetype) {
    parts.push(
      `Architectural spatial branding concept for ${ctx.archetype.name} (${ctx.environment} installation, ${ctx.dimensionsMm.width}×${ctx.dimensionsMm.height}×${ctx.dimensionsMm.depth} mm).`,
    );
  } else {
    parts.push(
      `Architectural spatial branding installation (${ctx.environment}, ${ctx.dimensionsMm.width}×${ctx.dimensionsMm.height}×${ctx.dimensionsMm.depth} mm).`,
    );
  }
  parts.push(`Design brief: ${ctx.userPrompt.trim()}.`);
  if (ctx.material && ctx.finish) {
    parts.push(
      `Physical fabrication stack: ${ctx.thicknessMm} mm ${ctx.material.name} finished in ${ctx.finish.promptCue}.`,
    );
  }
  if (ctx.ledModule) {
    parts.push(
      `Illumination: ${ctx.ledModule.kelvin}K LED modules (${ctx.ledModule.ipRating}) with even light diffusion and crisp architectural wall spill.`,
    );
  }
  if (ctx.brandColorsHex && ctx.brandColorsHex.length > 0) {
    parts.push(`Brand color palette: ${ctx.brandColorsHex.slice(0, 8).join(', ')}.`);
  }
  if (ctx.brandNotes) {
    parts.push(`Brand guidelines: ${ctx.brandNotes}`);
  }
  if (ctx.calibrationSummary) {
    parts.push(`Estimated site reference (not a survey): ${ctx.calibrationSummary}.`);
  }
  if (ctx.dfmSummary) {
    parts.push(`Shop-floor constraints: ${ctx.dfmSummary}`);
  }
  const screws = screwSummary(ctx.screws);
  if (!ctx.dfmSummary?.includes(screws)) parts.push(screws);
  parts.push(
    'Photorealistic architectural photography, physically accurate material reflections, sharp typography, no floating or impossible geometry.',
  );

  const negativeConstraints =
    'Do not infer fasteners or mounting locations. Avoid cartoon renders, distorted brand text, impossible paper-thin metal bends, visible LED hotspot dots, melting acrylic edges, or watermark overlays.';

  return {
    compiledPrompt: parts.join(' '),
    negativeConstraints,
  };
}
