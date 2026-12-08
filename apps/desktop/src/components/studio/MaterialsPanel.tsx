import { useState } from 'react';
import type { CadOp, CadSessionDto, MaterialProfileDto } from '@spc/shared';

interface MaterialsPanelProps {
  session: CadSessionDto;
  materials: MaterialProfileDto[];
  selectedPartId: string | null;
  selectedFaceId: string | null;
  canWrite: boolean;
  busy: boolean;
  onApplyOps: (nextOps: CadOp[]) => Promise<void>;
}

export function MaterialsPanel({
  session,
  materials,
  selectedPartId,
  selectedFaceId,
  canWrite,
  busy,
  onApplyOps,
}: MaterialsPanelProps) {
  const parts = session.metadata.parts;
  const activePartId = selectedPartId ?? parts[0]?.partId ?? null;
  const [targetScope, setTargetScope] = useState<'part' | 'face'>(selectedFaceId ? 'face' : 'part');
  const [customHex, setCustomHex] = useState('#3568d4');

  const applyMaterial = async (materialId: string) => {
    if (!activePartId) return;
    const effectiveFace = targetScope === 'face' ? (selectedFaceId ?? undefined) : undefined;
    const op: CadOp = {
      type: 'material_swap',
      partId: activePartId,
      ...(effectiveFace ? { faceId: effectiveFace } : {}),
      materialId,
      ...(materialId === 'paint_pu_custom' ? { customHex } : {}),
    };
    await onApplyOps([...session.ops, op]);
  };

  return (
    <div className="studio-stack">
      <section className="studio-card">
        <h3>Target Scope</h3>
        <div className="row-gap">
          <button
            type="button"
            className={targetScope === 'part' ? 'pill active' : 'pill'}
            onClick={() => setTargetScope('part')}
          >
            Whole Part ({activePartId ?? 'none'})
          </button>
          <button
            type="button"
            className={targetScope === 'face' ? 'pill active' : 'pill'}
            disabled={!selectedFaceId}
            onClick={() => setTargetScope('face')}
          >
            Face Only ({selectedFaceId ?? 'pick a face'})
          </button>
        </div>
        <label style={{ marginTop: 8 }}>
          Custom PU Paint Hex
          <input type="color" value={customHex} onChange={(e) => setCustomHex(e.target.value)} />
        </label>
      </section>

      <section className="studio-card">
        <h3>SpaceCrafter Material Profiles</h3>
        <div className="material-grid">
          {materials.map((m) => (
            <button
              key={m.id}
              type="button"
              className="material-card"
              disabled={!canWrite || busy || !activePartId}
              onClick={() => void applyMaterial(m.id)}
              title={m.notes}
            >
              <span className="swatch" style={{ backgroundColor: m.baseColor }} />
              <div className="material-info">
                <strong>{m.name}</strong>
                <span className="small muted">
                  {m.category} ·{' '}
                  {m.emissiveStrength > 0
                    ? 'Emissive'
                    : m.transmission > 0
                      ? 'Translucent'
                      : `Metal ${Math.round(m.metallic * 100)}%`}
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
