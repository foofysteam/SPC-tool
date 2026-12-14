import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CadOp, CadSessionDto, MaterialProfileDto, PlanarFaceMetadata } from '@spc/shared';
import { formatScrews } from '@spc/shared';
import './cad-panels.css';

export type ApplyCadOps = (nextOps: CadOp[]) => Promise<void | boolean>;

interface OpsPanelProps {
  session: CadSessionDto;
  materials: MaterialProfileDto[];
  selectedPartId: string | null;
  selectedFaceId: string | null;
  canWrite: boolean;
  busy: boolean;
  /** Enable only with the verified desktop → API → worker geometry contract. */
  verifiedGeometryEdits?: boolean;
  onSelectPartFace: (partId: string, faceId: string | null) => void;
  /** Resolve after the edit is saved; reject or return false when it wasn't saved. */
  onApplyOps: ApplyCadOps;
  /** Compatibility with the CAD-only screen; omit when outputs are in their own view. */
  onDownloadBinary?: (path: string, filename: string) => Promise<void>;
}

export function getCadSelection(
  session: CadSessionDto,
  selectedPartId: string | null,
  selectedFaceId: string | null,
) {
  const part = session.metadata.parts.find((candidate) => candidate.partId === selectedPartId);
  const face = part?.planarFaces.find(
    (candidate) => candidate.faceId === selectedFaceId && candidate.partId === part.partId,
  );
  return { part, face };
}

export function useCadOpSubmission(onApplyOps: ApplyCadOps, busy: boolean) {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);

  function clearError() {
    setError(false);
  }

  async function submit(ops: CadOp[]) {
    if (busy || lock.current) return false;
    lock.current = true;
    setPending(true);
    clearError();
    try {
      if ((await onApplyOps(ops)) !== false) return true;
      setError(true);
    } catch {
      setError(true);
    } finally {
      lock.current = false;
      setPending(false);
    }
    return false;
  }

  return { disabled: busy || pending, pending, error, clearError, submit };
}

export function CadOpFeedback({
  pending,
  failed,
  message,
}: {
  pending: boolean;
  failed: boolean;
  message: string;
}) {
  return (
    <>
      <div className="cad-panel-status" role="status">
        {pending && 'Rebuilding model…'}
      </div>
      {failed && (
        <p className="cad-panel-error" role="alert">
          Could not rebuild the model. {message}
        </p>
      )}
    </>
  );
}

const formatNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const formatDelta = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 3,
  signDisplay: 'exceptZero',
});
const displayDimensions = (size: number[]) =>
  `${size.map((n) => formatNumber.format(n)).join(' × ')} mm`;
const displayVector = (values: number[]) => `[${values.join(', ')}]`;
const exactNumber = (value: number) => String(value).replace(/^-/, '−');

function PendingEdit({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="cad-panel-pending" aria-labelledby={id}>
      <h4 id={id}>{title}</h4>
      {children}
    </section>
  );
}

type NumberField<K extends string> = {
  name: K;
  label: string;
  initial: string;
  min: number;
  max: number;
};

function useNumberDraft<K extends string>(fields: NumberField<K>[]) {
  const prefix = useId();
  const [values, setValues] = useState<Partial<Record<K, string>>>({});
  const [attempted, setAttempted] = useState(false);
  const entries = fields.map((field) => {
    const raw = values[field.name] ?? field.initial;
    const value = raw.trim() ? Number(raw) : NaN;
    const error = !Number.isFinite(value)
      ? 'Enter a number.'
      : value < field.min || value > field.max || (field.min === 0 && value === 0)
        ? field.min === 0
          ? `Use a value greater than 0 and no more than ${field.max}.`
          : `Use a value from ${exactNumber(field.min)} to ${exactNumber(field.max)}.`
        : '';
    return { ...field, raw, value, error };
  });
  const firstError = entries.find((entry) => entry.error);

  return {
    valid: !firstError,
    number: (name: K) => entries.find((entry) => entry.name === name)?.value ?? NaN,
    validate(form: HTMLFormElement) {
      setAttempted(true);
      if (!firstError) return true;
      const field = form.elements.namedItem(firstError.name);
      if (field instanceof HTMLElement) field.focus();
      return false;
    },
    reset() {
      setValues({});
      setAttempted(false);
    },
    inputs: entries.map(({ name, label, min, max, raw, error }) => {
      const id = `${prefix}-${name}`;
      const visibleError = attempted && error;
      return (
        <div className="cad-panel-field" key={name}>
          <label htmlFor={id}>{label}</label>
          <input
            id={id}
            name={name}
            type="number"
            step="any"
            min={min}
            max={max}
            required
            value={raw}
            aria-invalid={visibleError ? true : undefined}
            aria-describedby={visibleError ? `${id}-error` : undefined}
            onChange={(event) => {
              const next = event.target.value;
              setValues((prev) => ({ ...prev, [name]: next }));
            }}
          />
          {visibleError && (
            <span
              className="cad-panel-error"
              id={`${id}-error`}
              role={name === firstError?.name ? 'alert' : undefined}
            >
              {error}
            </span>
          )}
        </div>
      );
    }),
  };
}

