import { useState } from 'react';
import type { RenderJobDto, RenderJobRequest, RenderPreset } from '@spc/shared';

interface RenderQueuePanelProps {
  renders: RenderJobDto[];
  renderImages: Record<string, string>;
  canWrite: boolean;
  busy: boolean;
  onSubmitRender: (opts: Partial<RenderJobRequest>) => Promise<void>;
  onCancelRender: (jobId: string) => Promise<void>;
  onLoadRenderImage: (job: RenderJobDto) => Promise<void>;
  onDownloadBinary: (path: string, filename: string) => Promise<void>;
}

export function RenderQueuePanel({
  renders,
  renderImages,
  canWrite,
  busy,
  onSubmitRender,
  onCancelRender,
  onLoadRenderImage,
  onDownloadBinary,
}: RenderQueuePanelProps) {
  const [preset, setPreset] = useState<RenderPreset>('hero_three_quarter');
  const [resolution, setResolution] = useState<'preview' | 'hd' | '2k'>('preview');
  const [samples, setSamples] = useState('24');

  const handleSubmit = async () => {
    const dims =
      resolution === '2k'
        ? { width: 2048, height: 1152 }
        : resolution === 'hd'
          ? { width: 1920, height: 1080 }
          : { width: 960, height: 540 };
    await onSubmitRender({
      preset,
      ...dims,
      samples: Number(samples) || 24,
    });
  };

  return (
    <div className="studio-stack">
      <section className="studio-card">
        <h3>Headless Blender Cycles Export</h3>
        <div className="grid-2">
          <label>
            Camera / Studio Preset
            <select value={preset} onChange={(e) => setPreset(e.target.value as RenderPreset)}>
              <option value="hero_three_quarter">Hero 3/4 Studio</option>
              <option value="front_ortho">Front Orthographic</option>
              <option value="detail_closeup">Detail Close-up</option>
              <option value="wall_backdrop">Wall Backdrop</option>
              <option value="transparent_png">Transparent PNG</option>
            </select>
          </label>
          <label>
            Resolution
            <select
              value={resolution}
              onChange={(e) => setResolution(e.target.value as 'preview' | 'hd' | '2k')}
            >
              <option value="preview">960 × 540 (Preview)</option>
              <option value="hd">1920 × 1080 (Full HD)</option>
              <option value="2k">2048 × 1152 (2K)</option>
            </select>
          </label>
          <label>
            Raytrace Samples
            <select value={samples} onChange={(e) => setSamples(e.target.value)}>
              <option value="12">12 samples (Fast)</option>
              <option value="24">24 samples (Preview)</option>
              <option value="64">64 samples (Studio)</option>
              <option value="128">128 samples (High)</option>
            </select>
          </label>
        </div>
        {canWrite && (
          <button
            type="button"
            className="btn small-btn"
            disabled={busy}
            onClick={() => void handleSubmit()}
          >
            Render with Cycles
          </button>
        )}
      </section>

      <section className="studio-card">
        <h3>Render Queue ({renders.length})</h3>
        {renders.length === 0 ? (
          <p className="muted small">No Cycles renders queued yet.</p>
        ) : (
          <div className="render-list">
            {renders.map((job) => {
              const previewUrl = renderImages[job.id];
              return (
                <div key={job.id} className="render-item">
                  <div className="row-between">
                    <span>
                      <strong>{job.preset}</strong>{' '}
                      <span className="small muted">
                        {job.width}×{job.height} · {job.samples} spp
                      </span>
                    </span>
                    <span className="row-gap">
                      {job.cacheHit && <span className="badge">Cached</span>}
                      <span className={`badge status-${job.status}`}>{job.status}</span>
                    </span>
                  </div>
                  <div
                    className="progress-track"
                    aria-label={`Render progress ${job.progressPct}%`}
                  >
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.min(100, Math.max(0, job.progressPct))}%` }}
                    />
                  </div>
                  <div className="row-between small muted">
                    <span>
                      {job.stage} · {job.progressPct}%
                    </span>
                    <span className="row-gap">
                      {(job.status === 'queued' || job.status === 'running') && canWrite && (
                        <button
                          type="button"
                          className="btn ghost small-btn"
                          onClick={() => void onCancelRender(job.id)}
                        >
                          Cancel
                        </button>
                      )}
                      {job.status === 'completed' && job.imageUrl && (
                        <>
                          {!previewUrl && (
                            <button
                              type="button"
                              className="btn ghost small-btn"
                              onClick={() => void onLoadRenderImage(job)}
                            >
                              Preview PNG
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn ghost small-btn"
                            onClick={() =>
                              void onDownloadBinary(
                                job.imageUrl!,
                                `cycles-${job.preset}-${job.id.slice(0, 6)}.png`,
                              )
                            }
                          >
                            Download PNG
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {job.error && <p className="error small">{job.error}</p>}
                  {previewUrl && (
                    <img
                      src={previewUrl}
                      alt={`Cycles render ${job.preset}`}
                      className="render-preview-img"
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
