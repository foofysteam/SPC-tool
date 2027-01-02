import { z } from 'zod';

export const SHOP_PROCESSES = [
  'cnc_router',
  'laser_co2',
  'laser_fiber',
  'channel_bender',
  'welding',
  'paint_shop',
  'general_fab',
] as const;
export type ShopProcessId = (typeof SHOP_PROCESSES)[number];

export const MATERIAL_CATEGORIES = [
  'acrylic',
  'composite',
  'wood',
  'metal',
  'polymer',
  'vinyl',
  'textile',
] as const;
export type MaterialCategory = (typeof MATERIAL_CATEGORIES)[number];

export const shaderProfileSchema = z.object({
  baseColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  roughness: z.number().min(0).max(1),
  metalness: z.number().min(0).max(1),
  transmission: z.number().min(0).max(1).default(0),
  ior: z.number().min(1).max(2.6).default(1.49),
  emissive: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  clearcoat: z.number().min(0).max(1).default(0),
});
export type ShaderProfile = z.infer<typeof shaderProfileSchema>;

export const kbMaterialSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.enum(MATERIAL_CATEGORIES),
  thicknessesMm: z.array(z.number().positive()).min(1),
  maxSheetMm: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  outdoorRated: z.boolean(),
  ipRating: z.string().min(1),
  allowedProcesses: z.array(z.enum(SHOP_PROCESSES)),
  forbiddenProcesses: z
    .array(
      z.object({
        process: z.enum(SHOP_PROCESSES),
        reason: z.string().min(1),
      }),
    )
    .default([]),
  shaderProfile: shaderProfileSchema,
  placeholderSpec: z.boolean().default(true),
  specNote: z.string().default('[PLACEHOLDER — confirm shop spec]'),
});
export type KbMaterial = z.infer<typeof kbMaterialSchema>;

export const kbFinishSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  requiresOvenCure: z.boolean(),
  cureTempC: z.number().nonnegative().nullable().default(null),
  compatibleCategories: z.array(z.enum(MATERIAL_CATEGORIES)).min(1),
  requiresEtchPrimerOnMetals: z.boolean().default(false),
  outdoorRated: z.boolean(),
  promptCue: z.string().min(1),
  placeholderSpec: z.boolean().default(true),
  specNote: z.string().default('[PLACEHOLDER — confirm shop spec]'),
});
export type KbFinish = z.infer<typeof kbFinishSchema>;

export const kbLedModuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kelvin: z.number().int().min(1800).max(10000),
  ipRating: z.string().min(1),
  minCavityDepthMm: z.number().positive(),
  recommendedPitchMm: z.number().positive(),
  wattsPerModule: z.number().positive(),
  outdoorRated: z.boolean(),
  emissiveHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  placeholderSpec: z.boolean().default(true),
  specNote: z.string().default('[PLACEHOLDER — confirm shop spec]'),
});
export type KbLedModule = z.infer<typeof kbLedModuleSchema>;