type EditControls<K extends string> = {
  disabled: boolean;
  feedback: ReactNode;
  onApply: (op: Extract<CadOp, { type: K }>) => Promise<boolean>;
};

function ScaleEditor({
  size,
  verified,
  disabled,
  feedback,
  onApply,
}: EditControls<'scale'> & { size: [number, number, number]; verified: boolean }) {
  const [preferTargets, setPreferTargets] = useState(false);
  const useTargets = preferTargets && verified;
  const axes = [
    ['x', size[0]],
    ['y', size[1]],
    ['z', size[2]],
  ] as const;
  const draft = useNumberDraft<'factor' | 'x' | 'y' | 'z'>(
    useTargets
      ? axes.map(([axis, sizeMm]) => ({
          name: axis,
          label: `Target ${axis.toUpperCase()} (mm)`,
          initial: String(sizeMm),
          min: 0,
          max: 25000,
        }))
      : [
          // Legacy worker clamps uniform scaling to 0.01×.
          {
            name: 'factor',
            label: 'Scale factor',
            initial: '1.15',
            min: verified ? 0 : 0.01,
            max: 100,
          },
        ],
  );
  const targetX = draft.number('x');
  const targetY = draft.number('y');
  const targetZ = draft.number('z');
  const nextSize = useTargets
    ? [targetX, targetY, targetZ]
    : size.map((dim) => dim * draft.number('factor'));
  const delta = axes.map(([, dim], index) => formatDelta.format((nextSize[index] ?? dim) - dim));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !draft.validate(event.currentTarget)) return;
    const op: Extract<CadOp, { type: 'scale' }> = useTargets
      ? { type: 'scale', mode: 'target_dims', targetX, targetY, targetZ }
      : { type: 'scale', mode: 'uniform', factor: draft.number('factor') };
    if (await onApply(op)) draft.reset();
  }

  return (
    <form className="cad-panel-card" noValidate onSubmit={(event) => void submit(event)}>
      <h3>Scale model</h3>
      <fieldset disabled={disabled}>
        <label>
          Scale mode
          <select
            value={useTargets ? 'target_dims' : 'uniform'}
            onChange={(event) => setPreferTargets(event.target.value === 'target_dims')}
          >
            <option value="uniform">Uniform factor</option>
            <option value="target_dims" disabled={!verified}>
              Target dimensions
            </option>
          </select>
        </label>
        <div className="cad-panel-fields">{draft.inputs}</div>
      </fieldset>
      <p className="cad-panel-muted">
        {useTargets
          ? 'Set X, Y and Z independently. This can change hole shapes and material thickness.'
          : 'Scale the entire model around its bounding-box center. A factor of 1 keeps the current size.'}
        {!verified && ' Target dimensions are unavailable on this build.'}
      </p>
      <PendingEdit title="Pending scale">
        {draft.valid ? (
          <>
            <p>
              {useTargets ? 'Requested envelope' : 'Estimated envelope'}:{' '}
              {useTargets
                ? `${nextSize.map(exactNumber).join(' × ')} mm`
                : displayDimensions(nextSize)}
            </p>
            <p>Change: {delta.join(' × ')} mm (X × Y × Z)</p>
            <p className="cad-panel-muted">Current: {displayDimensions(size)}</p>
          </>
        ) : (
          <p>Enter valid values to preview the size.</p>
        )}
      </PendingEdit>
      <button type="submit" className="cad-panel-action" aria-disabled={disabled}>
        Add Scale
      </button>
      {feedback}
    </form>
  );
}

