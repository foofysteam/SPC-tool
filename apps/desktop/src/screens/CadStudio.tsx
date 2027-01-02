import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  hasPermission,
  type CadExportDto,
  type CadOp,
  type CadSessionDto,
  type MaterialProfileDto,
  type ProjectDto,
  type RenderJobDto,
  type RenderJobRequest,
  type SampleStepDto,
  type SheetExportRequest,
} from '@spc/shared';
import { MaterialsPanel } from '../components/studio/MaterialsPanel';
import { OpsPanel } from '../components/studio/OpsPanel';
import { PartSpecEditor, PartsSummary } from '../components/studio/PartSpecs';
import { RenderQueuePanel } from '../components/studio/RenderQueuePanel';
import { SheetExporterPanel } from '../components/studio/SheetExporterPanel';
import { StudioFilePicker } from '../components/StudioFilePicker';
import type { CameraPreset } from '../components/Viewport';
import { ViewportBoundary } from '../components/ViewportBoundary';
import { ApiRequestError, cadApi } from '../lib/api';
import { isNativeDesktop, revealLastSavedFile, saveBytes } from '../lib/desktop-files';
import { useStudioPreference } from '../lib/use-studio-preference';
import { useAuth } from '../state/auth';

const Viewport = lazy(() => import('../components/Viewport'));
const PENDING = ['queued', 'running'];
const CAMERAS: [CameraPreset, string][] = [
  ['fit', 'Reset view'],
  ['three_quarter', '3/4'],
  ['front', 'Front'],
  ['top', 'Top'],
  ['side', 'Side'],
];

type Load<T> = { value?: T; loading: boolean; issue?: string };
const LOADING = { loading: true };
type EditorTab = 'edit' | 'specs' | 'materials';

function message(error: unknown, fallback: string) {
  if (error instanceof ApiRequestError) {
    if (error.status === 409) return 'This model revision changed. Reload models and try again.';
    if (error.status === 403 || error.status === 404)
      return 'This item is no longer available. Reload models or contact your studio administrator.';
    if (error.status === 413) return 'That STEP file is too large for this studio.';
    if (error.status === 503 || error.status === 502)
      return 'Compute is unavailable or could not finish this action. Try again, or contact your studio administrator.';
    if (error.status === 400 || error.status === 422) return error.message;
  }
  return fallback;
}

