import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CadOp, CadSessionDto, MaterialProfileDto } from '@spc/shared';
import { MaterialsPanel } from './MaterialsPanel';
import { OpsPanel } from './OpsPanel';
import { PartSpecEditor, PartsSummary } from './PartSpecs';

const face = (index: number) => ({
  faceId: `plate_face_${index}`,
  partId: 'plate',
  origin: [300, 6, 110] as [number, number, number],
  uAxis: [1, 0, 0] as [number, number, number],
  vAxis: [0, 0, -1] as [number, number, number],
  normal: [0, 1, 0] as [number, number, number],
  bounds2d: { uMin: -300, uMax: 300, vMin: -110, vMax: 110 },
  areaMm2: 1000 + index,
});
const bbox = {
  min: [0, 0, 0] as [number, number, number],
  max: [600, 12, 220] as [number, number, number],
  size: [600, 12, 220] as [number, number, number],
};
const makeSession = (ops: CadOp[] = []): CadSessionDto => ({
  id: 'sess',
  revisionId: 'revision-a',
  projectId: 'project',
  name: 'Test panel',
  sourceFilename: 'panel.step',
  sourceSha256: 'hash',
  ops,
  metadata: {
    sourceUnits: 'mm',
    units: 'mm',
    solidCount: 1,
    planarFaceCount: 9,
    bbox,
    parts: [
      {
        partId: 'plate',
        name: 'Wall-mounted letter backplate',
        materialId: 'aluminium',
        volumeMm3: 600,
        surfaceAreaMm2: 1000,
        bbox,
        planarFaces: Array.from({ length: 9 }, (_, i) => face(i)),
      },
    ],
    faceMaterialOverrides: {},
    uvDecals: [],
    dfmIssues: [],
    appliedOpsCount: ops.length,
    warnings: [],
  },
  glbUrl: '/view.glb',
  stepUrl: '/modified.step',
  sourceStepUrl: '/source.step',
  createdBy: null,
  createdAt: '',
  updatedAt: '',
});
const material: MaterialProfileDto = {
  id: 'paint_pu_custom',
  name: 'Custom PU paint',
  category: 'paint',
  baseColor: '#3568d4',
  outdoorRated: false,
  thicknessOptionsMm: [],
  maxSheetMm: [0, 0],
  metallic: 0,
  roughness: 1,
  transmission: 0,
  ior: 1,
  subsurface: 0,
  clearcoat: 0,
  anisotropic: 0,
  emissiveStrength: 0,
  notes: '',
};
const common = {
  session: makeSession(),
  materials: [material],
  canWrite: true,
  busy: false,
  selectedPartId: 'plate',
  selectedFaceId: null,
};
const opsProps = {
  ...common,
  onSelectPartFace: vi.fn(),
  onDownloadBinary: vi.fn(),
};

async function enter(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  const field = screen.getByLabelText(label, { exact: true });
  await user.clear(field);
  if (value) await user.type(field, value);
  return field;
}

