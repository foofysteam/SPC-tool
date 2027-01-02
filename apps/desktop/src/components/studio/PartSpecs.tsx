import { useState } from 'react';
import {
  DEFAULT_KB_CATALOG,
  fabricationSpecSchema,
  formatScrews,
  partSpecsFor,
  type CadSessionDto,
  type FabricationSpec,
  type PartMetadata,
} from '@spc/shared';
import { useCadOpSubmission, type ApplyCadOps } from './OpsPanel';
import { draftScrews, GaugeField, readScrews, ScrewFields } from './SpecFields';

const presets = DEFAULT_KB_CATALOG.materials;
const blank: FabricationSpec = { stock: null, thicknessMm: null, screws: { mode: 'unspecified' } };
const stockText = (spec: FabricationSpec) =>
  spec.stock ? `${spec.stock} · ${spec.thicknessMm} mm` : 'Stock not specified';

export function PartsSummary({
  session,
  selected,
  onChoose,
  disabled,
}: {
  session: CadSessionDto;
  selected?: string | null;
  onChoose?: (partId: string) => void;
  disabled?: boolean;
}) {
  const specs = partSpecsFor(session.ops);
  const parts = session.metadata.parts;
  const incomplete = parts.filter(({ partId }) => {
    const spec = specs.get(partId);
    return !spec?.stock || spec.screws.mode === 'unspecified';
  }).length;
  if (!parts.length) return null;
  return (
    <section className="spec-summary" aria-label="Saved parts list">
      <header>
        <h3>
          Parts list <span>· {parts.length}</span>
        </h3>
        <span className={incomplete ? 'spec-missing' : 'spec-recorded'}>
          {incomplete ? `${incomplete} with open fields` : 'Specs recorded · unverified'}
        </span>
      </header>
      <div className="spec-scroll">
        <table>
          <thead>
            <tr>
              <th>Part</th>
              <th>Stock &amp; thickness</th>
              <th>Screws</th>
              <th>Base finish</th>
            </tr>
          </thead>
          <tbody>
            {parts.map((part, i) => {
              const spec = specs.get(part.partId) ?? blank;
              const name = `${String(i + 1).padStart(2, '0')} · ${part.name}`;
              return (
                <tr key={part.partId} data-selected={part.partId === selected}>
                  <th scope="row">
                    {onChoose ? (
                      <button
                        type="button"
                        onClick={() => onChoose(part.partId)}
                        aria-label={`View specs for ${name}`}
                        disabled={disabled}
                      >
                        {name}
                      </button>
                    ) : (
                      name
                    )}
                  </th>
                  <td>{stockText(spec)}</td>
                  <td>{formatScrews(spec.screws)}</td>
                  <td>
                    {part.materialId.replaceAll('_', ' ')} {part.customHex}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!onChoose && (
        <p>
          Saved specs for {session.revisionId.slice(0, 8)} · Verify stock, hardware fit and face
          finishes before fabrication. Renders use visual finishes only.
        </p>
      )}
    </section>
  );
}

function draftFor(spec: FabricationSpec) {
  const preset = presets.find((item) => item.name === spec.stock);
  return {
    stockId: preset?.id ?? (spec.stock ? 'custom' : ''),
    custom: preset ? '' : (spec.stock ?? ''),
    thickness: String(spec.thicknessMm ?? ''),
    screws: draftScrews(spec.screws),
  };
}

export function PartSpecEditor({
  session,
  part,
  onChoose,
  canWrite,
  busy,
  onApplyOps,
  onDirty,
}: {
  session: CadSessionDto;
  part: PartMetadata;
  onChoose: (id: string) => void;
  canWrite: boolean;
  busy: boolean;
  onApplyOps: ApplyCadOps;
  onDirty: (dirty: boolean) => void;
}) {
  const saved = partSpecsFor(session.ops).get(part.partId) ?? blank;
  const [draft, setDraft] = useState(() => draftFor(saved));
  const [dirty, setDirty] = useState(false);
  const submission = useCadOpSubmission(onApplyOps, busy);
  const preset = presets.find((item) => item.id === draft.stockId);
  const screws = readScrews(draft.screws);
  const parsed = fabricationSpecSchema.safeParse({
    stock: preset?.name ?? (draft.stockId ? draft.custom : null),
    thicknessMm: draft.stockId ? Number(draft.thickness) : null,
    screws: screws.data,
  });
  const hasChanges =
    parsed.success &&
    (saved.stock !== parsed.data.stock ||
      saved.thicknessMm !== parsed.data.thicknessMm ||
      formatScrews(saved.screws) !== formatScrews(parsed.data.screws));
  const atLimit = session.ops.length >= 200;
  const locked = submission.disabled || !canWrite || atLimit;
  const update = (patch: Partial<typeof draft>) => {
    const next = { ...draft, ...patch };
    const changed = JSON.stringify(next) !== JSON.stringify(draftFor(saved));
    setDraft(next);
    setDirty(changed);
    onDirty(changed);
    submission.clearError();
  };
  const badLabel =
    !parsed.success && parsed.error.issues.some((issue) => issue.path[0] === 'stock');
  return (
    <div className="cad-editor-panel spec-editor">
      <form
        className="cad-panel-card"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (locked || !parsed.success || !hasChanges) return;
          void submission.submit([
            ...session.ops,
            { type: 'part_spec', partId: part.partId, spec: parsed.data },
          ]);
        }}
      >
        <header>
          <h3>Part specification</h3>
          <span role="status" className={dirty ? 'spec-missing' : 'spec-recorded'}>
            {dirty ? 'Unsaved' : 'Saved revision'}
          </span>
        </header>
        <label>
          Part
          <select
            value={part.partId}
            disabled={dirty || submission.disabled}
            onChange={(e) => onChoose(e.target.value)}
          >
            {session.metadata.parts.map((p, i) => (
              <option key={p.partId} value={p.partId}>
                {String(i + 1).padStart(2, '0')} · {p.name}
              </option>
            ))}
          </select>
        </label>
        {canWrite ? (
          <>
            <fieldset disabled={locked}>
              <label>
                Stock material
                <select
                  value={draft.stockId}
                  onChange={(e) => {
                    update({ stockId: e.target.value, custom: '', thickness: '' });
                  }}
                >
                  <option value="">Not specified</option>
                  {presets.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                  <option value="custom">Custom stock…</option>
                </select>
              </label>
              {draft.stockId === 'custom' && (
                <label>
                  Custom stock name
                  <input
                    maxLength={40}
                    value={draft.custom}
                    required
                    aria-invalid={badLabel}
                    placeholder="e.g. Marine plywood"
                    onChange={(e) => update({ custom: e.target.value })}
                  />
                  {badLabel && (
                    <span className="spec-invalid">
                      Use a single-line stock name beginning with a letter or number.
                    </span>
                  )}
                </label>
              )}
              {draft.stockId && (
                <GaugeField
                  gauges={preset?.thicknessesMm ?? []}
                  value={draft.thickness}
                  onChange={(thickness) => update({ thickness })}
                />
              )}
              <ScrewFields draft={draft.screws} onChange={(next) => update({ screws: next })} />
            </fieldset>
            {atLimit && (
              <p role="alert">
                Undo an edit before adding a specification. This model has 200 edits.
              </p>
            )}
            <div className="spec-buttons">
              <button className="btn" type="submit" disabled={locked || !hasChanges}>
                {submission.pending ? 'Saving…' : 'Save part specs'}
              </button>
              {dirty && (
                <button
                  type="button"
                  className="btn ghost"
                  disabled={submission.disabled}
                  onClick={() => update(draftFor(saved))}
                >
                  Discard
                </button>
              )}
            </div>
            {submission.error && (
              <p role="alert" className="spec-invalid">
                Not saved. Your draft is still here.
              </p>
            )}
          </>
        ) : (
          <p>
            {stockText(saved)} · {formatScrews(saved.screws)} · Read only
          </p>
        )}
        <p className="cad-panel-muted">
          {dirty && 'Save or discard before switching parts. '}
          Drawing notes only. No holes, screws or thickness changes are modelled. Presets and fit
          are unverified.
        </p>
      </form>
    </div>
  );
}