function base64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function CadStudio({
  project,
  view,
  preferredSessionId,
  onOpenCad,
  onOpenOutputs,
}: {
  project: ProjectDto;
  view: 'cad' | 'outputs';
  preferredSessionId?: string;
  onOpenCad: () => void;
  onOpenOutputs: () => void;
}) {
  const role = useAuth((s) => s.user!.role);
  const authed = useAuth((s) => s.authed);
  const canWrite = hasPermission(role, 'cad:write');
  const [sessions, setSessions] = useState<Load<CadSessionDto[]>>(LOADING);
  const [catalog, setCatalog] = useState<Load<SampleStepDto[]>>(LOADING);
  const [selectedId, setSelectedId] = useState<string>();
  const [sample, setSample] = useState('');
  const [mutation, setMutation] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [stale, setStale] = useState(false);
  const [addingModel, setAddingModel] = useState(false);
  const [intakeCompletions, setIntakeCompletions] = useState(0);
  const focusedCompletion = useRef(0);
  const [editor, setEditor] = useState<EditorTab>('edit');
  const [draftPart, setDraftPart] = useState<string>();
  const [savedPart, setSavedPart] = useState<{ revision: string; id: string }>();
  const [attempt, setAttempt] = useState(0);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const appliedPreferredSessionId = useRef<string | undefined>(undefined);
  const active =
    sessions.value?.find((session) => session.id === selectedId) ?? sessions.value?.[0];
  const alive = useRef(false);
  const addModelButton = useRef<HTMLButtonElement>(null);
  const stepChooser = useRef<{ focus: () => void }>(null);

  useEffect(() => {
    if (addingModel && view === 'cad') stepChooser.current?.focus();
  }, [addingModel, view]);

  useLayoutEffect(() => {
    if (focusedCompletion.current === intakeCompletions) return;
    focusedCompletion.current = intakeCompletions;
    if (view === 'cad') addModelButton.current?.focus();
  }, [intakeCompletions, view]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    authed((token) => cadApi.listSessions(token, project.id)).then(
      ({ sessions: items }) => {
        if (!mounted) return;
        setSessions({ value: items, loading: false });
        if (
          preferredSessionId &&
          preferredSessionId !== appliedPreferredSessionId.current &&
          items.some((session) => session.id === preferredSessionId)
        ) {
          appliedPreferredSessionId.current = preferredSessionId;
          setSelectedId(preferredSessionId);
          return;
        }
        setSelectedId((current) =>
          current && items.some((session) => session.id === current) ? current : items[0]?.id,
        );
      },
      (e: unknown) => {
        if (mounted) setSessions({ issue: message(e, 'Models couldn’t load.'), loading: false });
      },
    );
    return () => {
      mounted = false;
    };
  }, [authed, project.id, attempt, preferredSessionId]);

  useEffect(() => {
    if (!canWrite) return;
    let mounted = true;
    authed((token) => cadApi.getSamples(token)).then(
      ({ samples }) => {
        if (mounted) setCatalog({ value: samples, loading: false });
      },
      (e: unknown) => {
        if (mounted)
          setCatalog({ issue: message(e, 'Sample catalog couldn’t load.'), loading: false });
      },
    );
    return () => {
      mounted = false;
    };
  }, [authed, canWrite, catalogAttempt]);

  function reload() {
    setDraftPart(undefined);
    setFailure(undefined);
    setStale(false);
    setSessions(LOADING);
    setAttempt((n) => n + 1);
  }

  async function revise(label: string, action: () => Promise<{ session: CadSessionDto }>) {
    setFailure(undefined);
    setStale(false);
    setMutation(label);
    try {
      const { session } = await action();
      if (!alive.current) return false;
      setDraftPart(undefined);
      const last = session.ops.at(-1);
      if (last?.type === 'part_spec')
        setSavedPart({ revision: session.revisionId, id: last.partId });
      setSessions((prev) => ({
        loading: false,
        value: [session, ...(prev.value ?? []).filter(({ id }) => id !== session.id)],
      }));
      setSelectedId(session.id);
      return true;
    } catch (e) {
      if (alive.current) {
        setStale(e instanceof ApiRequestError && e.status === 409);
        setFailure(message(e, 'Couldn’t save the model. The last saved revision is unchanged.'));
      }
      return false;
    } finally {
      if (alive.current) setMutation(undefined);
    }
  }

  async function upload(file: File) {
    if (mutation) return;
    if (!/\.(step|stp)$/i.test(file.name) || !file.size || file.size > 50 * 1024 * 1024) {
      setFailure('Choose a non-empty .step or .stp file up to 50 MB.');
      return;
    }
    const saved = await revise('Importing and checking STEP…', async () => {
      const stepBase64 = base64(await file.arrayBuffer());
      return authed((token) =>
        cadApi.uploadStepSession(token, project.id, {
          name: file.name.replace(/\.(step|stp)$/i, ''),
          filename: file.name,
          stepBase64,
        }),
      );
    });
    if (saved) finishIntake();
  }

  function finishIntake() {
    setAddingModel(false);
    // Restore focus after React commits the persistent Add model control.
    setIntakeCompletions((count) => count + 1);
  }

  const sampleId = sample || catalog.value?.[0]?.id || '';
  return (
    <>
      {sessions.value && !active && (
        <div className="sc-state sc-state-welcome">
          <strong>No model in this project</strong>
          <p>
            {!canWrite
              ? 'A designer can add a model for your review.'
              : view === 'outputs'
                ? 'Add a STEP model in CAD first, then return here for drawings and renders.'
                : 'Import a STEP file or start with a sample. Your original stays unchanged.'}
          </p>
          {view === 'outputs' && canWrite && (
            <button type="button" className="btn" onClick={onOpenCad}>
              Open CAD workspace
            </button>
          )}
        </div>
      )}
      {canWrite && view === 'cad' && !!sessions.value && (!active || addingModel) && (
        <div className="sc-cad-intake">
          <section className="studio-card">
            <h3>Import a STEP model</h3>
            <StudioFilePicker
              ref={stepChooser}
              label="Choose STEP file"
              hint="STEP or STP · up to 50 MB"
              kind="step"
              accept=".step,.stp"
              disabled={!!mutation || !!draftPart}
              onFile={upload}
            />
          </section>
          <section className="studio-card">
            <h3>Try a sample model</h3>
            {catalog.loading && (
              <p role="status" className="muted small">
                Loading sample catalog…
              </p>
            )}
            {catalog.issue && (
              <>
                <p role="alert" className="error">
                  {catalog.issue}
                </p>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    setCatalog(LOADING);
                    setCatalogAttempt((n) => n + 1);
                  }}
                >
                  Retry catalog
                </button>
              </>
            )}
            {catalog.value && (
              <div className="row-gap">
                <select
                  aria-label="Sample model"
                  value={sampleId}
                  onChange={(e) => setSample(e.target.value)}
                >
                  {catalog.value.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={!!mutation || !!draftPart || !sampleId}
                  onClick={() =>
                    void revise('Building sample STEP…', () =>
                      authed((token) =>
                        cadApi.createSampleSession(token, project.id, { sampleId }),
                      ),
                    ).then((saved) => {
                      if (saved) finishIntake();
                    })
                  }
                >
                  Load sample
                </button>
              </div>
            )}
          </section>
        </div>
      )}
      {mutation && (
        <p className="sc-state" role="status">
          {mutation}
        </p>
      )}
      {failure && (
        <div role="alert" className="sc-state error">
          {failure}{' '}
          {stale && (
            <button type="button" className="btn ghost" onClick={reload}>
              Reload models
            </button>
          )}
        </div>
      )}
      {sessions.loading && (
        <p className="sc-state" role="status">
          Loading saved models…
        </p>
      )}
      {sessions.issue && (
        <div className="sc-state">
          <p role="alert">{sessions.issue}</p>
          <button className="btn" type="button" onClick={reload}>
            Retry models
          </button>
        </div>
      )}
      {active && (
        <div className="sc-revision-bar">
          <label>
            Saved model
            <select
              value={active.id}
              disabled={!!mutation || !!draftPart}
              onChange={(e) => {
                setFailure(undefined);
                setSelectedId(e.target.value);
              }}
            >
              {sessions.value?.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <div className="sc-revision" aria-live="polite">
            <strong>Saved revision</strong>
            <small>
              {active.ops.length} {active.ops.length === 1 ? 'edit' : 'edits'} ·{' '}
              {active.revisionId.slice(0, 8)}
            </small>
            {view === 'outputs' && (
              <small className="sc-output-scope">Showing this revision’s outputs only</small>
            )}
          </div>
          <div className="sc-revision-actions">
            {view === 'cad' && canWrite && (
              <button
                type="button"
                ref={addModelButton}
                className="btn ghost"
                disabled={!!mutation || !!draftPart}
                aria-expanded={addingModel}
                onClick={() => setAddingModel((open) => !open)}
              >
                {addingModel ? 'Hide model intake' : 'Add model'}
              </button>
            )}
            <button
              type="button"
              className="btn ghost"
              disabled={!!mutation || !!draftPart}
              onClick={reload}
            >
              Reload models
            </button>
            {view === 'cad' && (
              <button
                type="button"
                className="btn"
                disabled={!!mutation || !!draftPart}
                onClick={onOpenOutputs}
              >
                Open outputs <span aria-hidden="true">→</span>
              </button>
            )}
          </div>
        </div>
      )}
      {active && (
        <RevisionWorkspace
          key={`${active.id}:${active.revisionId}`}
          session={active}
          initialPart={savedPart?.revision === active.revisionId ? savedPart.id : undefined}
          draftPart={draftPart}
          onDraftPart={setDraftPart}
          onOpenCad={onOpenCad}
          canWrite={canWrite}
          view={view}
          editor={editor}
          onEditorChange={setEditor}
          busy={!!mutation}
          onApply={(ops) =>
            revise(
              ops.at(-1)?.type === 'part_spec'
                ? 'Saving part specifications…'
                : 'Rebuilding and saving model…',
              () =>
                authed((token) =>
                  cadApi.applyOps(token, project.id, active.id, ops, active.revisionId),
                ),
            )
          }
        />
      )}
    </>
  );
}