function CutoutEditor({
  partName,
  face,
  disabled,
  feedback,
  onApply,
}: EditControls<'cutout'> & { partName: string; face: PlanarFaceMetadata }) {
  const [shape, setShape] = useState<'circle' | 'rect'>('circle');
  const [blind, setBlind] = useState(false);
  const draft = useNumberDraft<'diameter' | 'width' | 'height' | 'u' | 'v' | 'depth'>([
    ...(shape === 'circle'
      ? [{ name: 'diameter', label: 'Diameter (mm)', initial: '12', min: 0, max: 10000 } as const]
      : [
          { name: 'width', label: 'Width (mm)', initial: '40', min: 0, max: 10000 } as const,
          { name: 'height', label: 'Height (mm)', initial: '20', min: 0, max: 10000 } as const,
        ]),
    { name: 'u', label: 'Offset U (mm)', initial: '0', min: -25000, max: 25000 },
    { name: 'v', label: 'Offset V (mm)', initial: '0', min: -25000, max: 25000 },
    ...(blind
      ? [{ name: 'depth', label: 'Blind depth (mm)', initial: '5', min: 0, max: 5000 } as const]
      : []),
  ]);
  const u = draft.number('u');
  const v = draft.number('v');
  const depth = draft.number('depth');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !draft.validate(event.currentTarget)) return;
    await onApply({
      type: 'cutout',
      partId: face.partId,
      faceId: face.faceId,
      shape,
      xMm: u,
      yMm: v,
      ...(shape === 'circle'
        ? { diameterMm: draft.number('diameter') }
        : { widthMm: draft.number('width'), heightMm: draft.number('height') }),
      throughAll: !blind,
      ...(blind ? { depthMm: depth } : {}),
    });
  }

  return (
    <form className="cad-panel-card" noValidate onSubmit={(event) => void submit(event)}>
      <h3>Planar cutout</h3>
      <p className="cad-panel-muted">
        U and V are signed offsets from the face origin. The cut starts at that face and travels
        inward, opposite its normal. A blind cut can still break through thin geometry.
      </p>
      <p className="cad-panel-reference">
        Origin {displayVector(face.origin)} mm · +U {displayVector(face.uAxis)} · +V{' '}
        {displayVector(face.vAxis)}
      </p>
      <fieldset disabled={disabled}>
        <div className="cad-panel-fields">
          <label>
            Shape
            <select
              value={shape}
              onChange={(event) => setShape(event.target.value === 'rect' ? 'rect' : 'circle')}
            >
              <option value="circle">Circle</option>
              <option value="rect">Rectangle</option>
            </select>
          </label>
          <label>
            Depth mode
            <select
              value={blind ? 'blind' : 'through'}
              onChange={(event) => setBlind(event.target.value === 'blind')}
            >
              <option value="through">Through part</option>
              <option value="blind">Blind (set depth)</option>
            </select>
          </label>
          {draft.inputs}
        </div>
      </fieldset>
      <PendingEdit title="Pending cutout">
        <p>
          {partName} · {face.faceId}
        </p>
        {draft.valid ? (
          <>
            <p>
              {shape === 'circle'
                ? `Circle · Ø${exactNumber(draft.number('diameter'))} mm`
                : `Rectangle · ${exactNumber(draft.number('width'))} × ${exactNumber(draft.number('height'))} mm`}
              {' · '}
              {blind ? `${exactNumber(depth)} mm inward` : 'Through part'}
            </p>
            <p>
              Center: U {exactNumber(u)} mm · V {exactNumber(v)} mm
            </p>
            <p className="cad-panel-muted">
              Input preview only. Inspect the resulting geometry after rebuild.
            </p>
          </>
        ) : (
          <p>Enter valid dimensions and offsets to review the request.</p>
        )}
      </PendingEdit>
      <button type="submit" className="cad-panel-action" aria-disabled={disabled}>
        Apply cutout
      </button>
      {feedback}
    </form>
  );
}