export const kbMachineLimitsSchema = z.object({
  cncRouter: z.object({
    bedWidthMm: z.number().positive(),
    bedLengthMm: z.number().positive(),
    minInternalCornerRadiusMm: z.number().positive(),
    maxCutDepthMm: z.number().positive(),
    placeholderSpec: z.boolean().default(true),
    specNote: z.string(),
  }),
  laserCo2: z.object({
    bedWidthMm: z.number().positive(),
    bedLengthMm: z.number().positive(),
    kerfMm: z.number().positive(),
    maxAcrylicThicknessMm: z.number().positive(),
    maxWoodThicknessMm: z.number().positive(),
    blockedCategories: z.array(z.enum(MATERIAL_CATEGORIES)),
    placeholderSpec: z.boolean().default(true),
    specNote: z.string(),
  }),
  laserFiber: z.object({
    bedWidthMm: z.number().positive(),
    bedLengthMm: z.number().positive(),
    kerfMm: z.number().positive(),
    maxAluminumThicknessMm: z.number().positive(),
    maxStainlessThicknessMm: z.number().positive(),
    maxMildSteelThicknessMm: z.number().positive(),
    placeholderSpec: z.boolean().default(true),
    specNote: z.string(),
  }),
  channelBender: z.object({
    minReturnHeightMm: z.number().positive(),
    maxReturnHeightMm: z.number().positive(),
    minCoilGaugeMm: z.number().positive(),
    maxCoilGaugeMm: z.number().positive(),
    minBendRadiusMm: z.number().positive(),
    minStrokeClearanceMm: z.number().positive(),
    minAutomatedLetterHeightMm: z.number().positive(),
    placeholderSpec: z.boolean().default(true),
    specNote: z.string(),
  }),
  welding: z.object({
    minAluminumThicknessMm: z.number().positive(),
    minSteelThicknessMm: z.number().positive(),
    minTorchClearanceMm: z.number().positive(),
    weldSeamGrindAllowanceMm: z.number().nonnegative(),
    structuralSubframeSpanThresholdMm: z.number().positive(),
    placeholderSpec: z.boolean().default(true),
    specNote: z.string(),
  }),
  paintShop: z.object({
    boothWidthMm: z.number().positive(),
    boothHeightMm: z.number().positive(),
    boothDepthMm: z.number().positive(),
    maxOvenTempC: z.number().positive(),
    enforceCureBeforeAcrylicAndLed: z.boolean().default(true),
    placeholderSpec: z.boolean().default(true),
    specNote: z.string(),
  }),
  generalFab: z.object({
    minLedCavityDepthMm: z.number().positive(),
    requireIp65OutdoorLed: z.boolean().default(true),
    seamSplitRequiredAboveSheet: z.boolean().default(true),
    placeholderSpec: z.boolean().default(true),
    specNote: z.string(),
  }),
});
export type KbMachineLimits = z.infer<typeof kbMachineLimitsSchema>;

export const kbArchetypeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.enum(['signage', 'mural', 'frame', 'poster', 'led_frame']),
  description: z.string().min(1),
  defaultDimensionsMm: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    depth: z.number().positive(),
  }),
  recommendedMaterialIds: z.array(z.string()).min(1),
  recommendedFinishIds: z.array(z.string()).min(1),
  recommendedLedIds: z.array(z.string()),
  defaultProcesses: z.array(z.enum(SHOP_PROCESSES)).min(1),
  requiresLed: z.boolean(),
});
export type KbArchetype = z.infer<typeof kbArchetypeSchema>;

export const kbCatalogDataSchema = z.object({
  materials: z.array(kbMaterialSchema).min(1),
  finishes: z.array(kbFinishSchema).min(1),
  ledModules: z.array(kbLedModuleSchema).min(1),
  machines: kbMachineLimitsSchema,
  archetypes: z.array(kbArchetypeSchema).min(1),
});
export type KbCatalogData = z.infer<typeof kbCatalogDataSchema>;

export interface KbSnapshotDto {
  version: number;
  notes: string | null;
  updatedBy: string | null;
  updatedAt: string;
  catalog: KbCatalogData;
}

export const updateKbRequestSchema = z.object({
  notes: z.string().max(400).optional(),
  catalog: kbCatalogDataSchema,
});
export type UpdateKbRequest = z.infer<typeof updateKbRequestSchema>;