function RevisionWorkspace({
  session,
  initialPart,
  draftPart,
  onDraftPart,
  onOpenCad,
  view,
  canWrite,
  editor,
  onEditorChange,
  busy,
  onApply,
}: {
  session: CadSessionDto;
  initialPart?: string;
  draftPart?: string;
  onDraftPart: (id?: string) => void;
  onOpenCad: () => void;
  view: 'cad' | 'outputs';
  canWrite: boolean;
  editor: EditorTab;
  onEditorChange: (editor: EditorTab) => void;
  busy: boolean;
  onApply: (ops: CadOp[]) => Promise<boolean>;
}) {
  const authed = useAuth((s) => s.authed);
  const [part, setPart] = useState<string | null>(
    initialPart ?? session.metadata.parts[0]?.partId ?? null,
  );
  const selectedPart =
    session.metadata.parts.find((p) => p.partId === part) ?? session.metadata.parts[0];
  const [face, setFace] = useState<string | null>(null);
  const [camera, setCamera] = useStudioPreference('cameraPreset', 'three_quarter');
  const [cameraTick, setCameraTick] = useState(0);
  const [output, setOutput] = useStudioPreference('panelLayout', 'drawings');
  const [binaryIssue, setBinaryIssue] = useState<string>();
  const [savedFile, setSavedFile] = useState<string>();
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function download(path: string, filename: string) {
    setBinaryIssue(undefined);
    try {
      const data = await authed((token) => cadApi.fetchBinary(path, token));
      if (!alive.current) return false;
      const saved = await saveBytes(filename, data);
      if (saved && alive.current && isNativeDesktop()) setSavedFile(filename);
      return saved;
    } catch (e) {
      throw new Error(message(e, 'Download failed. Please try again.'));
    }
  }
  function selectFace(partId: string | null, faceId: string | null) {
    if (draftPart || busy) return;
    setPart(partId);
    setFace(faceId);
  }
  const tools = {
    session,
    selectedPartId: part,
    selectedFaceId: face,
    canWrite,
    busy,
    onApplyOps: onApply,
  };

  return (
    <>
      {binaryIssue && (
        <p role="alert" className="error">
          {binaryIssue}
        </p>
      )}
      {savedFile && (
        <div className="sc-state sc-mesh-tools">
          <p role="status">Saved {savedFile}</p>
          <button
            type="button"
            className="btn ghost"
            onClick={async () => {
              const opened = await revealLastSavedFile().catch(() => false);
              if (!opened && alive.current)
                setBinaryIssue('Couldn’t show the saved file. Open your chosen folder to find it.');
            }}
          >
            Show saved file
          </button>
        </div>
      )}
      <div hidden={view !== 'cad'}>
        <div className={`sc-cad-grid ${editor === 'specs' ? 'spec-layout' : ''}`}>
          <section className="sc-preview-desk" aria-label="STEP model preview">
            <header className="sc-preview-head">
              <h3>Model preview</h3>
              <span>Interactive · not a render</span>
            </header>
            <nav className="sc-subnav" aria-label="Model camera">
              {CAMERAS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={camera === id}
                  onClick={() => {
                    setCamera(id);
                    setCameraTick((n) => n + 1);
                  }}
                >
                  {label}
                </button>
              ))}
            </nav>
            {view === 'cad' && (
              <ModelPreview
                session={session}
                camera={camera}
                cameraTick={cameraTick}
                part={part}
                face={face}
                onSelect={selectFace}
              />
            )}
            {editor === 'specs' && (
              <PartsSummary
                session={session}
                selected={selectedPart?.partId}
                disabled={!!draftPart || busy}
                onChoose={(id) => selectFace(id, null)}
              />
            )}
          </section>
          <aside className="sc-cad-inspector" aria-label="CAD inspector">
            <nav className="sc-subnav" aria-label="CAD tools">
              <button
                type="button"
                aria-current={editor === 'edit' ? 'page' : undefined}
                disabled={!!draftPart || busy}
                onClick={() => onEditorChange('edit')}
              >
                Edit revision
              </button>
              <button
                type="button"
                aria-current={editor === 'specs' ? 'page' : undefined}
                disabled={busy}
                onClick={() => onEditorChange('specs')}
              >
                Stock &amp; screws
              </button>
              <button
                type="button"
                aria-current={editor === 'materials' ? 'page' : undefined}
                disabled={!!draftPart || busy}
                onClick={() => onEditorChange('materials')}
              >
                Finish
              </button>
            </nav>
            {editor === 'specs' ? (
              selectedPart ? (
                <PartSpecEditor
                  key={selectedPart.partId}
                  session={session}
                  part={selectedPart}
                  onChoose={(id) => selectFace(id, null)}
                  canWrite={canWrite}
                  busy={busy}
                  onApplyOps={onApply}
                  onDirty={(dirty) => onDraftPart(dirty ? selectedPart.partId : undefined)}
                />
              ) : (
                <p role="status">No editable parts found in this model.</p>
              )
            ) : (
              view === 'cad' && (
                <MaterialInventory>
                  {(materials) =>
                    editor === 'edit' ? (
                      <OpsPanel
                        {...tools}
                        materials={materials}
                        verifiedGeometryEdits={session.metadata.contractVersion === 1}
                        onSelectPartFace={selectFace}
                        onDownloadBinary={async (path, filename) => {
                          await download(path, filename).catch((e: Error) =>
                            setBinaryIssue(e.message),
                          );
                        }}
                      />
                    ) : (
                      <MaterialsPanel {...tools} materials={materials} />
                    )
                  }
                </MaterialInventory>
              )
            )}
          </aside>
        </div>
      </div>
      {view === 'outputs' &&
        (draftPart || busy ? (
          <div className="sc-state" role="status">
            <p>
              {busy
                ? 'Saving the model. Outputs will open when the revision is ready.'
                : 'Part specs are unsaved. Save or discard them in CAD before opening outputs.'}
            </p>
            <button className="btn" type="button" onClick={onOpenCad}>
              Return to CAD
            </button>
          </div>
        ) : (
          <>
            <nav className="sc-subnav" aria-label="Output type">
              <button
                type="button"
                aria-current={output === 'drawings' ? 'page' : undefined}
                onClick={() => setOutput('drawings')}
              >
                Drawings
              </button>
              <button
                type="button"
                aria-current={output === 'renders' ? 'page' : undefined}
                onClick={() => setOutput('renders')}
              >
                Renders
              </button>
            </nav>
            <PartsSummary session={session} />
            {output === 'drawings' ? (
              <Drawings session={session} canWrite={canWrite} download={download} />
            ) : (
              <Renders session={session} canWrite={canWrite} download={download} />
            )}
          </>
        ))}
    </>
  );
}

