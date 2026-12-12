import { useState } from 'react';
import type { RenderJobDto, RenderJobRequest, RenderPreset } from '@spc/shared';
import {
  OutputActionStatus,
  OutputRevision,
  type StudioOutputPanelProps,
  useOutputAction,
} from './SheetExporterPanel';

export interface RenderQueuePanelProps extends StudioOutputPanelProps {
  renders: RenderJobDto[];
  renderImages: Record<string, string>;
  listLoading?: boolean;
  /** Set by the workspace when automatic polling/reloading fails. */
  pollError?: boolean | string | null;
  /** Refreshes the current scope; reject if status is still unavailable. */
  onRetryPoll?: () => Promise<void>;
  onSubmitRender: (opts: Partial<RenderJobRequest>) => Promise<void>;
  onCancelRender: (jobId: string) => Promise<void>;
  onLoadRenderImage: (job: RenderJobDto) => Promise<void>;
}

const PRESETS: Record<RenderPreset, string> = {
  hero_three_quarter: 'Hero ¾ studio',
  front_ortho: 'Front orthographic',
  detail_closeup: 'Detail close-up',
  wall_backdrop: 'Wall backdrop',
  transparent_png: 'Transparent background',
};
const RESOLUTIONS = {
  preview: { label: 'Preview · 960 × 540', width: 960, height: 540 },
  hd: { label: 'Full HD · 1920 × 1080', width: 1920, height: 1080 },
  '2k': { label: '2K · 2048 × 1152', width: 2048, height: 1152 },
} as const;
const JOB_STATUSES: Record<RenderJobDto['status'], string> = {
  queued: 'Queued',
  running: 'Processing',
  completed: 'Completed',
  cancelled: 'Cancelled',
  failed: 'Failed',
};
const JOB_STAGES: Record<string, string> = {
  importing_scene: 'Preparing scene',
  building_shaders: 'Building materials',
  rendering: 'Rendering samples',
  saving: 'Saving PNG',
};
const SUBMISSION_MESSAGES = {
  pending: 'Submitting render to Cycles…',
  success: 'Render request accepted. See the queue for its status.',
  error: 'Could not confirm submission. Check the queue before submitting again.',
};
const DISCONNECTED = 'Render status is unavailable. Showing the last known job status.';

