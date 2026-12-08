import { useState, type ChangeEvent } from 'react';
import type { CadOp, CadSessionDto, MaterialProfileDto } from '@spc/shared';

interface OpsPanelProps {
  session: CadSessionDto;
  materials: MaterialProfileDto[];
  selectedPartId: string | null;
  selectedFaceId: string | null;
  canWrite: boolean;
  busy: boolean;
  onSelectPartFace: (partId: string, faceId: string | null) => void;
  onApplyOps: (nextOps: CadOp[]) => Promise<void>;
  onDownloadBinary: (path: string, filename: string) => Promise<void>;
}

export function OpsPanel({
  session,
  materials,
  selectedPartId,
  selectedFaceId,
  canWrite,
  busy,
  onSelectPartFace,
  onApplyOps,
  onDownloadBinary,
}: OpsPanelProps) {
  const parts = session.metadata.parts;
  const activePart = parts.find((p) => p.partId === selectedPartId) ?? parts[0] ?? null;
  const activeFaceId = selectedFaceId ?? activePart?.planarFaces[0]?.faceId ?? null;

  // Scale state
  const [scaleMode, setScaleMode] = useState<'uniform' | 'target_dims'>('uniform');
  const [scaleFactor, setScaleFactor] = useState('1.15');
  const [targetX, setTargetX] = useState(String(Math.round(session.metadata.bbox.size[0])));
  const [targetY, setTargetY] = useState(String(Math.round(session.metadata.bbox.size[1])));
  const [targetZ, setTargetZ] = useState(String(Math.round(session.metadata.bbox.size[2])));

  // Cutout state
  const [cutShape, setCutShape] = useState<
    'circle' | 'rect' | 'rounded_rect' | 'slot' | 'hole_pattern'
  >('circle');
  const [cutX, setCutX] = useState('0');
  const [cutY, setCutY] = useState('0');
  const [cutDiameter, setCutDiameter] = useState('12');
  const [cutW, setCutW] = useState('40');
  const [cutH, setCutH] = useState('20');
  const [cutThrough, setCutThrough] = useState(true);
  const [cutDepth, setCutDepth] = useState('5');

  // Artwork state
  const [artSource, setArtSource] = useState<'text' | 'svg'>('text');
  const [artMode, setArtMode] = useState<'emboss' | 'deboss' | 'mounted_layer' | 'uv_decal'>(
    'emboss',
  );
  const [artText, setArtText] = useState('SPACECRAFTER');
  const [artFontSize, setArtFontSize] = useState('28');
  const [artDepth, setArtDepth] = useState('3');
  const [artX, setArtX] = useState('0');
  const [artY, setArtY] = useState('0');
  const [artMaterialId, setArtMaterialId] = useState('satin_brass');
  const [artSvg, setArtSvg] = useState('');

  const appendOp = async (op: CadOp) => {
    await onApplyOps([...session.ops, op]);
  };

  const handleScale = async () => {
    if (scaleMode === 'uniform') {
      const f = Number(scaleFactor);
      if (!Number.isFinite(f) || f <= 0) return;
      await appendOp({ type: 'scale', mode: 'uniform', factor: f });
    } else {
      const tx = Number(targetX);
      const ty = Number(targetY);
      const tz = Number(targetZ);
      if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) return;
      await appendOp({
        type: 'scale',
        mode: 'target_dims',
        targetX: tx,
        targetY: ty,
        targetZ: tz,
      });
    }
  };

  const handleCutout = async () => {
    if (!activePart || !activeFaceId) return;
    await appendOp({
      type: 'cutout',
      partId: activePart.partId,
      faceId: activeFaceId,
      shape: cutShape,
      xMm: Number(cutX) || 0,
      yMm: Number(cutY) || 0,
      diameterMm: Number(cutDiameter) || 10,
      widthMm: Number(cutW) || 40,
      heightMm: Number(cutH) || 20,
      cornerRadiusMm: cutShape === 'rounded_rect' ? 4 : undefined,
      lengthMm: cutShape === 'slot' ? Number(cutW) || 40 : undefined,
      cols: cutShape === 'hole_pattern' ? 2 : undefined,
      rows: cutShape === 'hole_pattern' ? 2 : undefined,
      pitchXMm: cutShape === 'hole_pattern' ? 30 : undefined,
      pitchYMm: cutShape === 'hole_pattern' ? 30 : undefined,
      throughAll: cutThrough,
      depthMm: cutThrough ? undefined : Number(cutDepth) || 5,
    });
  };

  const handleSvgFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setArtSvg(await file.text());
    setArtSource('svg');
  };

  const handleArtwork = async () => {
    if (!activePart || !activeFaceId) return;
    await appendOp({
      type: 'artwork',
      partId: activePart.partId,
      faceId: activeFaceId,
      source: artSource,
      mode: artMode,
      text: artSource === 'text' ? artText || 'SPC' : undefined,
      svgContent: artSource === 'svg' ? artSvg : undefined,
      fontSizeMm: Number(artFontSize) || 28,
      depthMm: Number(artDepth) || 3,
      xMm: Number(artX) || 0,
      yMm: Number(artY) || 0,
      widthMm: artSource === 'svg' ? 80 : undefined,
      materialId: artMaterialId,
    });
  };

  return (
    <div className="studio-stack">
      <section className="studio-card">
        <div className="row-between">
          <h3>Parts &amp; Planar Faces ({parts.length})</h3>
          <span className="muted small">
            {session.metadata.bbox.size.map((v) => v.toFixed(0)).join(' × ')} mm
          </span>
        </div>
        <div className="part-tree">
          {parts.map((part) => (
            <div key={part.partId} className="part-node">
              <button
                type="button"
                className={
                  selectedPartId === part.partId && !selectedFaceId ? 'tree-btn active' : 'tree-btn'
                }
                onClick={() => onSelectPartFace(part.partId, null)}
              >
                <span>{part.name}</span>
                <span className="muted small">{part.materialId}</span>
              </button>
              <div className="face-pills">
                {part.planarFaces.slice(0, 6).map((f, idx) => (
                  <button
                    key={f.faceId}
                    type="button"
                    className={selectedFaceId === f.faceId ? 'pill active' : 'pill'}
                    onClick={() => onSelectPartFace(part.partId, f.faceId)}
                    title={`Normal [${f.normal.map((n) => n.toFixed(1)).join(', ')}] · ${Math.round(f.areaMm2)} mm²`}
                  >
                    F{idx + 1} ({Math.round(f.areaMm2)}mm²)
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {canWrite && (
        <>
          <section className="studio-card">
            <h3>1. Scale / Target Dimensions</h3>
            <div className="row-gap">
              <select
                aria-label="Scale mode"
                value={scaleMode}
                onChange={(e) => setScaleMode(e.target.value as 'uniform' | 'target_dims')}
              >
                <option value="uniform">Uniform Factor</option>
                <option value="target_dims">Target Box (mm)</option>
              </select>
              {scaleMode === 'uniform' ? (
                <input
                  aria-label="Scale factor"
                  type="number"
                  step="0.05"
                  value={scaleFactor}
                  onChange={(e) => setScaleFactor(e.target.value)}
                />
              ) : (
                <div className="grid-3">
                  <input
                    aria-label="Target X mm"
                    type="number"
                    value={targetX}
                    onChange={(e) => setTargetX(e.target.value)}
                  />
                  <input
                    aria-label="Target Y mm"
                    type="number"
                    value={targetY}
                    onChange={(e) => setTargetY(e.target.value)}
                  />
                  <input
                    aria-label="Target Z mm"
                    type="number"
                    value={targetZ}
                    onChange={(e) => setTargetZ(e.target.value)}
                  />
                </div>
              )}
              <button
                type="button"
                className="btn small-btn"
                disabled={busy}
                onClick={() => void handleScale()}
              >
                Add Scale
              </button>
            </div>
          </section>

          <section className="studio-card">
            <h3>2. Planar Cutout / Hole ({activeFaceId ?? 'no face'})</h3>
            <div className="grid-2">
              <label>
                Shape
                <select
                  value={cutShape}
                  onChange={(e) => setCutShape(e.target.value as typeof cutShape)}
                >
                  <option value="circle">Circle Hole</option>
                  <option value="rect">Rectangle</option>
                  <option value="rounded_rect">Rounded Rect</option>
                  <option value="slot">Slot</option>
                  <option value="hole_pattern">2×2 Hole Pattern</option>
                </select>
              </label>
              {cutShape === 'circle' || cutShape === 'hole_pattern' ? (
                <label>
                  Diameter (mm)
                  <input
                    type="number"
                    value={cutDiameter}
                    onChange={(e) => setCutDiameter(e.target.value)}
                  />
                </label>
              ) : (
                <label>
                  Width / Height (mm)
                  <div className="grid-2">
                    <input type="number" value={cutW} onChange={(e) => setCutW(e.target.value)} />
                    <input type="number" value={cutH} onChange={(e) => setCutH(e.target.value)} />
                  </div>
                </label>
              )}
              <label>
                Offset U / V (mm)
                <div className="grid-2">
                  <input type="number" value={cutX} onChange={(e) => setCutX(e.target.value)} />
                  <input type="number" value={cutY} onChange={(e) => setCutY(e.target.value)} />
                </div>
              </label>
              <label>
                Depth
                <div className="row-gap">
                  <input
                    type="checkbox"
                    checked={cutThrough}
                    onChange={(e) => setCutThrough(e.target.checked)}
                  />
                  <span className="small">Through</span>
                  {!cutThrough && (
                    <input
                      type="number"
                      value={cutDepth}
                      onChange={(e) => setCutDepth(e.target.value)}
                    />
                  )}
                </div>
              </label>
            </div>
            <button
              type="button"
              className="btn small-btn"
              disabled={busy || !activeFaceId}
              onClick={() => void handleCutout()}
            >
              Add Cutout Op
            </button>
          </section>

          <section className="studio-card">
            <h3>3. Text / SVG Artwork ({activeFaceId ?? 'no face'})</h3>
            <div className="grid-2">
              <label>
                Mode
                <select
                  value={artMode}
                  onChange={(e) => setArtMode(e.target.value as typeof artMode)}
                >
                  <option value="emboss">Emboss (Raised)</option>
                  <option value="deboss">Deboss (Engraved)</option>
                  <option value="mounted_layer">Mounted Layer</option>
                  <option value="uv_decal">UV Decal</option>
                </select>
              </label>
              <label>
                Material
                <select value={artMaterialId} onChange={(e) => setArtMaterialId(e.target.value)}>
                  {materials.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Text / Upload SVG
                {artSource === 'text' ? (
                  <input value={artText} onChange={(e) => setArtText(e.target.value)} />
                ) : (
                  <span className="small muted">SVG loaded ({artSvg.length} bytes)</span>
                )}
              </label>
              <label>
                Size / Depth (mm)
                <div className="grid-2">
                  <input
                    type="number"
                    value={artFontSize}
                    onChange={(e) => setArtFontSize(e.target.value)}
                  />
                  <input
                    type="number"
                    value={artDepth}
                    onChange={(e) => setArtDepth(e.target.value)}
                  />
                </div>
              </label>
              <label>
                Offset U / V (mm)
                <div className="grid-2">
                  <input type="number" value={artX} onChange={(e) => setArtX(e.target.value)} />
                  <input type="number" value={artY} onChange={(e) => setArtY(e.target.value)} />
                </div>
              </label>
              <label>
                SVG File (optional)
                <input type="file" accept=".svg" onChange={(e) => void handleSvgFile(e)} />
              </label>
            </div>
            <button
              type="button"
              className="btn small-btn"
              disabled={busy || !activeFaceId}
              onClick={() => void handleArtwork()}
            >
              Add Artwork Op
            </button>
          </section>
        </>
      )}

      <section className="studio-card">
        <div className="row-between">
          <h3>Replayable Ops Stack ({session.ops.length})</h3>
          {canWrite && session.ops.length > 0 && (
            <div className="row-gap">
              <button
                type="button"
                className="btn ghost small-btn"
                disabled={busy}
                onClick={() => void onApplyOps(session.ops.slice(0, -1))}
              >
                Undo Last
              </button>
              <button
                type="button"
                className="btn ghost small-btn"
                disabled={busy}
                onClick={() => void onApplyOps([])}
              >
                Reset
              </button>
            </div>
          )}
        </div>
        {session.ops.length === 0 ? (
          <p className="muted small">No edits applied yet. Source STEP remains immutable.</p>
        ) : (
          <ul className="op-list">
            {session.ops.map((op, i) => (
              <li key={op.id ?? i} className="op-item">
                <span>
                  <strong>
                    #{i + 1} {op.type}
                  </strong>{' '}
                  <span className="muted small">
                    {op.type === 'scale'
                      ? op.mode === 'uniform'
                        ? `×${op.factor}`
                        : `${op.targetX}×${op.targetY}×${op.targetZ}mm`
                      : op.type === 'material_swap'
                        ? `${op.faceId ?? op.partId} → ${op.materialId}`
                        : op.type === 'cutout'
                          ? `${op.shape} on ${op.faceId}`
                          : `${op.mode} "${op.text ?? 'SVG'}" on ${op.faceId}`}
                  </span>
                </span>
                {canWrite && (
                  <button
                    type="button"
                    className="btn ghost small-btn"
                    disabled={busy}
                    onClick={() => void onApplyOps(session.ops.filter((_, idx) => idx !== i))}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="studio-card">
        <h3>Shop-Floor DFM Checks ({session.metadata.dfmIssues.length})</h3>
        {session.metadata.dfmIssues.length === 0 ? (
          <p className="small ok-text">All CNC / laser / booth / LED checks passed.</p>
        ) : (
          <ul className="dfm-list">
            {session.metadata.dfmIssues.map((issue, idx) => (
              <li key={`${issue.code}-${idx}`} className={`dfm-item ${issue.severity}`}>
                <span className="badge">{issue.severity}</span> {issue.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="studio-card">
        <h3>CAD Export</h3>
        <div className="row-gap">
          <button
            type="button"
            className="btn small-btn"
            onClick={() => void onDownloadBinary(session.stepUrl, `${session.name}-modified.step`)}
          >
            Download Modified STEP
          </button>
          <button
            type="button"
            className="btn ghost small-btn"
            onClick={() => void onDownloadBinary(session.glbUrl, `${session.name}.glb`)}
          >
            Download GLB
          </button>
          <button
            type="button"
            className="btn ghost small-btn"
            onClick={() => void onDownloadBinary(session.sourceStepUrl, session.sourceFilename)}
          >
            Source STEP
          </button>
        </div>
      </section>
    </div>
  );
}
