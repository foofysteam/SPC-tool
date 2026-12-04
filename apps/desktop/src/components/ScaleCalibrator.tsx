import { useMemo, useRef, useState, type MouseEvent } from 'react';
import type {
  AssetDto,
  NormalizedPoint,
  NormalizedRegion,
  ScaleCalibrationResult,
} from '@spc/shared';

type Unit = 'mm' | 'cm' | 'm' | 'in' | 'ft';

const UNIT_TO_MM: Record<Unit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

interface Props {
  asset: AssetDto;
  materialLabel: string;
  finishLabel: string;
  ledLabel: string;
  onCalibrate: (input: {
    pointA: NormalizedPoint;
    pointB: NormalizedPoint;
    knownLengthMm: number;
    imageWidthPx: number;
    imageHeightPx: number;
    referenceLabel: string;
    targetRegion?: NormalizedRegion;
    materialLabel: string;
    finishLabel: string;
    ledLabel: string;
    generateArtifacts: boolean;
  }) => Promise<void>;
  busy: boolean;
}

export function ScaleCalibrator({
  asset,
  materialLabel,
  finishLabel,
  ledLabel,
  onCalibrate,
  busy,
}: Props) {
  const existing = asset.metadata?.calibration;
  const [pointA, setPointA] = useState<NormalizedPoint>(existing?.pointA ?? { x: 0.2, y: 0.5 });
  const [pointB, setPointB] = useState<NormalizedPoint>(existing?.pointB ?? { x: 0.7, y: 0.5 });
  const [pickMode, setPickMode] = useState<'pointA' | 'pointB' | 'target'>('pointA');
  const [knownValue, setKnownValue] = useState(existing ? String(existing.knownLengthMm) : '2000');
  const [unit, setUnit] = useState<Unit>('mm');
  const [referenceLabel, setReferenceLabel] = useState(
    existing?.referenceLabel ?? 'Door / window frame reference',
  );
  const [targetStart, setTargetStart] = useState<NormalizedPoint | null>(null);
  const [targetRegion, setTargetRegion] = useState<NormalizedRegion | undefined>(
    existing?.targetRegion ?? { x: 0.22, y: 0.18, width: 0.52, height: 0.22 },
  );
  const [naturalSize, setNaturalSize] = useState({
    w: asset.widthPx ?? existing?.imageWidthPx ?? 1920,
    h: asset.heightPx ?? existing?.imageHeightPx ?? 1080,
  });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const knownLengthMm = Math.max(1, (Number(knownValue) || 0) * UNIT_TO_MM[unit]);

  const preview: Partial<ScaleCalibrationResult> = useMemo(() => {
    const dx = (pointB.x - pointA.x) * naturalSize.w;
    const dy = (pointB.y - pointA.y) * naturalSize.h;
    const pixelDistance = Math.hypot(dx, dy);
    if (pixelDistance <= 0.1) return {};
    const pxPerMm = pixelDistance / knownLengthMm;
    const mmPerPx = 1 / pxPerMm;
    return {
      pixelDistance: Math.round(pixelDistance * 100) / 100,
      pxPerMm: Math.round(pxPerMm * 10000) / 10000,
      photoRealWidthMm: Math.round(naturalSize.w * mmPerPx),
      photoRealHeightMm: Math.round(naturalSize.h * mmPerPx),
      targetArtifactMm: targetRegion
        ? {
            widthMm: Math.round(targetRegion.width * naturalSize.w * mmPerPx),
            heightMm: Math.round(targetRegion.height * naturalSize.h * mmPerPx),
            depthMm: 75,
            offsetXMm: Math.round(targetRegion.x * naturalSize.w * mmPerPx),
            offsetYMm: Math.round(targetRegion.y * naturalSize.h * mmPerPx),
          }
        : undefined,
    };
  }, [pointA, pointB, naturalSize, knownLengthMm, targetRegion]);

  function getNormalizedCoords(e: MouseEvent<SVGSVGElement>): NormalizedPoint {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
  }

  function handleCanvasClick(e: MouseEvent<SVGSVGElement>) {
    const pt = getNormalizedCoords(e);
    if (pickMode === 'pointA') {
      setPointA(pt);
      setPickMode('pointB');
    } else if (pickMode === 'pointB') {
      setPointB(pt);
      setPickMode('target');
    } else {
      if (!targetStart) {
        setTargetStart(pt);
      } else {
        const x = Math.min(targetStart.x, pt.x);
        const y = Math.min(targetStart.y, pt.y);
        const width = Math.max(0.02, Math.abs(pt.x - targetStart.x));
        const height = Math.max(0.02, Math.abs(pt.y - targetStart.y));
        setTargetRegion({ x, y, width, height });
        setTargetStart(null);
      }
    }
  }

  return (
    <div className="calibrator">
      <div className="calibrator-bar">
        <div className="row-wrap">
          <button
            type="button"
            className={pickMode === 'pointA' ? 'btn small-btn' : 'btn ghost small-btn'}
            onClick={() => setPickMode('pointA')}
          >
            Set Point A
          </button>
          <button
            type="button"
            className={pickMode === 'pointB' ? 'btn small-btn' : 'btn ghost small-btn'}
            onClick={() => setPickMode('pointB')}
          >
            Set Point B
          </button>
          <button
            type="button"
            className={pickMode === 'target' ? 'btn small-btn' : 'btn ghost small-btn'}
            onClick={() => {
              setTargetStart(null);
              setPickMode('target');
            }}
          >
            {targetStart ? 'Click opposite corner…' : 'Set Sign Region'}
          </button>
        </div>

        <div className="row-wrap">
          <label className="inline-label">
            Reference length
            <input
              type="number"
              min="1"
              step="any"
              value={knownValue}
              onChange={(e) => setKnownValue(e.target.value)}
              style={{ width: 92 }}
            />
          </label>
          <label className="inline-label">
            Unit
            <select value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
              <option value="mm">mm</option>
              <option value="cm">cm</option>
              <option value="m">m</option>
              <option value="in">in</option>
              <option value="ft">ft</option>
            </select>
          </label>
          <label className="inline-label">
            Feature
            <input
              value={referenceLabel}
              onChange={(e) => setReferenceLabel(e.target.value)}
              style={{ width: 170 }}
            />
          </label>
          <button
            type="button"
            className="btn"
            disabled={busy || !preview.pxPerMm}
            onClick={() =>
              void onCalibrate({
                pointA,
                pointB,
                knownLengthMm,
                imageWidthPx: naturalSize.w,
                imageHeightPx: naturalSize.h,
                referenceLabel,
                targetRegion,
                materialLabel,
                finishLabel,
                ledLabel,
                generateArtifacts: true,
              })
            }
          >
            {busy ? 'Calibrating…' : 'Calibrate & Export 1:1 SVG/DXF'}
          </button>
        </div>
      </div>

      <div className="calibrator-canvas-wrap" ref={containerRef}>
        {asset.signedUrl ? (
          <img
            src={asset.signedUrl}
            alt={asset.filename}
            className="calibrator-img"
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
          />
        ) : (
          <div className="calibrator-placeholder">No preview image URL available</div>
        )}
        <svg
          className="calibrator-overlay"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          onClick={handleCanvasClick}
          role="img"
          aria-label="2-point site photo scale calibrator"
        >
          {targetRegion && (
            <rect
              x={targetRegion.x * 100}
              y={targetRegion.y * 100}
              width={targetRegion.width * 100}
              height={targetRegion.height * 100}
              fill="rgba(76, 208, 138, 0.16)"
              stroke="#4cd08a"
              strokeWidth="0.45"
              strokeDasharray="1.5 1"
            />
          )}
          <line
            x1={pointA.x * 100}
            y1={pointA.y * 100}
            x2={pointB.x * 100}
            y2={pointB.y * 100}
            stroke="#6c8cff"
            strokeWidth="0.6"
          />
          <circle
            cx={pointA.x * 100}
            cy={pointA.y * 100}
            r="1.4"
            fill="#6c8cff"
            stroke="#fff"
            strokeWidth="0.3"
          />
          <circle
            cx={pointB.x * 100}
            cy={pointB.y * 100}
            r="1.4"
            fill="#ffb86c"
            stroke="#fff"
            strokeWidth="0.3"
          />
        </svg>
      </div>

      <div className="calibrator-metrics">
        <span>
          Scale: <strong>{preview.pxPerMm ?? '—'} px/mm</strong> ({preview.pixelDistance ?? '—'} px
          = {Math.round(knownLengthMm)} mm)
        </span>
        <span>
          Elevation:{' '}
          <strong>
            {preview.photoRealWidthMm ?? '—'} × {preview.photoRealHeightMm ?? '—'} mm
          </strong>
        </span>
        {preview.targetArtifactMm && (
          <span>
            Target Sign:{' '}
            <strong>
              {preview.targetArtifactMm.widthMm} × {preview.targetArtifactMm.heightMm} mm
            </strong>
          </span>
        )}
      </div>
    </div>
  );
}
