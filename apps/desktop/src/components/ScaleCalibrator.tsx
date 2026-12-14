import { useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import {
  computeScaleCalibration,
  scaleCalibrationInputSchema,
  type AssetDto,
  type NormalizedPoint,
  type NormalizedRegion,
  type ScaleCalibrationInput,
  type ScaleCalibrationResult,
} from '@spc/shared';

const UNIT_TO_MM = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 } as const;
type Unit = keyof typeof UNIT_TO_MM;
const STEPS = {
  a: 'anchor A',
  b: 'anchor B',
  start: 'first sign-region corner',
  end: 'opposite sign-region corner',
} as const;
const clamp = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;

interface Props {
  asset: AssetDto;
  materialLabel?: string;
  finishLabel?: string;
  ledLabel?: string;
  depthMm: number;
  onCalibrate: (input: ScaleCalibrationInput) => Promise<void>;
  onUseEstimate: (estimate: ScaleCalibrationResult) => void;
  onRefresh: () => void;
  linksRevision: number;
  busy: boolean;
  saving: boolean;
}

export function ScaleCalibrator({
  asset,
  materialLabel,
  finishLabel,
  ledLabel,
  depthMm,
  onCalibrate,
  onUseEstimate,
  onRefresh,
  linksRevision,
  busy,
  saving,
}: Props) {
  const instructions = useId();
  const canvas = useRef<HTMLButtonElement>(null);
  const [a, setA] = useState<NormalizedPoint | null>(null);
  const [b, setB] = useState<NormalizedPoint | null>(null);
  const [cursor, setCursor] = useState<NormalizedPoint>({ x: 0.5, y: 0.5 });
  const [step, setStep] = useState<keyof typeof STEPS>('a');
  const [corner, setCorner] = useState<NormalizedPoint | null>(null);
  const [region, setRegion] = useState<NormalizedRegion>();
  const [length, setLength] = useState('');
  const [unit, setUnit] = useState<Unit>('mm');
  const [feature, setFeature] = useState('');
  const [samePlane, setSamePlane] = useState(false);
  const [drawings, setDrawings] = useState(false);
  const [natural, setNatural] = useState<{ width: number; height: number }>();
  const [failedPreview, setFailedPreview] = useState<{ url: string; linksRevision: number }>();
  const [message, setMessage] = useState('');
  const [saveError, setSaveError] = useState(false);

  const previewUnavailable =
    !asset.signedUrl ||
    (asset.signedUrl === failedPreview?.url && linksRevision === failedPreview.linksRevision);
  const knownLengthMm = Number(length) * UNIT_TO_MM[unit];
  const width = natural?.width ?? asset.widthPx;
  const height = natural?.height ?? asset.heightPx;
  const input = scaleCalibrationInputSchema.safeParse({
    pointA: a,
    pointB: b,
    knownLengthMm,
    imageWidthPx: width,
    imageHeightPx: height,
    referenceLabel: feature.trim() || undefined,
    targetRegion: region,
    artifactDepthMm: drawings && region ? depthMm : undefined,
    materialLabel,
    finishLabel,
    ledLabel,
    generateArtifacts: drawings && !!region,
  });
  const draft =
    input.success && samePlane && !previewUnavailable ? computeScaleCalibration(input.data) : null;
  const saved = asset.metadata?.calibration;

  function choose(next: keyof typeof STEPS) {
    setStep(next);
    setMessage('');
    if (next === 'start') setCorner(null);
    canvas.current?.focus();
  }

  function place(point: NormalizedPoint) {
    if (busy) return;
    setMessage('');
    const other = step === 'a' ? b : step === 'b' ? a : null;
    if (other && Math.hypot(other.x - point.x, other.y - point.y) <= 0.001) {
      setMessage('Anchors A and B must be distinct.');
      return;
    }
    if (step === 'a') {
      setA(point);
      setStep('b');
    } else if (step === 'b') {
      setB(point);
      setMessage(
        a
          ? 'Both anchors placed. Choose Set sign region to estimate its width and height.'
          : 'Anchor B placed. Choose Set anchor A to finish the span.',
      );
    } else if (step === 'start') {
      setCorner(point);
      setStep('end');
    } else if (corner) {
      const width = Math.abs(point.x - corner.x);
      const height = Math.abs(point.y - corner.y);
      if (width <= 0.001 || height <= 0.001) {
        setMessage('Choose an opposite corner that gives the sign region both width and height.');
        return;
      }
      setRegion({ x: Math.min(point.x, corner.x), y: Math.min(point.y, corner.y), width, height });
      setCorner(null);
      setStep('start');
    }
  }

  function positionFromPointer(e: MouseEvent<HTMLButtonElement>) {
    if (e.detail === 0) {
      place(cursor); // Enter and Space activate the native button.
    } else {
      const rect = e.currentTarget.getBoundingClientRect();
      const point = {
        x: clamp((e.clientX - rect.left) / rect.width),
        y: clamp((e.clientY - rect.top) / rect.height),
      };
      setCursor(point);
      place(point);
    }
  }

  function moveCursor(e: KeyboardEvent<HTMLButtonElement>) {
    const delta = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[e.key];
    if (!delta) return;
    e.preventDefault();
    setMessage('');
    const step = e.altKey ? 0.001 : e.shiftKey ? 0.1 : 0.01;
    setCursor((prev) => ({
      x: clamp(prev.x + step * delta[0]!),
      y: clamp(prev.y + step * delta[1]!),
    }));
  }

  async function save() {
    if (!draft || !input.success || busy) return;
    setSaveError(false);
    try {
      await onCalibrate(input.data);
    } catch {
      setSaveError(true);
    }
  }

  return (
    <div className="concepts-calibration">
      <p className="small muted">
        Use a known span on a nearly straight-on photo. The anchors and sign must share a plane.
        Perspective, lens distortion and anchor placement can affect the estimate. No depth is
        measured.
      </p>
      <div className="row-wrap">
        <button
          type="button"
          className="btn ghost small-btn"
          disabled={busy || previewUnavailable}
          onClick={() => choose('a')}
        >
          Set anchor A{a ? ' ✓' : ''}
        </button>
        <button
          type="button"
          className="btn ghost small-btn"
          disabled={busy || previewUnavailable}
          onClick={() => choose('b')}
        >
          Set anchor B{b ? ' ✓' : ''}
        </button>
        <button
          type="button"
          className="btn ghost small-btn"
          disabled={busy || previewUnavailable}
          onClick={() => choose('start')}
        >
          Set sign region{region ? ' ✓' : ''}
        </button>
        {region && (
          <button
            type="button"
            className="btn ghost small-btn"
            disabled={busy}
            onClick={() => {
              setRegion(undefined);
              setCorner(null);
              setDrawings(false);
            }}
          >
            Clear region
          </button>
        )}
      </div>
      <p className="small muted" id={instructions}>
        Click the photo to place a point, or use arrow keys to move the crosshair and Enter or Space
        to place it. Shift moves farther; Alt takes smaller steps.
      </p>
      {previewUnavailable ? (
        <div className="concepts-error">
          <span role="alert">
            Site photo preview unavailable. Refresh its link or choose another photo.
          </span>{' '}
          <button type="button" className="btn ghost small-btn" disabled={busy} onClick={onRefresh}>
            Refresh photo link
          </button>
        </div>
      ) : (
        <div className="concepts-photo">
          <img
            src={asset.signedUrl!}
            alt={`Site reference: ${asset.filename}`}
            onLoad={(e) => {
              const { naturalWidth, naturalHeight } = e.currentTarget;
              if (naturalWidth && naturalHeight)
                setNatural({ width: naturalWidth, height: naturalHeight });
            }}
            onError={() => setFailedPreview({ url: asset.signedUrl!, linksRevision })}
          />
          <button
            type="button"
            ref={canvas}
            aria-label="Position on site photo"
            aria-describedby={instructions}
            className="concepts-photo-target"
            disabled={busy}
            onClick={positionFromPointer}
            onKeyDown={moveCursor}
          >
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {region && (
                <rect
                  x={region.x * 100}
                  y={region.y * 100}
                  width={region.width * 100}
                  height={region.height * 100}
                  fill="#58ad8d55"
                  stroke="#90e4c8"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {a && b && (
                <line
                  x1={a.x * 100}
                  y1={a.y * 100}
                  x2={b.x * 100}
                  y2={b.y * 100}
                  stroke="#fff4dd"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
            {a && (
              <span
                className="concepts-anchor"
                style={{ left: `${a.x * 100}%`, top: `${a.y * 100}%` }}
              >
                A
              </span>
            )}
            {b && (
              <span
                className="concepts-anchor"
                style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%` }}
              >
                B
              </span>
            )}
            {corner && (
              <span
                className="concepts-anchor"
                style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%` }}
              >
                1
              </span>
            )}
            <span
              className="concepts-crosshair"
              style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}
            >
              +
            </span>
          </button>
        </div>
      )}
      <p className="small muted" role="status">
        {message ||
          `Placing ${STEPS[step]}. Crosshair ${Math.round(cursor.x * 1000) / 10}% from left, ${Math.round(cursor.y * 1000) / 10}% from top.`}
      </p>
      <div className="concepts-cal-inputs">
        <label>
          Reference length
          <input
            type="number"
            step="any"
            min="0"
            value={length}
            disabled={busy}
            onChange={(e) => setLength(e.target.value)}
          />
        </label>
        <label>
          Unit
          <select value={unit} disabled={busy} onChange={(e) => setUnit(e.target.value as Unit)}>
            {(Object.keys(UNIT_TO_MM) as Unit[]).map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        </label>
        <label>
          Reference feature (optional)
          <input
            maxLength={120}
            value={feature}
            disabled={busy}
            onChange={(e) => setFeature(e.target.value)}
            placeholder="e.g. entrance frame"
          />
        </label>
      </div>
      <label className="chip-check">
        <input
          type="checkbox"
          checked={samePlane}
          disabled={busy}
          onChange={(e) => setSamePlane(e.target.checked)}
        />
        The known span and sign are on the same plane, viewed nearly straight on
      </label>
      {region && (
        <label className="chip-check">
          <input
            type="checkbox"
            checked={drawings}
            disabled={busy}
            onChange={(e) => setDrawings(e.target.checked)}
          />
          Also save SVG and DXF review drawings (not for fabrication)
        </label>
      )}
      {!draft && (
        <p className="small muted">
          To save, place two distinct anchors, enter a known span up to 200 m, and confirm the same
          plane. For review drawings, enter a design depth up to 2000 mm.
        </p>
      )}
      {draft && (
        <p className="small">
          <strong>Draft estimate:</strong>{' '}
          {draft.targetArtifactMm
            ? `sign ${draft.targetArtifactMm.widthMm} × ${draft.targetArtifactMm.heightMm} mm`
            : 'no sign region'}{' '}
          · photo plane {draft.photoRealWidthMm} × {draft.photoRealHeightMm} mm
        </p>
      )}
      <div className="row-wrap">
        <button
          type="button"
          className="btn"
          disabled={!draft || busy || step === 'end'}
          onClick={() => void save()}
        >
          {saving ? 'Saving estimate…' : 'Save estimate'}
        </button>
        {saving && <span role="status">Saving photo estimate…</span>}
      </div>
      {saveError && (
        <p className="concepts-error" role="alert">
          Could not save this estimate. Your anchors are unchanged; try Save estimate again.
        </p>
      )}
      {saved && (
        <div className="dfm-box">
          <strong>Last saved photo estimate</strong>
          <span className="small muted">
            {saved.referenceLabel} · photo plane {saved.photoRealWidthMm} ×{' '}
            {saved.photoRealHeightMm} mm
          </span>
          {saved.targetArtifactMm && (
            <div className="row-wrap">
              <span>
                {saved.targetArtifactMm.widthMm} × {saved.targetArtifactMm.heightMm} mm · replaces
                design width and height only
              </span>
              <button
                type="button"
                className="btn ghost"
                disabled={
                  busy ||
                  ![saved.targetArtifactMm.widthMm, saved.targetArtifactMm.heightMm].every(
                    (n) => Number.isFinite(n) && n > 0,
                  )
                }
                onClick={() => onUseEstimate(saved)}
              >
                Use estimate &amp; include photo
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
