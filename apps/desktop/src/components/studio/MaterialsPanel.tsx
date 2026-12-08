import { useId, useState, type FormEvent } from 'react';
import type { CadOp, CadSessionDto, MaterialProfileDto } from '@spc/shared';
import { CadOpFeedback, getCadSelection, useCadOpSubmission, type ApplyCadOps } from './OpsPanel';

interface MaterialsPanelProps {
  session: CadSessionDto;
  materials: MaterialProfileDto[];
  selectedPartId: string | null;
  selectedFaceId: string | null;
  canWrite: boolean;
  busy: boolean;
  /** Resolve after the edit is saved; reject or return false when it wasn't saved. */
  onApplyOps: ApplyCadOps;
}

export function MaterialsPanel(props: MaterialsPanelProps) {
  return (
    <SessionMaterialsPanel key={`${props.session.projectId}:${props.session.id}`} {...props} />
  );
}

function SessionMaterialsPanel({
  session,
  materials,
  selectedPartId,
  selectedFaceId,
  canWrite,
  busy,
  onApplyOps,
}: MaterialsPanelProps) {
  const { part, face } = getCadSelection(session, selectedPartId, selectedFaceId);
  const [scope, setScope] = useState<'part' | 'face'>(face ? 'face' : 'part');
  const [materialId, setMaterialId] = useState('');
  const [customHex, setCustomHex] = useState('#3568d4');
  const [attempted, setAttempted] = useState(false);
  const submission = useCadOpSubmission(onApplyOps, busy);
  const id = useId();
  const profile = materials.find((item) => item.id === materialId);
  const faceOverride = face && session.metadata.faceMaterialOverrides[face.faceId];
  const partFinish = part && {
    materialId: part.materialId,
    customHex: part.customHex,
  };
  const current = scope === 'face' ? face && (faceOverride ?? partFinish) : partFinish;
  const custom = profile?.id === 'paint_pu_custom';
  const normalizedHex = customHex.trim();
  const validHex = /^#[\da-f]{6}$/i.test(normalizedHex);
  const showHexError = attempted && custom && !validHex;
  const hasTarget = !!part && (scope === 'part' || !!face);
  const atLimit = session.ops.length >= 200;
  const disabled = submission.disabled || !canWrite || !hasTarget || atLimit || !materials.length;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !part) return;
    setAttempted(true);
    if (!profile || (custom && !validHex)) {
      const field = event.currentTarget.elements.namedItem(profile ? 'hex' : 'profile');
      if (field instanceof HTMLElement) field.focus();
      return;
    }
    const op: CadOp = {
      type: 'material_swap',
      partId: part.partId,
      ...(scope === 'face' && face ? { faceId: face.faceId } : {}),
      materialId: profile.id,
      ...(custom ? { customHex: normalizedHex } : {}),
    };
    if (await submission.submit([...session.ops, op])) setAttempted(false);
  }

  return (
    <div className="cad-editor-panel">
      <form className="cad-panel-card" noValidate onSubmit={(event) => void submit(event)}>
        <h3>Material &amp; finish</h3>
        <p className="cad-panel-muted">
          Applies the CAD finish profile. This does not change stock thickness or specify a
          fabrication material.
        </p>
        {!canWrite && <p>Read-only access. You can inspect the selected finish.</p>}
        {!part && <p>Select a part in the model or the parts and faces panel.</p>}
        {part && scope === 'face' && !face && (
          <p>Pick a planar face again or explicitly switch to Whole part.</p>
        )}
        {atLimit && canWrite && <p>This model has 200 edits. Undo the last edit to add another.</p>}
        <label>
          Apply to
          <select
            value={scope}
            disabled={submission.disabled || !part}
            onChange={(event) => setScope(event.target.value === 'face' ? 'face' : 'part')}
          >
            <option value="part">Whole part</option>
            <option value="face" disabled={!face}>
              Selected face
            </option>
          </select>
        </label>
        {hasTarget && part && (
          <p>
            <strong>Target:</strong> {part.name}
            {scope === 'face' && face ? ` · ${face.faceId}` : ' · Whole part'}
          </p>
        )}
        {current && (
          <p>
            <strong>Current:</strong>{' '}
            {materials.find((m) => m.id === current.materialId)?.name ?? current.materialId}
            {current.customHex ? ` · ${current.customHex}` : ''}
            {scope === 'face' && !faceOverride ? ' (inherited from part)' : ''}
          </p>
        )}
        {canWrite && (
          <>
            <fieldset disabled={submission.disabled || !materials.length}>
              <div className="cad-panel-field">
                <label htmlFor={`${id}-profile`}>Material profile</label>
                <select
                  id={`${id}-profile`}
                  name="profile"
                  value={profile?.id ?? ''}
                  required
                  aria-invalid={attempted && !profile ? true : undefined}
                  aria-describedby={attempted && !profile ? `${id}-profile-error` : undefined}
                  onChange={(event) => setMaterialId(event.target.value)}
                >
                  <option value="">
                    {materials.length ? 'Choose a finish' : 'Material profiles unavailable'}
                  </option>
                  {materials.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                {attempted && !profile && (
                  <span className="cad-panel-error" id={`${id}-profile-error`} role="alert">
                    Choose a material profile.
                  </span>
                )}
              </div>
              {custom && (
                <div className="cad-panel-field">
                  <label htmlFor={`${id}-hex`}>Custom paint color (hex)</label>
                  <input
                    id={`${id}-hex`}
                    name="hex"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={customHex}
                    required
                    aria-invalid={showHexError ? true : undefined}
                    aria-describedby={showHexError ? `${id}-hex-error` : `${id}-hex-hint`}
                    onChange={(event) => setCustomHex(event.target.value)}
                  />
                  {showHexError ? (
                    <span className="cad-panel-error" id={`${id}-hex-error`} role="alert">
                      Enter # followed by six hex digits.
                    </span>
                  ) : (
                    <span className="cad-panel-muted" id={`${id}-hex-hint`}>
                      Example: #3568d4
                    </span>
                  )}
                </div>
              )}
            </fieldset>
            <section className="cad-panel-pending" aria-labelledby={`${id}-pending`}>
              <h4 id={`${id}-pending`}>Pending material</h4>
              {profile ? (
                <>
                  <p className="cad-panel-swatch-line">
                    {(!custom || validHex) && (
                      <span
                        className="cad-panel-swatch"
                        aria-hidden="true"
                        style={{ backgroundColor: custom ? normalizedHex : profile.baseColor }}
                      />
                    )}
                    <strong>{profile.name}</strong> · {profile.category}
                    {custom
                      ? validHex
                        ? ` · ${normalizedHex}`
                        : ' · Enter a valid hex color'
                      : ''}
                  </p>
                  {profile.notes && <p className="cad-panel-muted">{profile.notes}</p>}
                </>
              ) : (
                <p>Choose a material to see its finish here.</p>
              )}
            </section>
            <button type="submit" className="cad-panel-action" aria-disabled={disabled}>
              Apply material
            </button>
            <CadOpFeedback
              pending={submission.pending}
              failed={submission.error}
              message="Your finish selection is still here. Try again."
            />
          </>
        )}
      </form>
    </div>
  );
}