export function RenderQueuePanel({
  renders,
  renderImages,
  canWrite,
  busy,
  revision,
  listLoading,
  pollError,
  onRetryPoll,
  onSubmitRender,
  onCancelRender,
  onLoadRenderImage,
  onDownloadBinary,
}: RenderQueuePanelProps) {
  const [preset, setPreset] = useState<RenderPreset>('hero_three_quarter');
  const [resolution, setResolution] = useState<keyof typeof RESOLUTIONS>('preview');
  const [samples, setSamples] = useState('24');
  const submit = useOutputAction<'submit'>();
  const refresh = useOutputAction<'refresh'>();

  return (
    <div className="output-panel">
      <section className="output-card">
        <header className="output-heading">
          <p className="output-kicker">Render studio</p>
          <h3>Model renders</h3>
          <p>Queue a Blender Cycles job to create a PNG of this saved model.</p>
          <OutputRevision revision={revision} />
        </header>
        {canWrite ? (
          <form
            className="output-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              const { width, height } = RESOLUTIONS[resolution];
              void submit.run(
                'submit',
                () => onSubmitRender({ preset, width, height, samples: Number(samples) }),
                SUBMISSION_MESSAGES,
              );
            }}
          >
            <fieldset className="output-fields" disabled={busy || submit.pending}>
              <div className="output-grid">
                <label className="output-full-field">
                  Studio preset
                  <select
                    value={preset}
                    onChange={(e) => setPreset(e.target.value as RenderPreset)}
                  >
                    {Object.entries(PRESETS).map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Resolution
                  <select
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value as keyof typeof RESOLUTIONS)}
                  >
                    {Object.entries(RESOLUTIONS).map(([id, { label }]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Samples per pixel
                  <select value={samples} onChange={(e) => setSamples(e.target.value)}>
                    <option value="12">12 · Fast</option>
                    <option value="24">24 · Preview</option>
                    <option value="64">64 · Studio</option>
                    <option value="128">128 · High</option>
                  </select>
                </label>
              </div>
              <button type="submit" className="output-button output-primary">
                {submit.failed('submit') ? 'Retry submission' : 'Render with Cycles'}
              </button>
            </fieldset>
            <OutputActionStatus state={submit.state} />
          </form>
        ) : (
          <p className="output-note">You can preview and download completed renders shared here.</p>
        )}
        <p className="output-note">
          The CAD viewport is an in-app preview. Cycles uses a supported GPU or falls back to CPU;
          the device used isn’t reported.
        </p>
      </section>

      <section className="output-card" aria-label="Render queue">
        <div className="output-section-label">
          <h3>Render queue</h3>
          {!listLoading && !pollError && <span className="output-chip">{renders.length}</span>}
          {onRetryPoll && !pollError && !listLoading && renders.length > 0 && (
            <button
              type="button"
              className="output-button"
              disabled={refresh.pending}
              onClick={refreshStatus}
            >
              Refresh status
            </button>
          )}
        </div>
        {pollError && !refresh.failed('refresh') && (
          <p role="alert" className="output-alert">
            {typeof pollError === 'string' ? pollError : DISCONNECTED}
          </p>
        )}
        {onRetryPoll && (pollError || refresh.failed('refresh')) && (
          <div className="output-actions">
            <button
              type="button"
              className="output-button"
              disabled={refresh.pending}
              onClick={refreshStatus}
            >
              {pollError || refresh.failed('refresh') ? 'Retry status' : 'Refresh status'}
            </button>
          </div>
        )}
        <OutputActionStatus state={refresh.state} />
        {listLoading ? (
          <p role="status" className="output-empty">
            Checking render queue…
          </p>
        ) : renders.length === 0 ? (
          !pollError && (
            <div className="output-empty">
              <strong>No Cycles renders queued yet.</strong>
              <p>
                {canWrite
                  ? 'Pick a studio preset and render a PNG from this revision.'
                  : 'Completed renders will appear here when a designer shares them.'}
              </p>
            </div>
          )
        ) : (
          <ul className="output-list">
            {renders.map((job) => (
              <RenderRow
                key={job.id}
                job={job}
                previewUrl={renderImages[job.id]}
                canWrite={canWrite}
                busy={busy || submit.pending}
                onSubmitRender={onSubmitRender}
                onCancelRender={onCancelRender}
                onLoadRenderImage={onLoadRenderImage}
                onDownloadBinary={onDownloadBinary}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );

  function refreshStatus() {
    if (!onRetryPoll) return;
    void refresh.run('refresh', onRetryPoll, {
      pending: 'Checking render status…',
      success: 'Render status refreshed.',
      error: DISCONNECTED,
    });
  }
}

function RenderRow({
  job,
  previewUrl,
  canWrite,
  busy,
  onSubmitRender,
  onCancelRender,
  onLoadRenderImage,
  onDownloadBinary,
}: Pick<
  RenderQueuePanelProps,
  | 'canWrite'
  | 'busy'
  | 'onSubmitRender'
  | 'onCancelRender'
  | 'onLoadRenderImage'
  | 'onDownloadBinary'
> & { job: RenderJobDto; previewUrl?: string }) {
  const action = useOutputAction<'cancel' | 'retry' | 'preview' | 'download'>();
  const [brokenPreviewUrl, setBrokenPreviewUrl] = useState<string>();
  const previewBroken = !!previewUrl && brokenPreviewUrl === previewUrl;
  const active = job.status === 'queued' || job.status === 'running';
  const imagePath = job.status === 'completed' ? job.imageUrl : null;
  const progress =
    job.status === 'running' && job.stage === 'rendering' && Number.isFinite(job.progressPct)
      ? Math.round(Math.max(0, Math.min(100, job.progressPct)))
      : null;
  const presetLabel = PRESETS[job.preset];

  async function loadPreview() {
    const success = await action.run('preview', () => onLoadRenderImage(job), {
      pending: 'Loading render preview…',
      success: 'Render preview loaded.',
      error: 'Could not load the render preview. Retry or download the PNG.',
    });
    if (success) setBrokenPreviewUrl(undefined);
  }

  return (
    <li className="output-row">
      <div className="output-row-heading">
        <strong>{presetLabel}</strong>
        <div className="output-chips" role="status">
          <span className="output-chip" data-status={job.status}>
            {JOB_STATUSES[job.status]}
          </span>
          {job.cacheHit && <span className="output-chip">Cached</span>}
        </div>
      </div>
      <p className="output-meta">
        {job.width} × {job.height} px · {job.samples} samples/px
      </p>
      {job.status === 'queued' && <p className="output-note">Waiting for the render worker.</p>}
      {job.status === 'running' && (
        <div className="output-progress">
          <p className="output-note">
            {JOB_STAGES[job.stage] ?? 'Worker processing'}
            {progress !== null ? ` · ${progress}%` : ''}
          </p>
          {progress !== null && (
            <progress aria-label={`Render progress: ${presetLabel}`} value={progress} max={100} />
          )}
        </div>
      )}
      {job.status === 'failed' && (
        <p className="output-note">The worker did not finish this render.</p>
      )}
      {job.status === 'completed' && !imagePath && (
        <p className="output-note">PNG unavailable. Refresh the queue to check again.</p>
      )}

      <div className="output-actions">
        {canWrite && active && (
          <button
            type="button"
            className="output-button"
            disabled={action.pending}
            onClick={() =>
              void action.run('cancel', () => onCancelRender(job.id), {
                pending: 'Requesting cancellation…',
                success: 'Cancellation requested.',
                error: 'Could not confirm cancellation. Refresh the queue or try again.',
              })
            }
          >
            {action.failed('cancel') ? 'Retry cancel' : 'Cancel'}
          </button>
        )}
        {canWrite && (job.status === 'failed' || job.status === 'cancelled') && (
          <button
            type="button"
            className="output-button"
            disabled={busy || action.pending}
            onClick={() =>
              void action.run(
                'retry',
                () =>
                  onSubmitRender({
                    preset: job.preset,
                    width: job.width,
                    height: job.height,
                    samples: job.samples,
                  }),
                SUBMISSION_MESSAGES,
              )
            }
          >
            {job.status === 'failed' ? 'Retry render' : 'Render again'}
          </button>
        )}
        {imagePath && (
          <>
            {(!previewUrl || previewBroken || action.failed('preview')) && (
              <button
                type="button"
                className="output-button"
                disabled={action.pending}
                onClick={() => void loadPreview()}
              >
                {previewBroken || action.failed('preview') ? 'Retry preview' : 'Preview PNG'}
              </button>
            )}
            <button
              type="button"
              className="output-button"
              disabled={action.pending}
              onClick={() =>
                void action.run(
                  'download',
                  () =>
                    onDownloadBinary(imagePath, `cycles-${job.preset}-${job.id.slice(0, 6)}.png`),
                  {
                    pending: 'Preparing download…',
                    success: 'Download requested.',
                    error: 'Could not download the render. Retry to request the PNG again.',
                  },
                )
              }
            >
              {action.failed('download') ? 'Retry download' : 'Download PNG'}
            </button>
          </>
        )}
      </div>
      <OutputActionStatus state={action.state} />
      {previewBroken && !action.pending && !action.failed('preview') && (
        <p role="alert" className="output-alert">
          The preview could not be displayed. Retry or download the PNG.
        </p>
      )}
      {imagePath && previewUrl && !previewBroken && (
        <img
          src={previewUrl}
          alt={`Cycles render: ${presetLabel}`}
          className="output-image"
          onError={() => setBrokenPreviewUrl(previewUrl)}
        />
      )}
    </li>
  );
}