export const DEFAULT_KB_CATALOG: KbCatalogData = {
  materials: [
    {
      id: 'cast-acrylic-opal',
      name: 'Cast Acrylic (Frosted Opal)',
      category: 'acrylic',
      thicknessesMm: [3, 5, 8, 10, 12, 15, 20],
      maxSheetMm: { width: 1220, height: 2440 },
      outdoorRated: true,
      ipRating: 'IP65',
      allowedProcesses: ['cnc_router', 'laser_co2', 'general_fab'],
      forbiddenProcesses: [
        {
          process: 'laser_fiber',
          reason: '1064 nm fiber laser transmits through acrylic without clean cutting.',
        },
        {
          process: 'welding',
          reason: 'Thermoplastic cannot be TIG/MIG welded; use solvent bonding.',
        },
      ],
      shaderProfile: {
        baseColor: '#f2f4f8',
        roughness: 0.35,
        metalness: 0.0,
        transmission: 0.72,
        ior: 1.49,
        clearcoat: 0.25,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Standard 8x4 ft cast acrylic sheet.',
    },
    {
      id: 'aluminum-sheet',
      name: 'Aluminum Sheet (5052/3003)',
      category: 'metal',
      thicknessesMm: [1.0, 1.5, 2.0, 3.0, 4.0, 5.0],
      maxSheetMm: { width: 1220, height: 2440 },
      outdoorRated: true,
      ipRating: 'IP66',
      allowedProcesses: [
        'cnc_router',
        'laser_fiber',
        'channel_bender',
        'welding',
        'paint_shop',
        'general_fab',
      ],
      forbiddenProcesses: [
        {
          process: 'laser_co2',
          reason: 'CO2 laser lacks power/wavelength for reflective aluminum.',
        },
      ],
      shaderProfile: {
        baseColor: '#c8ced6',
        roughness: 0.28,
        metalness: 0.92,
        transmission: 0,
        ior: 1.5,
        clearcoat: 0.1,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] 5052/3003 grade aluminum sheet & coil.',
    },
    {
      id: 'ss-304',
      name: 'Stainless Steel 304',
      category: 'metal',
      thicknessesMm: [0.8, 1.0, 1.5, 2.0, 3.0, 5.0],
      maxSheetMm: { width: 1220, height: 2440 },
      outdoorRated: true,
      ipRating: 'IP67',
      allowedProcesses: ['laser_fiber', 'channel_bender', 'welding', 'paint_shop', 'general_fab'],
      forbiddenProcesses: [
        {
          process: 'cnc_router',
          reason: 'Wood/signage CNC spindle unsuitable for stainless steel.',
        },
        { process: 'laser_co2', reason: 'Use fiber laser for stainless steel cutting.' },
      ],
      shaderProfile: {
        baseColor: '#d7dce3',
        roughness: 0.22,
        metalness: 0.96,
        transmission: 0,
        ior: 1.5,
        clearcoat: 0,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] SS 304 architectural sheet.',
    },
    {
      id: 'mild-steel',
      name: 'Mild Steel (CRCA)',
      category: 'metal',
      thicknessesMm: [1.2, 1.6, 2.0, 3.0, 6.0, 8.0],
      maxSheetMm: { width: 1220, height: 2440 },
      outdoorRated: true,
      ipRating: 'IP65',
      allowedProcesses: ['laser_fiber', 'welding', 'paint_shop', 'general_fab'],
      forbiddenProcesses: [
        { process: 'cnc_router', reason: 'Signage CNC router cannot mill ferrous steel.' },
        { process: 'laser_co2', reason: 'Use fiber laser for mild steel.' },
      ],
      shaderProfile: {
        baseColor: '#484e58',
        roughness: 0.45,
        metalness: 0.85,
        transmission: 0,
        ior: 1.5,
        clearcoat: 0,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Must be primed/powder-coated for outdoor use.',
    },
    {
      id: 'acp-4mm',
      name: 'Aluminum Composite Panel (ACP)',
      category: 'composite',
      thicknessesMm: [3, 4, 6],
      maxSheetMm: { width: 1220, height: 2440 },
      outdoorRated: true,
      ipRating: 'IP65',
      allowedProcesses: ['cnc_router', 'paint_shop', 'general_fab'],
      forbiddenProcesses: [
        { process: 'laser_co2', reason: 'PE core fumes and poor edge quality on CO2 laser.' },
        {
          process: 'welding',
          reason: 'Composite core melts; use V-grooving or mechanical fasteners.',
        },
      ],
      shaderProfile: {
        baseColor: '#2d3340',
        roughness: 0.35,
        metalness: 0.55,
        transmission: 0,
        ior: 1.5,
        clearcoat: 0.3,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Standard 4 mm ACP sheet.',
    },
    {
      id: 'mdf-hdhmr',
      name: 'HDHMR / Moisture-Resistant MDF',
      category: 'wood',
      thicknessesMm: [6, 8, 12, 18, 25],
      maxSheetMm: { width: 1220, height: 2440 },
      outdoorRated: false,
      ipRating: 'IP20',
      allowedProcesses: ['cnc_router', 'laser_co2', 'paint_shop', 'general_fab'],
      forbiddenProcesses: [
        { process: 'welding', reason: 'Wood substrate is combustible.' },
        { process: 'laser_fiber', reason: 'Fiber laser is metal-only.' },
      ],
      shaderProfile: {
        baseColor: '#9c7e5e',
        roughness: 0.72,
        metalness: 0.0,
        transmission: 0,
        ior: 1.4,
        clearcoat: 0,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Indoor architectural signage & murals only.',
    },
    {
      id: 'polycarbonate',
      name: 'Polycarbonate Sheet',
      category: 'polymer',
      thicknessesMm: [3, 5, 6, 10],
      maxSheetMm: { width: 1220, height: 2440 },
      outdoorRated: true,
      ipRating: 'IP65',
      allowedProcesses: ['cnc_router', 'general_fab'],
      forbiddenProcesses: [
        {
          process: 'laser_co2',
          reason:
            'CO2 laser chars, yellows, and releases toxic fumes on polycarbonate; CNC route only.',
        },
      ],
      shaderProfile: {
        baseColor: '#eef3f7',
        roughness: 0.15,
        metalness: 0,
        transmission: 0.85,
        ior: 1.58,
        clearcoat: 0.4,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] CNC route only; never CO2 laser.',
    },
    {
      id: 'vinyl-pvc',
      name: 'Cast / Calendered PVC Vinyl',
      category: 'vinyl',
      thicknessesMm: [0.1, 0.2],
      maxSheetMm: { width: 1370, height: 50000 },
      outdoorRated: true,
      ipRating: 'IP65',
      allowedProcesses: ['general_fab'],
      forbiddenProcesses: [
        {
          process: 'laser_co2',
          reason:
            'HARD SAFETY BLOCK: Cutting PVC/vinyl on a CO2 laser releases corrosive hydrogen chloride gas.',
        },
        {
          process: 'laser_fiber',
          reason: 'HARD SAFETY BLOCK: Never laser-cut PVC/vinyl due to chlorine gas hazard.',
        },
      ],
      shaderProfile: {
        baseColor: '#2563eb',
        roughness: 0.3,
        metalness: 0.05,
        transmission: 0,
        ior: 1.48,
        clearcoat: 0.2,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Plotter-cut & hand-laminated only; NEVER laser.',
    },
    {
      id: 'seg-backlit-fabric',
      name: 'SEG Backlit Tension Fabric',
      category: 'textile',
      thicknessesMm: [0.5],
      maxSheetMm: { width: 3200, height: 50000 },
      outdoorRated: false,
      ipRating: 'IP20',
      allowedProcesses: ['general_fab'],
      forbiddenProcesses: [
        { process: 'cnc_router', reason: 'Textile is sewn with silicone keder, not CNC milled.' },
        { process: 'welding', reason: 'Textile cannot be welded.' },
      ],
      shaderProfile: {
        baseColor: '#f8fafc',
        roughness: 0.85,
        metalness: 0,
        transmission: 0.45,
        ior: 1.35,
        clearcoat: 0,
      },
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] UV-printed dye-sub fabric with silicone bead.',
    },
  ],
  finishes: [
    {
      id: 'pu-satin',
      name: 'Satin PU Spray Paint (RAL/Pantone)',
      requiresOvenCure: false,
      cureTempC: 60,
      compatibleCategories: ['metal', 'wood', 'composite', 'acrylic'],
      requiresEtchPrimerOnMetals: true,
      outdoorRated: true,
      promptCue: 'satin automotive polyurethane spray finish with uniform low-sheen luster',
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] 2K PU spray with etch primer on aluminum/SS.',
    },
    {
      id: 'pu-matte',
      name: 'Matte PU Spray Paint',
      requiresOvenCure: false,
      cureTempC: 60,
      compatibleCategories: ['metal', 'wood', 'composite', 'acrylic'],
      requiresEtchPrimerOnMetals: true,
      outdoorRated: true,
      promptCue: 'dead-matte polyurethane painted surface with crisp edge definition',
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Matte 2K PU finish.',
    },
    {
      id: 'auto-metallic',
      name: 'Automotive Metallic + Clearcoat',
      requiresOvenCure: false,
      cureTempC: 65,
      compatibleCategories: ['metal', 'composite'],
      requiresEtchPrimerOnMetals: true,
      outdoorRated: true,
      promptCue: 'deep automotive metallic flake paint under glossy UV clearcoat',
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Basecoat + 2K clearcoat.',
    },
    {
      id: 'powder-coat',
      name: 'Architectural Powder Coat (180C Oven Cure)',
      requiresOvenCure: true,
      cureTempC: 180,
      compatibleCategories: ['metal'],
      requiresEtchPrimerOnMetals: false,
      outdoorRated: true,
      promptCue: 'durable textured architectural powder-coated metal finish',
      placeholderSpec: true,
      specNote:
        '[PLACEHOLDER — confirm shop spec] Cures at 180C; MUST complete before acrylic, vinyl, or LED assembly.',
    },
    {
      id: 'brushed-metal',
      name: 'Directional Brushed Metal (Clear Sealed)',
      requiresOvenCure: false,
      cureTempC: null,
      compatibleCategories: ['metal'],
      requiresEtchPrimerOnMetals: false,
      outdoorRated: true,
      promptCue: 'fine directional brushed hairline metallic sheen',
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] #4 linear satin brush.',
    },
    {
      id: 'frosted-opal',
      name: 'Natural Frosted / Diffused Acrylic',
      requiresOvenCure: false,
      cureTempC: null,
      compatibleCategories: ['acrylic', 'polymer', 'textile'],
      requiresEtchPrimerOnMetals: false,
      outdoorRated: true,
      promptCue: 'even frosted opal light-diffusing acrylic face with crisp machined bevels',
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Raw optical diffuser finish.',
    },
  ],
  ledModules: [
    {
      id: 'led-3000k-ip65',
      name: '3000K Warm White LED Module (IP65)',
      kelvin: 3000,
      ipRating: 'IP65',
      minCavityDepthMm: 50,
      recommendedPitchMm: 75,
      wattsPerModule: 1.2,
      outdoorRated: true,
      emissiveHex: '#ffcf87',
      placeholderSpec: true,
      specNote:
        '[PLACEHOLDER — confirm shop spec] 12V/24V 160-deg lens module for warm halo/frontlit.',
    },
    {
      id: 'led-6500k-ip65',
      name: '6500K Daylight White LED Module (IP65)',
      kelvin: 6500,
      ipRating: 'IP65',
      minCavityDepthMm: 50,
      recommendedPitchMm: 75,
      wattsPerModule: 1.2,
      outdoorRated: true,
      emissiveHex: '#f5f9ff',
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Crisp daylight white for push-through & SEG.',
    },
    {
      id: 'led-indoor-strip',
      name: '4000K Neutral LED Strip (IP20 Indoor)',
      kelvin: 4000,
      ipRating: 'IP20',
      minCavityDepthMm: 45,
      recommendedPitchMm: 60,
      wattsPerModule: 1.0,
      outdoorRated: false,
      emissiveHex: '#fff1dc',
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Indoor-only neutral white strip.',
    },
  ],
  machines: {
    cncRouter: {
      bedWidthMm: 1300,
      bedLengthMm: 2500,
      minInternalCornerRadiusMm: 2.0,
      maxCutDepthMm: 50,
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] 1300x2500 mm 3-axis router; 4 mm min endmill.',
    },
    laserCo2: {
      bedWidthMm: 1300,
      bedLengthMm: 2500,
      kerfMm: 0.2,
      maxAcrylicThicknessMm: 20,
      maxWoodThicknessMm: 18,
      blockedCategories: ['vinyl', 'polymer'],
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] 1300x2500 mm CO2 laser; PVC/PC blocked.',
    },
    laserFiber: {
      bedWidthMm: 1300,
      bedLengthMm: 2500,
      kerfMm: 0.15,
      maxAluminumThicknessMm: 5,
      maxStainlessThicknessMm: 6,
      maxMildSteelThicknessMm: 10,
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] 1300x2500 mm fiber laser for metals.',
    },
    channelBender: {
      minReturnHeightMm: 30,
      maxReturnHeightMm: 130,
      minCoilGaugeMm: 0.6,
      maxCoilGaugeMm: 1.2,
      minBendRadiusMm: 7,
      minStrokeClearanceMm: 18,
      minAutomatedLetterHeightMm: 140,
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] Automated coil bender 30–130 mm return height.',
    },
    welding: {
      minAluminumThicknessMm: 1.5,
      minSteelThicknessMm: 1.0,
      minTorchClearanceMm: 25,
      weldSeamGrindAllowanceMm: 2.0,
      structuralSubframeSpanThresholdMm: 1800,
      placeholderSpec: true,
      specNote:
        '[PLACEHOLDER — confirm shop spec] TIG/MIG aluminum (>=1.5 mm) & SS/MS hand welding.',
    },
    paintShop: {
      boothWidthMm: 3000,
      boothHeightMm: 1800,
      boothDepthMm: 1500,
      maxOvenTempC: 180,
      enforceCureBeforeAcrylicAndLed: true,
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] 3000x1800x1500 mm spray booth & curing oven.',
    },
    generalFab: {
      minLedCavityDepthMm: 50,
      requireIp65OutdoorLed: true,
      seamSplitRequiredAboveSheet: true,
      placeholderSpec: true,
      specNote: '[PLACEHOLDER — confirm shop spec] General assembly, heat-bending & LED diffusion.',
    },
  },
  archetypes: [
    {
      id: 'halo_channel_letter',
      name: 'Halo-Lit Channel Letters',
      category: 'signage',
      description:
        'Welded or bent metal channel returns with rear frosted acrylic diffuser and LED wall wash.',
      defaultDimensionsMm: { width: 1600, height: 420, depth: 75 },
      recommendedMaterialIds: ['aluminum-sheet', 'ss-304'],
      recommendedFinishIds: ['pu-satin', 'powder-coat', 'brushed-metal', 'auto-metallic'],
      recommendedLedIds: ['led-3000k-ip65', 'led-6500k-ip65'],
      defaultProcesses: ['laser_fiber', 'channel_bender', 'welding', 'paint_shop', 'general_fab'],
      requiresLed: true,
    },
    {
      id: 'push_through_lightbox',
      name: 'Push-Through Acrylic Lightbox',
      category: 'signage',
      description:
        'CNC-routed aluminum/ACP fascia with 10–15 mm push-through frosted opal acrylic faces and internal LEDs.',
      defaultDimensionsMm: { width: 1800, height: 600, depth: 90 },
      recommendedMaterialIds: ['aluminum-sheet', 'acp-4mm', 'cast-acrylic-opal'],
      recommendedFinishIds: ['pu-matte', 'pu-satin', 'powder-coat'],
      recommendedLedIds: ['led-6500k-ip65', 'led-3000k-ip65'],
      defaultProcesses: ['cnc_router', 'laser_co2', 'welding', 'paint_shop', 'general_fab'],
      requiresLed: true,
    },
    {
      id: 'seg_led_frame',
      name: 'SEG Backlit LED Frame',
      category: 'led_frame',
      description:
        'Extruded aluminum perimeter frame with tensioned backlit SEG graphic and internal LED lattice.',
      defaultDimensionsMm: { width: 1500, height: 1000, depth: 80 },
      recommendedMaterialIds: ['seg-backlit-fabric', 'aluminum-sheet'],
      recommendedFinishIds: ['frosted-opal', 'pu-matte'],
      recommendedLedIds: ['led-6500k-ip65', 'led-indoor-strip'],
      defaultProcesses: ['general_fab'],
      requiresLed: true,
    },
    {
      id: 'dimensional_mural',
      name: 'Dimensional Architectural Mural',
      category: 'mural',
      description:
        'Layered CNC-routed HDHMR, ACP, or acrylic relief panels with painted or brushed accents.',
      defaultDimensionsMm: { width: 2200, height: 1100, depth: 25 },
      recommendedMaterialIds: ['mdf-hdhmr', 'acp-4mm', 'cast-acrylic-opal', 'aluminum-sheet'],
      recommendedFinishIds: ['pu-matte', 'pu-satin', 'brushed-metal'],
      recommendedLedIds: [],
      defaultProcesses: ['cnc_router', 'paint_shop', 'general_fab'],
      requiresLed: false,
    },
    {
      id: 'wayfinding_totem',
      name: 'Architectural Wayfinding Frame / Totem',
      category: 'frame',
      description:
        'Structural welded steel/aluminum pylon or wall frame with replaceable graphic panels.',
      defaultDimensionsMm: { width: 700, height: 2100, depth: 120 },
      recommendedMaterialIds: ['mild-steel', 'aluminum-sheet', 'ss-304'],
      recommendedFinishIds: ['powder-coat', 'pu-satin', 'auto-metallic'],
      recommendedLedIds: ['led-6500k-ip65'],
      defaultProcesses: ['laser_fiber', 'welding', 'paint_shop', 'general_fab'],
      requiresLed: false,
    },
  ],
};