function ModelPreview({
  session,
  camera,
  cameraTick,
  part,
  face,
  onSelect,
}: {
  session: CadSessionDto;
  camera: CameraPreset;
  cameraTick: number;
  part: string | null;
  face: string | null;
  onSelect: (partId: string | null, faceId: string | null) => void;
}) {
  const authed = useAuth((s) => s.authed);
  const [preview, setPreview] = useState<Load<ArrayBuffer>>(LOADING);
  const [retry, setRetry] = useState(0);
  const [viewportReady, setViewportReady] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [measurement, setMeasurement] = useState<number | 'first' | 'miss' | null>(null);
  const [cursor, setCursor] = useState({ x: 0.5, y: 0.5 });
  const [measureTarget, placeTarget] = useState<{ x: number; y: number }>();
  useEffect(() => {
    let mounted = true;
    authed((token) => cadApi.fetchBinary(session.glbUrl, token)).then(
      (value) => {
        if (mounted) setPreview({ value, loading: false });
      },
      (e: unknown) => {
        if (mounted)
          setPreview({ issue: message(e, 'The model preview couldn’t load.'), loading: false });
      },
    );
    return () => {
      mounted = false;
    };
  }, [authed, session.glbUrl, retry]);
  return (
    <>
      {viewportReady && (
        <div className="sc-mesh-tools">
          <button
            type="button"
            className="btn ghost"
            aria-pressed={measuring}
            onClick={() => {
              setMeasuring(!measuring);
              setMeasurement(null);
              setCursor({ x: 0.5, y: 0.5 });
              placeTarget(undefined);
            }}
          >
            Measure mesh
          </button>
          <p role="status">
            {!measuring
              ? 'Point-to-point preview · use solid dimensions for shop work.'
              : measurement === null
                ? 'Select two points on the model. For keyboard placement, Tab to the crosshair.'
                : measurement === 'first'
                  ? 'First point set. Select the second point.'
                  : measurement === 'miss'
                    ? 'Crosshair missed the model. Move it onto a surface and try again.'
                    : `Mesh preview: ${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(measurement)} mm. Select a point to start again.`}
          </p>
        </div>
      )}
      <div className="sc-model-stage">
        {preview.loading && (
          <p role="status" className="sc-state">
            Loading model preview…
          </p>
        )}
        {preview.issue && (
          <div className="sc-state">
            <p role="alert">{preview.issue}</p>
            <button
              className="btn"
              type="button"
              onClick={() => {
                setPreview(LOADING);
                setRetry((n) => n + 1);
              }}
            >
              Retry preview
            </button>
          </div>
        )}
        {preview.value && (
          <ViewportBoundary
            fallback={
              <p role="alert" className="sc-state">
                This device could not display the 3D preview. Use the inspector to review dimensions
                and select faces.
              </p>
            }
          >
            <Suspense
              fallback={
                <p role="status" className="sc-state">
                  Preparing 3D viewport…
                </p>
              }
            >
              <Viewport
                glbBytes={preview.value}
                selectedPartId={part}
                selectedFaceId={face}
                cameraPreset={camera}
                presetTrigger={cameraTick}
                onSelectPartFace={onSelect}
                measuring={measuring}
                measureTarget={measureTarget}
                onMeasure={setMeasurement}
                onReady={setViewportReady}
              />
            </Suspense>
          </ViewportBoundary>
        )}
        {viewportReady && measuring && (
          <button
            type="button"
            className="sc-mesh-crosshair"
            aria-label="Place mesh point. Use arrow keys to move the crosshair."
            style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}
            onKeyDown={(e) => {
              const moves = {
                ArrowLeft: [-1, 0],
                ArrowRight: [1, 0],
                ArrowUp: [0, -1],
                ArrowDown: [0, 1],
              };
              const delta = moves[e.key as keyof typeof moves];
              if (!delta) return;
              e.preventDefault();
              const step = e.shiftKey ? 0.08 : 0.02;
              const clamp = (value: number) => Math.min(0.98, Math.max(0.02, value));
              setCursor(({ x, y }) => ({
                x: clamp(x + delta[0]! * step),
                y: clamp(y + delta[1]! * step),
              }));
            }}
            onClick={() => placeTarget({ ...cursor })}
          >
            <span aria-hidden="true">+</span>
          </button>
        )}
        {viewportReady && (
          <span className="sc-stage-label">Interactive model · visual preview</span>
        )}
      </div>
    </>
  );
}