describe('CAD editor panels', () => {
  it('distinguishes unfinished, screw-free and specified hardware without changing the finish', async () => {
    const user = userEvent.setup();
    const apply = vi.fn().mockResolvedValue(false);
    const props = {
      ...common,
      part: common.session.metadata.parts[0]!,
      onChoose: vi.fn(),
      onApplyOps: apply,
      onDirty: vi.fn(),
    };
    render(<PartSpecEditor {...props} />);
    const save = screen.getByRole('button', { name: 'Save part specs' });
    expect(save).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Not specified' })).toBeChecked();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Stock material' }), 'ss-304');
    expect(save).toBeDisabled();
    await enter(user, 'Stock thickness (mm)', '1.75');
    await user.click(screen.getByRole('radio', { name: 'Specify' }));
    await enter(user, 'Size / type', 'M4 pan head');
    await enter(user, 'Length (mm)', '16');
    await enter(user, 'Count', '1.5');
    expect(save).toBeDisabled();
    await enter(user, 'Count', '4');
    await user.click(save);
    expect(apply).toHaveBeenCalledWith([
      {
        type: 'part_spec',
        partId: 'plate',
        spec: {
          stock: 'Stainless Steel 304',
          thicknessMm: 1.75,
          screws: { mode: 'specified', size: 'M4 pan head', count: 4, lengthMm: 16 },
        },
      },
    ]);
    expect(screen.getByRole('alert')).toHaveTextContent('Not saved');
    expect(screen.getByRole('combobox', { name: 'Part' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'No screws' }));
    await user.click(save);
    expect(apply.mock.lastCall?.[0][0].spec.screws).toEqual({ mode: 'none' });
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('radio', { name: 'Not specified' })).toBeChecked();
    expect(props.onDirty).toHaveBeenLastCalledWith(false);
  });

  it('reopens the latest per-part spec and exposes a read-only saved schedule', () => {
    const session = makeSession([
      {
        type: 'part_spec',
        partId: 'plate',
        spec: { stock: 'Brass', thicknessMm: 3, screws: { mode: 'none' } },
      },
      {
        type: 'part_spec',
        partId: 'plate',
        spec: {
          stock: 'Brass C260',
          thicknessMm: 1.25,
          screws: { mode: 'specified', size: 'M5', lengthMm: 16, count: 6 },
        },
      },
    ]);
    render(<PartsSummary session={session} />);
    const row = screen.getByRole('row', { name: /Wall-mounted/ });
    expect(row).toHaveTextContent('Brass C260 · 1.25 mm');
    expect(row).toHaveTextContent('6 × M5 · 16 mm long');
    expect(row).toHaveTextContent('aluminium');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('exposes every planar face in a labeled native selector', async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    render(<OpsPanel {...opsProps} onSelectPartFace={select} onApplyOps={vi.fn()} />);
    const faces = screen.getByRole('combobox', { name: 'Planar face' });
    expect(within(faces).getAllByRole('option')).toHaveLength(10);
    await user.selectOptions(faces, 'plate_face_8');
    expect(select).toHaveBeenLastCalledWith('plate', 'plate_face_8');
  });

  it('shows and submits exact signed offsets and blind depth on the explicitly selected face', async () => {
    const user = userEvent.setup();
    const apply = vi.fn().mockResolvedValue(undefined);
    render(
      <OpsPanel
        {...opsProps}
        selectedFaceId="plate_face_8"
        verifiedGeometryEdits
        onApplyOps={apply}
      />,
    );
    await user.selectOptions(screen.getByLabelText('Depth mode'), 'blind');
    await enter(user, 'Offset U (mm)', '100.5');
    await enter(user, 'Offset V (mm)', '-4.25');
    await enter(user, 'Blind depth (mm)', '2');
    const pending = screen.getByRole('region', { name: 'Pending cutout' });
    expect(pending).toHaveTextContent('100.5 mm');
    expect(pending).toHaveTextContent('−4.25 mm');
    expect(pending).toHaveTextContent('2 mm inward');
    await user.click(screen.getByRole('button', { name: 'Apply cutout' }));
    expect(apply).toHaveBeenCalledWith([
      {
        type: 'cutout',
        partId: 'plate',
        faceId: 'plate_face_8',
        shape: 'circle',
        xMm: 100.5,
        yMm: -4.25,
        diameterMm: 12,
        throughAll: false,
        depthMm: 2,
      },
    ]);
  });

  it('focuses an invalid field and keeps a valid draft on rebuild failure', async () => {
    const user = userEvent.setup();
    const apply = vi.fn().mockRejectedValueOnce(new Error('worker stderr'));
    render(<OpsPanel {...opsProps} onApplyOps={apply} />);
    const factor = await enter(user, 'Scale factor', '');
    await user.click(screen.getByRole('button', { name: 'Add Scale' }));
    expect(factor).toHaveFocus();
    expect(factor).toHaveAttribute('aria-invalid', 'true');
    expect(apply).not.toHaveBeenCalled();
    await enter(user, 'Scale factor', '1.125');
    await user.click(screen.getByRole('button', { name: 'Add Scale' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not rebuild');
    expect(screen.queryByText('worker stderr')).not.toBeInTheDocument();
    expect(factor).toHaveValue(1.125);
    await user.click(screen.getByRole('button', { name: 'Add Scale' }));
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('previews dimension changes and submits independent axes without rounding', async () => {
    const user = userEvent.setup();
    const apply = vi.fn();
    render(<OpsPanel {...opsProps} verifiedGeometryEdits onApplyOps={apply} />);
    await user.selectOptions(screen.getByLabelText('Scale mode'), 'target_dims');
    await enter(user, 'Target X (mm)', '900.125');
    await enter(user, 'Target Y (mm)', '18');
    await enter(user, 'Target Z (mm)', '330');
    const pending = screen.getByRole('region', { name: 'Pending scale' });
    expect(pending).toHaveTextContent('Requested envelope: 900.125 × 18 × 330 mm');
    expect(pending).toHaveTextContent('Change: +300.125 × +6 × +110 mm');
    await user.click(screen.getByRole('button', { name: 'Add Scale' }));
    expect(apply).toHaveBeenCalledWith([
      { type: 'scale', mode: 'target_dims', targetX: 900.125, targetY: 18, targetZ: 330 },
    ]);
  });

  it('never sends a second operation while a rebuild is in flight', async () => {
    const user = userEvent.setup();
    let finish: (value: boolean) => void = () => {};
    const apply = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    render(<OpsPanel {...opsProps} onApplyOps={apply} />);
    await user.dblClick(screen.getByRole('button', { name: 'Add Scale' }));
    expect(screen.getByText('Rebuilding model…')).toBeInTheDocument();
    expect(apply).toHaveBeenCalledTimes(1);
    finish(false);
    expect(await screen.findByRole('alert')).toHaveTextContent(/try again\./i);
  });

  it('gates unverified operations and only offers undo of the last edit', async () => {
    const user = userEvent.setup();
    const first = { type: 'scale', mode: 'uniform', factor: 1.15 } as const;
    const session = makeSession([first, { ...first, factor: 2 }]);
    const apply = vi.fn();
    render(<OpsPanel {...opsProps} session={session} onApplyOps={apply} />);
    expect(screen.getByRole('option', { name: 'Target dimensions' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Apply cutout' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove|reset|artwork/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo last edit' }));
    expect(apply).toHaveBeenCalledWith([first]);
  });

  it('does not silently apply a face material to a part when the selected face disappears', async () => {
    const user = userEvent.setup();
    const apply = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <MaterialsPanel {...common} selectedFaceId="plate_face_8" onApplyOps={apply} />,
    );
    await user.selectOptions(screen.getByLabelText('Material profile'), 'paint_pu_custom');
    rerender(<MaterialsPanel {...common} selectedFaceId={null} onApplyOps={apply} />);
    expect(screen.getByRole('button', { name: 'Apply material' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Apply material' }));
    expect(apply).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText('Apply to'), 'part');
    await user.click(screen.getByRole('button', { name: 'Apply material' }));
    expect(apply).toHaveBeenCalledWith([
      {
        type: 'material_swap',
        partId: 'plate',
        materialId: 'paint_pu_custom',
        customHex: '#3568d4',
      },
    ]);
  });

  it('labels placeholder DFM findings separately from unchecked production inputs', () => {
    render(<OpsPanel {...opsProps} onApplyOps={vi.fn()} />);
    const review = screen.getByRole('region', { name: 'DFM review' });
    expect(review).toHaveTextContent(/built-in.*placeholder/i);
    expect(review).toHaveTextContent(/CNC\/laser bed envelope.*passed/i);
    expect(review).toHaveTextContent(/paint booth envelope.*passed/i);
    expect(review).toHaveTextContent(/not checked.*actual LED cavity depth/i);
    expect(review).not.toHaveTextContent(/all.*passed/i);
  });

  it('shows a DFM envelope warning without marking that check passed', () => {
    const session = makeSession();
    session.metadata.dfmIssues.push({
      code: 'cnc_bed_envelope',
      severity: 'warning',
      message: 'Footprint exceeds the placeholder limit.',
    });
    render(<OpsPanel {...opsProps} session={session} onApplyOps={vi.fn()} />);
    const review = screen.getByRole('region', { name: 'DFM review' });
    expect(within(review).getByText(/CNC\/laser bed envelope/)).toHaveTextContent(
      'See finding below',
    );
    expect(within(review).getByText(/paint booth envelope/i)).toHaveTextContent('Passed');
    expect(
      within(review).getByText('Footprint exceeds the placeholder limit.'),
    ).toBeInTheDocument();
  });

  it('uses the worker-reported rules version and unchecked inputs when available', () => {
    const base = makeSession();
    const session = {
      ...base,
      metadata: {
        ...base.metadata,
        dfmCoverage: {
          rulesVersion: 'cad-placeholder-v1',
          notChecked: ['channel_bender_geometry', 'actual_cutout_edge_clearance'],
        },
      },
    };
    render(<OpsPanel {...opsProps} session={session} onApplyOps={vi.fn()} />);
    const review = screen.getByRole('region', { name: 'DFM review' });
    expect(review).toHaveTextContent('cad-placeholder-v1');
    expect(review).toHaveTextContent('channel bender geometry');
    expect(review).toHaveTextContent('actual cutout edge clearance');
  });
});
