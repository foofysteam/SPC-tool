import { type ReactNode, useId, useMemo, useRef, useState } from 'react';
import type {
  CadExportDto,
  CadSessionDto,
  SheetExportFormat,
  SheetExportRequest,
  SheetProjection,
  SheetSize,
} from '@spc/shared';
import { useStudioPreference } from '../../lib/use-studio-preference';
import { ShopDxfPreview } from './ShopDxfPreview';
import './output-panels.css';

/** Workspace-owned model context, distinct from an editable drawing title-block mark. */
export interface StudioOutputRevision {
  id?: string;
  label: string;
}

export interface StudioOutputPanelProps {
  canWrite: boolean;
  busy: boolean;
  revision?: StudioOutputRevision;
  /** Callbacks reject on failure so a panel can offer local recovery. */
  onDownloadBinary: (path: string, filename: string) => Promise<void | boolean>;
}

export interface SheetExporterPanelProps extends StudioOutputPanelProps {
  session: CadSessionDto;
  exportsList: CadExportDto[];
  listLoading?: boolean;
  listError?: string;
  onRetryList?: () => void;
  svgPreview: string | null;
  onGenerateSheet: (opts: Partial<SheetExportRequest>) => Promise<void>;
  onPreviewSvg: (exp: CadExportDto) => Promise<void>;
  /** Loads authenticated bytes for a DXF from this drawing history. */
  onLoadDxf?: (row: CadExportDto) => Promise<ArrayBuffer>;
}

const DRAWING_INTENTS = {
  review: {
    label: 'Review drawing',
    description: 'Orthographic views and model dimensions for discussion and markups.',
  },
  permit: {
    label: 'Permit draft',
    description: 'For local and site review; not a permit submittal. Verify the requirements.',
  },
  fabrication: {
    label: 'Fabrication handoff',
    description:
      'Annotated views for shop review. They are not CNC toolpaths or production approval.',
  },
} as const;
type DrawingIntent = keyof typeof DRAWING_INTENTS;

const PAPER_LABELS: Record<SheetSize, string> = {
  A3: 'A3 landscape',
  A2: 'A2 landscape',
  A1: 'A1 landscape',
  ANSI_C: 'ANSI C landscape',
  ANSI_D: 'ANSI D landscape',
};
const PROJECTIONS: Record<SheetProjection, string> = {
  third_angle: 'Third angle',
  first_angle: 'First angle',
};

type ActionState<Key> = { key: Key; phase: 'pending' | 'success' | 'error'; message: string };

export function useOutputAction<Key extends string>() {
  const [state, setState] = useState<ActionState<Key> | null>(null);
  const inFlight = useRef(false);

  async function run(
    key: Key,
    task: () => Promise<void | boolean>,
    messages: { pending: string; success: string; error: string },
  ) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setState({ key, phase: 'pending', message: messages.pending });
    try {
      if ((await task()) === false) {
        setState(null);
        return false;
      }
      setState({ key, phase: 'success', message: messages.success });
      return true;
    } catch {
      setState({ key, phase: 'error', message: messages.error });
      return false;
    } finally {
      inFlight.current = false;
    }
  }

  return {
    state,
    pending: state?.phase === 'pending',
    failed: (key: Key) => state?.phase === 'error' && state.key === key,
    run,
  };
}

export function OutputActionStatus({ state }: { state: ActionState<string> | null }) {
  const isError = state?.phase === 'error';
  return (
    <>
      <div role="status" className="output-status">
        {!isError && state?.message}
      </div>
      {isError && (
        <p role="alert" className="output-alert">
          {state.message}
        </p>
      )}
    </>
  );
}

export function OutputRevision({ revision }: { revision?: StudioOutputRevision }) {
  return (
    <dl className="output-revision">
      <dt>Model context</dt>
      <dd>{revision?.label ?? 'Active CAD model'}</dd>
    </dl>
  );
}

export function SheetExporterPanel(props: SheetExporterPanelProps) {
  return <DrawingPanel key={props.session.id} {...props} />;
}