function MaterialInventory({
  children,
}: {
  children: (materials: MaterialProfileDto[]) => React.ReactNode;
}) {
  const authed = useAuth((s) => s.authed);
  const [list, setList] = useState<Load<MaterialProfileDto[]>>(LOADING);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let mounted = true;
    authed((token) => cadApi.getMaterials(token)).then(
      ({ materials }) => {
        if (mounted) setList({ value: materials, loading: false });
      },
      (e: unknown) => {
        if (mounted) setList({ issue: message(e, 'Materials couldn’t load.'), loading: false });
      },
    );
    return () => {
      mounted = false;
    };
  }, [authed, retry]);
  return (
    <>
      {list.loading && (
        <p role="status" className="sc-state">
          Loading material profiles…
        </p>
      )}
      {list.issue && (
        <div className="sc-state">
          <p role="alert">{list.issue}</p>
          <button
            className="btn ghost"
            type="button"
            onClick={() => {
              setList(LOADING);
              setRetry((n) => n + 1);
            }}
          >
            Retry materials
          </button>
        </div>
      )}
      {children(list.value ?? [])}
    </>
  );
}

type OutputProps = {
  session: CadSessionDto;
  canWrite: boolean;
  download: (path: string, filename: string) => Promise<boolean>;
};

function Drawings({ session, canWrite, download }: OutputProps) {
  const authed = useAuth((s) => s.authed);
  const loadDxf = useCallback(
    (exp: CadExportDto) => authed((token) => cadApi.fetchBinary(exp.downloadUrl, token)),
    [authed],
  );
  const [list, setList] = useState<Load<CadExportDto[]>>(LOADING);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string>();
  const previewRequest = useRef({ current: 0 });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let mounted = true;
    const previewSequence = previewRequest.current;
    authed((token) =>
      cadApi.listSheets(token, session.projectId, session.id, session.revisionId),
    ).then(
      ({ exports }) => {
        if (mounted) setList({ value: exports, loading: false });
      },
      (e: unknown) => {
        if (mounted)
          setList({ issue: message(e, 'Saved drawings couldn’t load.'), loading: false });
      },
    );
    return () => {
      mounted = false;
      previewSequence.current++;
    };
  }, [authed, session.projectId, session.id, session.revisionId, attempt]);

  async function show(exp: CadExportDto) {
    const sequence = previewRequest.current;
    const request = ++sequence.current;
    setPreview(null);
    setIssue(undefined);
    try {
      const bytes = await authed((token) => cadApi.fetchBinary(exp.downloadUrl, token));
      if (request === sequence.current) setPreview(new TextDecoder().decode(bytes));
    } catch (e) {
      throw new Error(message(e, 'Drawing preview failed. Select Preview to try again.'));
    }
  }
  async function create(opts: Partial<SheetExportRequest>) {
    setBusy(true);
    setIssue(undefined);
    setPreview(null);
    try {
      const result = await authed((token) =>
        cadApi.exportSheet(token, session.projectId, session.id, {
          ...opts,
          expectedRevision: session.revisionId,
        }),
      );
      setList((prev) => ({ loading: false, value: [result.export, ...(prev.value ?? [])] }));
      if (result.export.format === 'svg') {
        await show(result.export).catch((e: Error) => setIssue(e.message));
      }
    } catch (e) {
      throw new Error(
        message(e, 'Couldn’t generate this drawing. Check the settings and try again.'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {issue && (
        <p className="error" role="alert">
          {issue}
        </p>
      )}
      <SheetExporterPanel
        session={session}
        revision={{
          id: session.revisionId,
          label: `${session.name} · ${session.revisionId.slice(0, 8)}`,
        }}
        exportsList={list.value ?? []}
        canWrite={canWrite}
        busy={busy || list.loading || !!list.issue}
        listLoading={list.loading}
        listError={list.issue}
        onRetryList={() => {
          setList(LOADING);
          setAttempt((n) => n + 1);
        }}
        svgPreview={preview}
        onGenerateSheet={create}
        onPreviewSvg={show}
        onLoadDxf={loadDxf}
        onDownloadBinary={download}
      />
    </>
  );
}

function Renders({ session, canWrite, download }: OutputProps) {
  const authed = useAuth((s) => s.authed);
  const [jobs, setJobs] = useState<Load<RenderJobDto[]>>(LOADING);
  const [pollIssue, setPollIssue] = useState<string>();
  const [images, setImages] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const resources = useRef(new Map<string, string>());
  const active = useRef(false);
  const request = useRef(0);
  const refreshing = useRef(false);
  const { projectId, id, revisionId } = session;
  const pending = jobs.value?.some(({ status }) => PENDING.includes(status)) ?? false;
  useEffect(() => {
    active.current = true;
    const urls = resources.current;
    return () => {
      active.current = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const call = ++request.current;
    authed((token) => cadApi.listRenders(token, projectId, id, revisionId)).then(
      ({ renders }) => {
        if (!cancelled && call === request.current) setJobs({ value: renders, loading: false });
      },
      (e: unknown) => {
        if (!cancelled && call === request.current)
          setJobs({ issue: message(e, 'Saved renders couldn’t load.'), loading: false });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [authed, projectId, id, revisionId]);
  useEffect(() => {
    if (!pending || pollIssue || busy) return;
    let stopped = false;
    let timer: number;
    async function poll() {
      if (refreshing.current) {
        if (!stopped) timer = window.setTimeout(() => void poll(), 1500);
        return;
      }
      const call = ++request.current;
      try {
        const { renders } = await authed((token) =>
          cadApi.listRenders(token, projectId, id, revisionId),
        );
        if (!stopped && call === request.current) setJobs({ value: renders, loading: false });
        if (!stopped) timer = window.setTimeout(() => void poll(), 1500);
      } catch {
        if (!stopped && call === request.current)
          setPollIssue('Lost contact with the render queue. Your jobs may still be running.');
      }
    }
    timer = window.setTimeout(() => void poll(), 1500);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [authed, projectId, id, revisionId, pending, pollIssue, busy]);

  async function loadImage(job: RenderJobDto) {
    if (!job.imageUrl) return;
    try {
      const bytes = await authed((token) => cadApi.fetchBinary(job.imageUrl!, token));
      if (!active.current) return;
      const prior = resources.current.get(job.id);
      if (prior) URL.revokeObjectURL(prior);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      resources.current.set(job.id, url);
      setImages((current) => ({ ...current, [job.id]: url }));
    } catch (e) {
      throw new Error(message(e, 'PNG preview failed. Select Preview PNG to try again.'));
    }
  }
  async function mutate(label: string, action: () => Promise<{ render: RenderJobDto }>) {
    ++request.current;
    setBusy(true);
    try {
      const { render } = await action();
      if (active.current) {
        setJobs((prev) => ({
          loading: false,
          value: [render, ...(prev.value ?? []).filter((job) => job.id !== render.id)],
        }));
      }
    } catch (e) {
      throw new Error(message(e, label));
    } finally {
      if (active.current) setBusy(false);
    }
  }
  async function refreshQueue() {
    refreshing.current = true;
    setBusy(true);
    const call = ++request.current;
    try {
      const { renders } = await authed((token) =>
        cadApi.listRenders(token, projectId, id, revisionId),
      );
      if (active.current && call === request.current) {
        setJobs({ value: renders, loading: false });
        setPollIssue(undefined);
      }
    } catch (e) {
      if (active.current && call === request.current)
        setPollIssue('Could not reconnect to the render queue.');
      throw e;
    } finally {
      refreshing.current = false;
      if (active.current) setBusy(false);
    }
  }
  return (
    <RenderQueuePanel
      revision={{ id: revisionId, label: `${session.name} · ${revisionId.slice(0, 8)}` }}
      renders={jobs.value ?? []}
      renderImages={images}
      canWrite={canWrite}
      busy={busy || jobs.loading || !!jobs.issue || !!pollIssue}
      listLoading={jobs.loading}
      pollError={jobs.issue ?? pollIssue}
      onRetryPoll={refreshQueue}
      onSubmitRender={(opts: Partial<RenderJobRequest>) =>
        mutate('Couldn’t queue a Cycles render. Try again.', () =>
          authed((token) =>
            cadApi.submitRender(token, projectId, id, { ...opts, expectedRevision: revisionId }),
          ),
        )
      }
      onCancelRender={(jobId) =>
        mutate('Couldn’t cancel this job. Refresh the queue and try again.', () =>
          authed((token) => cadApi.cancelRenderJob(token, projectId, id, jobId)),
        )
      }
      onLoadRenderImage={loadImage}
      onDownloadBinary={download}
    />
  );
}
