import { partSpecsFor, type CadMetadata, type CadOp } from '@spc/shared';

// Worker rules see appearance tags, not stock, and cannot infer a sheet gauge
// from the bounding box. Never present those guesses as manufacturing checks.
const finishBasedRules = new Set([
  'tig_weld_min_thickness',
  'paint_before_acrylic_order',
  'led_cavity_depth',
]);

export function fabricationReview(metadata: CadMetadata, ops: CadOp[]): CadMetadata {
  const specs = partSpecsFor(ops);
  const dfmIssues = metadata.dfmIssues.filter((issue) => !finishBasedRules.has(issue.code));
  const unchecked = new Set(
    metadata.dfmCoverage?.notChecked ?? [
      'channel_bender_geometry',
      'weld_clearance',
      'paint_assembly_order',
      'actual_led_cavity_depth',
      'actual_cutout_edge_clearance',
    ],
  );
  unchecked.add('stock_weldability');
  unchecked.add('stock_thickness_vs_actual_geometry');
  unchecked.add('screw_fit_clearance_and_thread_engagement');
  unchecked.add('hardware_placement_and_load_capacity');
  dfmIssues.push({
    severity: 'info',
    code: 'fabrication_not_checked',
    message:
      'Stock and screws are schedule notes only. Actual wall thickness, screw fit, hole placement, thread engagement and load capacity were not checked.',
  });
  for (const part of metadata.parts) {
    const spec = specs.get(part.partId);
    if (!spec) {
      dfmIssues.push({
        severity: 'info',
        code: 'incomplete_part_spec',
        partId: part.partId,
        message: 'Stock and thickness not specified. Screws not specified.',
      });
      continue;
    }
    const { stock, thicknessMm, screws } = spec;
    if (stock === null || screws.mode === 'unspecified') {
      dfmIssues.push({
        severity: 'info',
        code: 'incomplete_part_spec',
        partId: part.partId,
        message: [
          stock === null ? 'Stock and thickness not specified.' : '',
          screws.mode === 'unspecified' ? 'Screws not specified.' : '',
        ]
          .join(' ')
          .trim(),
      });
    }
    if (screws.mode === 'specified' && thicknessMm !== null && screws.lengthMm <= thicknessMm) {
      dfmIssues.push({
        severity: 'warning',
        code: 'screw_length_vs_stock',
        partId: part.partId,
        message: `Screw length (${screws.lengthMm} mm) does not exceed scheduled stock thickness (${thicknessMm} mm). If fastening through this stock, review the joint and required engagement.`,
      });
    }
  }
  return {
    ...metadata,
    dfmIssues,
    dfmCoverage: {
      rulesVersion: `${metadata.dfmCoverage?.rulesVersion ?? 'unknown'} + schedule-v1`,
      notChecked: [...unchecked],
    },
  };
}