function DrawingPanel({
  session,
  exportsList,
  listLoading,
  listError,
  onRetryList,
  canWrite,
  busy,
  revision,
  svgPreview,
  onGenerateSheet,
  onPreviewSvg,
  onLoadDxf,
  onDownloadBinary,
}: SheetExporterPanelProps) {
  const purposeGroup = useId();
  const purposeHelp = useId();
  const intentEntries = Object.entries(DRAWING_INTENTS) as [
    DrawingIntent,
    (typeof DRAWING_INTENTS)[DrawingIntent],
  ][];
  const [format, setFormat] = useState<SheetExportFormat>('svg');
  const [projection, setProjection] = useState<SheetProjection>('third_angle');
  const [sheetSize, setSheetSize] = useStudioPreference('paperSize', 'A3');
  const [intent, setIntent] = useState<DrawingIntent>('review');
  const [title, setTitle] = useState(session.name);
  const [clientName, setClientName] = useState('');
  const [drawingRevision, setDrawingRevision] = useState('A');
  const action = useOutputAction<'export'>();
  const dxf = format === 'dxf';

  function generateSheet() {
    // The existing contract has two layouts. Review uses the draft layout;
    // the title preserves its distinct intent in the generated file.
    const { label } = DRAWING_INTENTS[intent];
    return action.run(
      'export',
      () =>
        onGenerateSheet({
          format,
          projection,
          ...(dxf ? {} : { sheetSize }),
          purpose: intent === 'fabrication' ? 'fabrication' : 'permit',
          includeIsometric: !dxf,
          title: `${label} — ${title.trim() || session.name}`.slice(0, 160),
          ...(clientName.trim() ? { clientName: clientName.trim() } : {}),
          revision: drawingRevision.trim() || 'A',
        }),
      {
        pending: 'Exporting drawing…',
        success: 'Drawing exported.',
        error: 'Could not export the drawing. Check exported drawings before retrying.',
      },
    );
  }

  return (
    <div className="output-panel">
      <section className="output-card">
        <header className="output-heading">
          <p className="output-kicker">Drawing desk</p>
          <h3>2D drawings</h3>
          <p>Export front, top and side views from this saved model.</p>
          <OutputRevision revision={revision} />
        </header>
        {canWrite ? (
          <form
            className="output-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) void generateSheet();
            }}
          >
            <fieldset className="output-fields" disabled={busy || action.pending}>
              <fieldset className="output-intents" aria-describedby={purposeHelp}>
                <legend>Drawing purpose</legend>
                <div className="output-intent-options">
                  {intentEntries.map(([id, { label }]) => (
                    <label className="output-choice" key={id}>
                      <input
                        type="radio"
                        name={purposeGroup}
                        checked={intent === id}
                        onChange={() => setIntent(id)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="output-note" id={purposeHelp}>
                {DRAWING_INTENTS[intent].description}
              </p>
              <div className="output-grid">
                <label>
                  Format
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as SheetExportFormat)}
                  >
                    <option value="svg">SVG · vector drawing</option>
                    <option value="pdf">PDF · printable sheet</option>
                    <option value="dxf">DXF · CAD model space</option>
                  </select>
                </label>
                <label>
                  Projection
                  <select
                    value={projection}
                    onChange={(e) => setProjection(e.target.value as SheetProjection)}
                  >
                    {Object.entries(PROJECTIONS).map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {!dxf && (
                  <label>
                    Paper size
                    <select
                      value={sheetSize}
                      onChange={(e) => setSheetSize(e.target.value as SheetSize)}
                    >
                      {Object.entries(PAPER_LABELS).map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <details className="output-title-block">
                <summary>Title block details</summary>
                <div className="output-grid">
                  <label className="output-full-field">
                    Drawing title
                    <input
                      value={title}
                      maxLength={130}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </label>
                  <label>
                    Client (optional)
                    <input
                      value={clientName}
                      maxLength={160}
                      onChange={(e) => setClientName(e.target.value)}
                    />
                  </label>
                  <label>
                    Title block revision
                    <input
                      value={drawingRevision}
                      maxLength={16}
                      onChange={(e) => setDrawingRevision(e.target.value)}
                    />
                  </label>
                </div>
                <p className="output-note">
                  The title block mark does not change the model revision.
                </p>
              </details>
              <dl className="output-spec">
                <div>
                  <dt>Format</dt>
                  <dd>{format.toUpperCase()}</dd>
                </div>
                <div>
                  <dt>Units</dt>
                  <dd>Millimetres (mm)</dd>
                </div>
                <div>
                  <dt>Scale</dt>
                  <dd>{dxf ? '1:1 model space' : 'Fit to paper'}</dd>
                </div>
              </dl>
              <button type="submit" className="output-button output-primary">
                {action.failed('export') ? 'Retry export' : 'Generate 2D Sheet'}
              </button>
            </fieldset>
            <OutputActionStatus state={action.state} />
          </form>
        ) : (
          <p className="output-note">You can preview and download drawings shared here.</p>
        )}
      </section>

      <div className="output-results">
        {svgPreview && <DrawingPreview key={svgPreview} svg={svgPreview} />}
        <section className="output-card" aria-label="Exported drawings">
          <div className="output-section-label">
            <h3>Exported drawings</h3>
            {!listLoading && !listError && (
              <span className="output-chip">{exportsList.length}</span>
            )}
          </div>
          {listLoading ? (
            <p role="status" className="output-empty">
              Loading drawings for this revision…
            </p>
          ) : listError ? (
            <>
              <p role="alert" className="output-alert">
                {listError}
              </p>
              <button type="button" className="output-button output-retry" onClick={onRetryList}>
                Retry drawings
              </button>
            </>
          ) : exportsList.length === 0 ? (
            <div className="output-empty">
              <strong>No drawings exported yet.</strong>
              <p>
                {canWrite
                  ? 'Choose a drawing purpose and format to create the first export for this revision.'
                  : 'Drawings will appear here when a designer exports one for this revision.'}
              </p>
            </div>
          ) : (
            <DrawingHistory
              key={session.revisionId}
              exportsList={exportsList}
              onPreviewSvg={onPreviewSvg}
              onLoadDxf={onLoadDxf}
              onDownloadBinary={onDownloadBinary}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function DrawingPreview({ svg }: { svg: string }) {
  const [broken, setBroken] = useState(false);
  const { src, text } = useMemo(() => {
    const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
    return {
      // An SVG in an img is inert; never attach response markup to the live DOM.
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
      text: Array.from(document.querySelectorAll('text'), (node) => node.textContent?.trim())
        .filter(Boolean)
        .slice(0, 100),
    };
  }, [svg]);
  return (
    <section className="output-card">
      <div className="output-section-label">
        <h3>Drawing preview</h3>
        <span className="output-chip">SVG</span>
      </div>
      {broken ? (
        <p role="alert" className="output-alert">
          Could not display the drawing. Open it again from exported drawings or download the file.
        </p>
      ) : (
        <>
          <img
            className="output-image"
            src={src}
            alt="SVG drawing preview"
            onError={() => setBroken(true)}
          />
          {text.length > 0 && (
            <details className="output-title-block">
              <summary>Drawing text</summary>
              <ul>
                {text.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

function DrawingHistory({
  exportsList,
  onPreviewSvg,
  onLoadDxf,
  onDownloadBinary,
}: Pick<
  SheetExporterPanelProps,
  'exportsList' | 'onPreviewSvg' | 'onLoadDxf' | 'onDownloadBinary'
>) {
  const [openDxf, setOpenDxf] = useState<string | null>(null);
  return (
    <ul className="output-list">
      {exportsList.map((exp) => {
        const loader = exp.format === 'dxf' ? onLoadDxf : undefined;
        return (
          <DrawingRow
            key={exp.id}
            exp={exp}
            onPreviewSvg={onPreviewSvg}
            onDownloadBinary={onDownloadBinary}
            onToggleDxf={loader ? () => setOpenDxf(openDxf === exp.id ? null : exp.id) : undefined}
            dxfPreview={
              loader && openDxf === exp.id ? <ShopDxfPreview row={exp} loadBytes={loader} /> : null
            }
          />
        );
      })}
    </ul>
  );
}

function DrawingRow({
  exp,
  onPreviewSvg,
  onDownloadBinary,
  onToggleDxf,
  dxfPreview,
}: Pick<SheetExporterPanelProps, 'onPreviewSvg' | 'onDownloadBinary'> & {
  exp: CadExportDto;
  onToggleDxf?: () => void;
  dxfPreview?: ReactNode;
}) {
  const action = useOutputAction<'preview' | 'download'>();
  const previewId = useId();
  const dxfLabel = dxfPreview ? 'Close DXF preview' : 'Preview DXF';
  const previewLabel = action.failed('preview') ? 'Retry preview' : 'Preview';
  const downloadLabel = action.failed('download') ? 'Retry download' : 'Download';
  return (
    <li className="output-row">
      <div className="output-row-heading">
        <strong>{exp.filename}</strong>
        <span className="output-chip">{exp.format.toUpperCase()}</span>
      </div>
      <p className="output-meta">
        {exp.format === 'dxf' ? '1:1 model space' : PAPER_LABELS[exp.sheetSize]} · mm ·{' '}
        {PROJECTIONS[exp.projection]} ·{' '}
        {exp.purpose === 'fabrication' ? 'Fabrication handoff' : 'Draft drawing'}
      </p>
      {exp.drawing && (
        <p className="output-meta">
          {exp.drawing.title} · Title block {exp.drawing.revision} · Scale {exp.drawing.scaleRatio}
        </p>
      )}
      <div className="output-actions">
        {exp.format === 'svg' && (
          <button
            type="button"
            className="output-button"
            disabled={action.pending}
            aria-label={`${previewLabel}${action.failed('preview') ? ' for' : ''} ${exp.filename}`}
            onClick={() =>
              void action.run('preview', () => onPreviewSvg(exp), {
                pending: 'Loading drawing preview…',
                success: 'Drawing preview retrieved.',
                error: 'Could not load the drawing preview. Retry or download the file.',
              })
            }
          >
            {previewLabel}
          </button>
        )}
        {onToggleDxf && (
          <button
            type="button"
            className="output-button"
            aria-label={`${dxfLabel} ${exp.filename}`}
            aria-expanded={!!dxfPreview}
            aria-controls={previewId}
            onClick={onToggleDxf}
          >
            {dxfLabel}
          </button>
        )}
        <button
          type="button"
          className="output-button"
          disabled={action.pending}
          aria-label={`${downloadLabel}${action.failed('download') ? ' for' : ''} ${exp.filename}`}
          onClick={() =>
            void action.run('download', () => onDownloadBinary(exp.downloadUrl, exp.filename), {
              pending: 'Preparing download…',
              success: 'Download requested.',
              error: 'Could not download the drawing. Retry to request the file again.',
            })
          }
        >
          {downloadLabel}
        </button>
      </div>
      <OutputActionStatus state={action.state} />
      {onToggleDxf && (
        <div id={previewId} hidden={!dxfPreview}>
          {dxfPreview}
        </div>
      )}
    </li>
  );
}