function PartFacePicker({
  session,
  selectedPartId,
  selectedFaceId,
  onSelectPartFace,
}: Pick<OpsPanelProps, 'session' | 'selectedPartId' | 'selectedFaceId' | 'onSelectPartFace'>) {
  const [partSearch, setPartSearch] = useState('');
  const [faceSearch, setFaceSearch] = useState('');
  const { part, face } = getCadSelection(session, selectedPartId, selectedFaceId);
  const parts = session.metadata.parts;
  const faces = part?.planarFaces ?? [];
  const matches = (label: string, search: string) =>
    label.toLowerCase().includes(search.trim().toLowerCase());
  const filteredParts = parts.filter((p) => matches(`${p.name} ${p.partId}`, partSearch));
  const filteredFaces = faces
    .map((f, index) => ({
      id: f.faceId,
      label: `Face ${index + 1} · ${formatNumber.format(f.areaMm2)} mm² · normal ${displayVector(f.normal)}`,
    }))
    .filter((f) => matches(`${f.label} ${f.id}`, faceSearch));

  return (
    <section className="cad-panel-card">
      <h3>Parts &amp; planar faces</h3>
      <p className="cad-panel-muted">
        {parts.length} {parts.length === 1 ? 'part' : 'parts'} ·{' '}
        {displayDimensions(session.metadata.bbox.size)} (X × Y × Z)
      </p>
      <p className="cad-panel-muted">
        Source STEP units: {session.metadata.sourceUnits || 'Not reported'}.
      </p>
      <label>
        Part
        <select
          value={part?.partId ?? ''}
          disabled={!parts.length}
          onChange={(event) => {
            if (!event.target.value) return;
            setFaceSearch('');
            onSelectPartFace(event.target.value, null);
          }}
        >
          <option value="" disabled>
            {parts.length ? 'Select a part' : 'No parts in this model'}
          </option>
          {part && !filteredParts.includes(part) && (
            <option value={part.partId}>{part.name}</option>
          )}
          {filteredParts.map((p) => (
            <option value={p.partId} key={p.partId}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Planar face
        <select
          value={face?.faceId ?? ''}
          disabled={!faces.length}
          onChange={(event) => part && onSelectPartFace(part.partId, event.target.value || null)}
        >
          <option value="">
            {faces.length
              ? `Whole part · ${faces.length} planar faces`
              : part
                ? 'No planar faces'
                : 'Select a part first'}
          </option>
          {face && !filteredFaces.some(({ id }) => id === face.faceId) && (
            <option value={face.faceId}>Selected face · {face.faceId}</option>
          )}
          {filteredFaces.map(({ id, label }) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {parts.length > 0 && (
        <details>
          <summary>Filter parts and faces</summary>
          <div className="cad-panel-fields">
            <label>
              Find a part
              <input
                type="search"
                value={partSearch}
                onChange={(event) => setPartSearch(event.target.value)}
              />
            </label>
            <label>
              Find a face
              <input
                type="search"
                value={faceSearch}
                disabled={!faces.length}
                onChange={(event) => setFaceSearch(event.target.value)}
              />
            </label>
          </div>
          <p className="cad-panel-muted" role="status">
            {filteredParts.length} of {parts.length} parts and {filteredFaces.length} of{' '}
            {faces.length} faces match.
          </p>
        </details>
      )}
    </section>
  );
}

// Optional during rollout: older saved CAD metadata has issue records but no coverage fields.
type ReviewMetadata = CadSessionDto['metadata'] & {
  dfmCoverage?: { rulesVersion: string; notChecked: string[] };
};

function DfmReview({ metadata }: { metadata: ReviewMetadata }) {
  const id = useId();
  const issues = Array.isArray(metadata.dfmIssues) ? metadata.dfmIssues : undefined;
  const findings = issues?.filter(
    (issue) => issue.code !== 'dfm_not_checked' || !metadata.dfmCoverage,
  );
  const envelopeAvailable =
    issues &&
    metadata.parts.length > 0 &&
    metadata.bbox.size.every((dim) => Number.isFinite(dim) && dim > 0);
  const envelopes = [
    { code: 'cnc_bed_envelope', label: 'CNC/laser bed envelope' },
    { code: 'paint_booth_envelope', label: 'Paint booth envelope' },
  ];
  const unchecked = new Set([
    ...(metadata.dfmCoverage?.notChecked.map((input) =>
      input.replaceAll('_', ' ').replace(/\bled\b/i, 'LED'),
    ) ?? [
      'channel bender geometry',
      'weld clearance',
      'paint assembly order',
      'actual LED cavity depth',
      'actual cutout edge clearance',
    ]),
    'actual shop capacity',
    'toolpaths',
    'wall thickness',
    'installation and structural safety',
  ]);

  return (
    <section className="cad-panel-card" aria-labelledby={id}>
      <h3 id={id}>DFM review</h3>
      <p className="cad-panel-muted">
        Source: CAD worker’s built-in shop rules. Version:{' '}
        {metadata.dfmCoverage?.rulesVersion ?? 'not reported'}. Limits are placeholders. These
        results are advisory, not fabrication approval.
      </p>
      {envelopeAvailable ? (
        <ul className="cad-panel-list">
          {envelopes.map(({ code, label }) => (
            <li key={code}>
              {label}:{' '}
              {issues.some((issue) => issue.code === code)
                ? 'See finding below'
                : 'Passed against placeholder limit'}
            </li>
          ))}
        </ul>
      ) : (
        <p>Envelope results unavailable for this model.</p>
      )}
      {findings && findings.length > 0 && (
        <ul className="cad-panel-list" aria-label="DFM findings">
          {findings.map((issue, index) => {
            const affected = metadata.parts.find((part) => part.partId === issue.partId);
            return (
              <li key={`${issue.code}-${index}`} className={`cad-panel-finding ${issue.severity}`}>
                <strong>
                  {issue.severity}
                  {affected ? ` · ${affected.name}` : issue.partId ? ` · ${issue.partId}` : ''}
                </strong>
                <p>{issue.message}</p>
              </li>
            );
          })}
        </ul>
      )}
      <p>
        <strong>Not checked:</strong> {Array.from(unchecked).join(', ')}. Heuristics based on
        bounding boxes or material tags do not verify these inputs.
      </p>
    </section>
  );
}

function describeOp(op: CadOp, materials: MaterialProfileDto[]) {
  switch (op.type) {
    case 'scale':
      if (op.mode === 'uniform') return `Uniform ×${op.factor ?? '—'}`;
      if (op.mode === 'axis')
        return `Axis factors ${op.fx ?? '—'} × ${op.fy ?? '—'} × ${op.fz ?? '—'}`;
      return `Target envelope ${op.targetX ?? '—'} × ${op.targetY ?? '—'} × ${op.targetZ ?? '—'} mm`;
    case 'material_swap':
      return `${op.faceId ?? op.partId ?? 'Unknown target'} → ${materials.find((m) => m.id === op.materialId)?.name ?? op.materialId}${op.customHex ? ` · ${op.customHex}` : ''}`;
    case 'part_spec':
      return `${op.partId} · ${op.spec.stock ? `${op.spec.stock} · ${op.spec.thicknessMm} mm` : 'Stock not specified'} · ${formatScrews(op.spec.screws)}`;
    case 'cutout':
      return `Recorded: ${op.shape} · ${op.faceId} · U ${exactNumber(op.xMm)} mm · V ${exactNumber(op.yMm)} mm · ${op.throughAll ? 'Through part' : `${op.depthMm ?? 'Unknown'} mm blind depth`}`;
    case 'artwork':
      return `Recorded: ${op.mode} · ${op.text ?? op.source} · ${op.faceId}${op.mode === 'uv_decal' ? ' · Visual only' : ''}`;
  }
}

export function OpsPanel(props: OpsPanelProps) {
  return <SessionOpsPanel key={`${props.session.projectId}:${props.session.id}`} {...props} />;
}

function SessionOpsPanel({
  session,
  materials,
  selectedPartId,
  selectedFaceId,
  canWrite,
  busy,
  verifiedGeometryEdits = false,
  onSelectPartFace,
  onApplyOps,
  onDownloadBinary,
}: OpsPanelProps) {
  const [action, setAction] = useState<'scale' | 'cutout' | 'undo'>('scale');
  const submission = useCadOpSubmission(onApplyOps, busy);
  const { part, face } = getCadSelection(session, selectedPartId, selectedFaceId);
  const atLimit = session.ops.length >= 200;
  const apply = (op: Extract<CadOp, { type: 'scale' | 'cutout' }>) => {
    if (!canWrite || submission.disabled || atLimit) return Promise.resolve(false);
    setAction(op.type);
    return submission.submit([...session.ops, op]);
  };
  const feedback = (kind: typeof action) => (
    <CadOpFeedback
      pending={submission.pending && action === kind}
      failed={submission.error && action === kind}
      message={
        kind === 'undo'
          ? 'The last edit is still in the history. Try again.'
          : 'Review your pending edit and try again.'
      }
    />
  );

  return (
    <div className="cad-editor-panel">
      <PartFacePicker
        session={session}
        selectedPartId={selectedPartId}
        selectedFaceId={selectedFaceId}
        onSelectPartFace={(id, nextFace) => {
          if (action === 'cutout' && !submission.pending) submission.clearError();
          onSelectPartFace(id, nextFace);
        }}
      />
      {canWrite && (
        <>
          {atLimit && (
            <p className="cad-panel-note">
              This model has 200 edits. Undo the last edit to add another.
            </p>
          )}
          <ScaleEditor
            size={session.metadata.bbox.size}
            verified={verifiedGeometryEdits}
            onApply={apply}
            disabled={submission.disabled || atLimit}
            feedback={feedback('scale')}
          />
          {verifiedGeometryEdits && part && face ? (
            <CutoutEditor
              key={JSON.stringify([
                face.partId,
                face.faceId,
                face.origin,
                face.normal,
                face.uAxis,
                face.vAxis,
              ])}
              partName={part.name}
              face={face}
              disabled={submission.disabled || atLimit}
              onApply={apply}
              feedback={feedback('cutout')}
            />
          ) : (
            <section className="cad-panel-card">
              <h3>Planar cutout</h3>
              <p>
                {verifiedGeometryEdits
                  ? 'Select a planar face above to place a cutout.'
                  : 'Cutouts are unavailable on this build.'}
              </p>
              {feedback('cutout')}
            </section>
          )}
          <p className="cad-panel-note">
            Artwork, slots, rounded rectangles and hole patterns aren’t available in this editor.
          </p>
        </>
      )}
      <section className="cad-panel-card">
        <h3>Replayable Ops Stack ({session.ops.length})</h3>
        <p className="cad-panel-muted">
          Edits rebuild from the original STEP, which is not changed.
        </p>
        {session.ops.length === 0 ? (
          <p>No edits applied yet.</p>
        ) : (
          <ol className="cad-panel-history">
            {session.ops.map((op, index) => (
              <li key={`${index}:${op.id ?? op.type}`}>
                <strong>
                  {op.type === 'material_swap'
                    ? 'Finish'
                    : op.type === 'part_spec'
                      ? 'Part specs'
                      : op.type}
                </strong>
                <p>{describeOp(op, materials)}</p>
              </li>
            ))}
          </ol>
        )}
        {canWrite && session.ops.length > 0 && (
          <button
            type="button"
            className="cad-panel-action secondary"
            aria-disabled={submission.disabled}
            onClick={() => {
              if (submission.disabled) return;
              setAction('undo');
              void submission.submit(session.ops.slice(0, -1));
            }}
          >
            Undo last edit
          </button>
        )}
        {feedback('undo')}
      </section>
      <DfmReview metadata={session.metadata} />
      {onDownloadBinary && (
        <section className="cad-panel-card">
          <h3>CAD Export</h3>
          <div className="cad-panel-actions">
            <button
              type="button"
              className="cad-panel-action secondary"
              onClick={() =>
                void onDownloadBinary(session.stepUrl, `${session.name}-modified.step`)
              }
            >
              Download Modified STEP
            </button>
            <button
              type="button"
              className="cad-panel-action secondary"
              onClick={() => void onDownloadBinary(session.glbUrl, `${session.name}.glb`)}
            >
              Download GLB
            </button>
            <button
              type="button"
              className="cad-panel-action secondary"
              onClick={() => void onDownloadBinary(session.sourceStepUrl, session.sourceFilename)}
            >
              Source STEP
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
