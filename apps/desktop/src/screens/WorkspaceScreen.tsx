import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type ReactNode,
} from 'react';
import {
  filterCompatibleOptions,
  hasPermission,
  type AssetDto,
  type AssetKind,
  type CadExportDto,
  type CadOp,
  type CadSessionDto,
  type ConceptDto,
  type DfmReport,
  type KbCatalogData,
  type MaterialProfileDto,
  type ModelProviderInfo,
  type ProjectDto,
  type RenderJobDto,
  type RenderJobRequest,
  type SampleStepDto,
  type SheetExportRequest,
  type ShopProcessId,
} from '@spc/shared';
import {
  ApiRequestError,
  assetsApi,
  cadApi,
  conceptsApi,
  dfmApi,
  kbApi,
  modelsApi,
  projectsApi,
} from '../lib/api';
import { useAuth } from '../state/auth';
import { PdfIngestPanel } from '../components/PdfIngestPanel';
import { ScaleCalibrator } from '../components/ScaleCalibrator';
import { ViewportBoundary } from '../components/ViewportBoundary';

import type { CameraPreset } from '../components/Viewport';
import { OpsPanel } from '../components/studio/OpsPanel';
import { MaterialsPanel } from '../components/studio/MaterialsPanel';
import { SheetExporterPanel } from '../components/studio/SheetExporterPanel';
import { RenderQueuePanel } from '../components/studio/RenderQueuePanel';

const Viewport = lazy(() => import('../components/Viewport'));

export type WorkspaceMode = 'concepts' | 'cad';

export interface WorkspaceViewProps {
  project: ProjectDto | null;
  projectNavigation?: ReactNode;
}

export function WorkspaceScreen() {
  const user = useAuth((s) => s.user)!;
  const authed = useAuth((s) => s.authed);
  const logout = useAuth((s) => s.logout);
  const [mode, setMode] = useState<WorkspaceMode>('concepts');
  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    authed((token) => projectsApi.list(token))
      .then(({ projects }) => {
        if (active) setProjects(projects);
      })
      .catch((e: unknown) => {
        if (active) {
          setProjectError(e instanceof Error ? e.message : 'Failed to load projects');
        }
      });
    return () => {
      active = false;
    };
  }, [authed]);

  const project = projects?.find((p) => p.id === selectedProjectId) ?? projects?.[0] ?? null;
  const projectNavigation = (
    <div>
      <h2>Projects</h2>
      {projectError ? (
        <p className="error small" role="alert">
          {projectError}
        </p>
      ) : !projects ? (
        <p className="muted small">Loading projects…</p>
      ) : projects.length === 0 ? (
        <p className="muted small">No projects assigned yet.</p>
      ) : (
        <ul>
          {projects.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className={p.id === project?.id ? 'item active' : 'item'}
                aria-current={p.id === project?.id ? 'true' : undefined}
                onClick={() => setSelectedProjectId(p.id)}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  const workspaceClass =
    mode === 'concepts'
      ? `concepts-workspace${project ? ' has-project' : ''}`
      : `cad-workspace${project ? ' with-studio' : ''}`;

  return (
    <div className={`workspace ${workspaceClass}`}>
      <header className="topbar">
        <strong>SpaceCrafter Studio</strong>
        {project && <span className="muted small">/ {project.name}</span>}
        <div className="workspace-modes" role="group" aria-label="Workspace mode">
          <button
            type="button"
            className="btn ghost"
            aria-pressed={mode === 'concepts'}
            onClick={() => setMode('concepts')}
          >
            Concepts
          </button>
          <button
            type="button"
            className="btn ghost"
            aria-pressed={mode === 'cad'}
            onClick={() => setMode('cad')}
          >
            CAD
          </button>
        </div>
        <span className="spacer" />
        <span className="muted">
          {user.name} <span className="badge">{user.role}</span>
        </span>
        <button className="btn ghost" onClick={() => void logout()}>
          Sign out
        </button>
      </header>
      {mode === 'concepts' ? (
        <ConceptWorkspaceView
          key={project?.id}
          project={project}
          projectNavigation={projectNavigation}
        />
      ) : (
        <CadWorkspaceView
          key={project?.id}
          project={project}
          projectNavigation={projectNavigation}
        />
      )}
    </div>
  );
}

type CenterTab = 'concepts' | 'viewport' | 'calibrator' | 'pdf';

const PROCESS_LABELS: { id: ShopProcessId; label: string }[] = [
  { id: 'cnc_router', label: 'CNC Router' },
  { id: 'laser_co2', label: 'CO2 Laser' },
  { id: 'laser_fiber', label: 'Fiber Laser' },
  { id: 'channel_bender', label: 'Channel Bender' },
  { id: 'welding', label: 'Al / Hand Welding' },
  { id: 'paint_shop', label: 'Paint / Powder' },
  { id: 'general_fab', label: 'LED / Assembly' },
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.includes(',') ? (result.split(',').pop() ?? '') : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function ConceptWorkspaceView({ project, projectNavigation }: WorkspaceViewProps) {
  const role = useAuth((s) => s.user?.role);
  const projectId = project?.id;
  const authed = useAuth((s) => s.authed);
  const [kb, setKb] = useState<KbCatalogData | null>(null);
  const [providers, setProviders] = useState<ModelProviderInfo[]>([]);
  const [assets, setAssets] = useState<AssetDto[]>([]);
  const [concepts, setConcepts] = useState<ConceptDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [missingKeyWarning, setMissingKeyWarning] = useState<{
    message: string;
    missingKeys: string[];
  } | null>(null);

  const [centerTab, setCenterTab] = useState<CenterTab>('concepts');
  const [activeSitePhotoId, setActiveSitePhotoId] = useState<string | null>(null);
  const [activePdfId, setActivePdfId] = useState<string | null>(null);
  const [selectedLogoIds, setSelectedLogoIds] = useState<string[]>([]);
  const [selectedStyleIds, setSelectedStyleIds] = useState<string[]>([]);
  const [selectedPdfPages, setSelectedPdfPages] = useState<number[]>([1]);

  // Design & DFM spec controls
  const [archetypeId, setArchetypeId] = useState('halo_channel_letter');
  const [environment, setEnvironment] = useState<'indoor' | 'outdoor'>('outdoor');
  const [materialId, setMaterialId] = useState('ss-304');
  const [thicknessMm, setThicknessMm] = useState(1.5);
  const [finishId, setFinishId] = useState('brushed-metal');
  const [ledModuleId, setLedModuleId] = useState<string>('led-4000k');
  const [widthMm, setWidthMm] = useState(1800);
  const [heightMm, setHeightMm] = useState(450);
  const [depthMm, setDepthMm] = useState(50);
  const [processIds, setProcessIds] = useState<ShopProcessId[]>([
    'laser_fiber',
    'channel_bender',
    'welding',
    'paint_shop',
    'general_fab',
  ]);
  const [allowSeamSplit, setAllowSeamSplit] = useState(true);
  const [dfmReport, setDfmReport] = useState<DfmReport | null>(null);

  // Concept generation controls
  const [prompt, setPrompt] = useState(
    'Architectural storefront halo-lit wordmark mounted centered above main entrance',
  );
  const [preferredProvider, setPreferredProvider] = useState<'auto' | 'gemini' | 'openai'>('auto');
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '4:3' | '1:1'>('16:9');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    authed((token) => kbApi.get(token))
      .then(({ kb }) => setKb(kb.catalog))
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : 'Failed to load shop knowledge base'),
      );

    if (role !== 'client') {
      authed((token) => modelsApi.status(token))
        .then(({ providers }) => setProviders(providers))
        .catch(() => {
          // Model provider status is optional.
        });
    }
  }, [authed, role]);

  const loadProjectData = useCallback(async () => {
    if (!projectId) return;
    try {
      const [aRes, cRes] = await authed((token) =>
        Promise.all([assetsApi.list(token, projectId), conceptsApi.list(token, projectId)]),
      );
      setAssets(aRes.assets);
      setConcepts(cRes.concepts);
      const site = aRes.assets.find((a) => a.kind === 'site_photo');
      setActiveSitePhotoId((prev) =>
        prev && aRes.assets.some((a) => a.id === prev) ? prev : (site?.id ?? null),
      );
      const pdf = aRes.assets.find((a) => a.kind === 'brand_pdf');
      setActivePdfId((prev) =>
        prev && aRes.assets.some((a) => a.id === prev) ? prev : (pdf?.id ?? null),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load project assets');
    }
  }, [authed, projectId]);

  useEffect(() => {
    void loadProjectData();
  }, [loadProjectData]);

  // Preventatively filter materials/finishes/LEDs by indoor/outdoor & archetype
  const compatible = useMemo(() => {
    if (!kb) return null;
    return filterCompatibleOptions(kb, archetypeId, environment);
  }, [kb, environment, archetypeId]);

  useEffect(() => {
    if (!compatible) return;
    if (!compatible.materials.some((m) => m.id === materialId) && compatible.materials[0]) {
      setMaterialId(compatible.materials[0].id);
      setThicknessMm(compatible.materials[0].thicknessesMm[0] ?? 3);
    }
    if (!compatible.finishes.some((f) => f.id === finishId) && compatible.finishes[0]) {
      setFinishId(compatible.finishes[0].id);
    }
  }, [compatible, materialId, finishId]);

  const activeSitePhoto = assets.find((a) => a.id === activeSitePhotoId) ?? null;
  const activePdf = assets.find((a) => a.id === activePdfId) ?? null;
  const selectedMaterial = kb?.materials.find((m) => m.id === materialId);
  const selectedFinish = kb?.finishes.find((f) => f.id === finishId);
  const selectedLed = kb?.ledModules.find((l) => l.id === ledModuleId);

  async function handleUpload(kind: AssetKind, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !projectId) return;
    setError(null);
    setBusyAction(`upload-${kind}`);
    try {
      const dataBase64 = await fileToBase64(file);
      const res = await authed((token) =>
        assetsApi.uploadDirect(token, projectId, {
          kind,
          filename: file.name,
          mimeType: file.type || (kind === 'brand_pdf' ? 'application/pdf' : 'image/png'),
          dataBase64,
        }),
      );
      await loadProjectData();
      if (kind === 'site_photo') {
        setActiveSitePhotoId(res.asset.id);
        setCenterTab('calibrator');
      } else if (kind === 'brand_pdf') {
        setActivePdfId(res.asset.id);
        setCenterTab('pdf');
      } else if (kind === 'brand_logo') {
        setSelectedLogoIds((prev) => [...prev, res.asset.id]);
      } else if (kind === 'style_ref') {
        setSelectedStyleIds((prev) => [...prev, res.asset.id]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCalibrate(input: Parameters<typeof assetsApi.calibrate>[3]) {
    if (!projectId || !activeSitePhoto) return;
    setError(null);
    setBusyAction('calibrate');
    try {
      const res = await authed((token) =>
        assetsApi.calibrate(token, projectId, activeSitePhoto.id, input),
      );
      if (res.calibration.targetArtifactMm) {
        setWidthMm(res.calibration.targetArtifactMm.widthMm);
        setHeightMm(res.calibration.targetArtifactMm.heightMm);
      }
      await loadProjectData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Calibration failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleIngestPdf(assetId: string, pages?: number[]) {
    if (!projectId) return;
    setError(null);
    setBusyAction('ingest-pdf');
    try {
      const res = await authed((token) =>
        assetsApi.ingestPdf(token, projectId, assetId, {
          selectedPages: pages,
          synthesizeBrief: true,
        }),
      );
      setSelectedPdfPages(res.pdf.selectedPages);
      await loadProjectData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF ingestion failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleValidateDfm() {
    if (!projectId) return;
    setError(null);
    setBusyAction('dfm');
    try {
      const res = await authed((token) =>
        dfmApi.validate(token, projectId, {
          archetypeId,
          environment,
          dimensionsMm: { width: widthMm, height: heightMm, depth: depthMm },
          materialId,
          thicknessMm,
          finishId,
          processIds,
          ledModuleId: ledModuleId || undefined,
          allowSeamSplit,
          includeAiRemediation: true,
        }),
      );
      setDfmReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'DFM validation failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerate(compileOnly: boolean) {
    if (!projectId) return;
    setError(null);
    setMissingKeyWarning(null);
    setBusyAction(compileOnly ? 'compile' : 'generate');
    try {
      const res = await authed((token) =>
        conceptsApi.generate(token, projectId, {
          prompt,
          archetypeId,
          environment,
          dimensionsMm: { width: widthMm, height: heightMm, depth: depthMm },
          materialId,
          thicknessMm,
          finishId,
          ledModuleId: ledModuleId || undefined,
          processIds,
          allowSeamSplit,
          sitePhotoAssetId: activeSitePhoto?.id,
          brandLogoAssetIds: selectedLogoIds,
          styleRefAssetIds: selectedStyleIds,
          brandPdfAssetId: activePdf?.id,
          selectedPdfPages,
          preferredProvider,
          aspectRatio,
          compileOnly,
        }),
      );
      setDfmReport(res.concept.dfmReport);
      setConcepts((prev) => [res.concept, ...prev]);
      setCenterTab('concepts');
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'model_not_configured') {
        setMissingKeyWarning({
          message: err.message,
          missingKeys: err.missingKeys ?? [],
        });
        if (err.concept) {
          setDfmReport(err.concept.dfmReport);
          setConcepts((prev) => [err.concept!, ...prev]);
        }
        setCenterTab('concepts');
      } else {
        setError(err instanceof Error ? err.message : 'Concept generation failed');
      }
    } finally {
      setBusyAction(null);
    }
  }

  function toggleProcess(id: ShopProcessId) {
    setProcessIds((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  }

  return (
    <>
      <aside className="sidebar" aria-label="Projects and references">
        {projectNavigation}
        {providers.length > 0 && (
          <div className="provider-strip" aria-label="Model providers">
            {providers.map((p) => (
              <span
                key={p.id}
                className={p.configured ? 'badge ok-badge' : 'badge warn-badge'}
                title={p.configured ? `${p.model} ready` : `Set ${p.envVar} in API env`}
              >
                {p.model}: {p.configured ? 'ready' : 'key missing'}
              </span>
            ))}
          </div>
        )}
        {!project && error && (
          <p className="error small" role="alert">
            {error}
          </p>
        )}

        {project && (
          <div className="vault-section">
            <h2>Private Asset Vault</h2>
            <div className="upload-grid">
              <label className="upload-btn">
                + Site Photo
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => void handleUpload('site_photo', e)}
                />
              </label>
              <label className="upload-btn">
                + Brand PDF
                <input
                  type="file"
                  accept="application/pdf"
                  hidden
                  onChange={(e) => void handleUpload('brand_pdf', e)}
                />
              </label>
              <label className="upload-btn">
                + Logo
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => void handleUpload('brand_logo', e)}
                />
              </label>
              <label className="upload-btn">
                + Style Ref
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => void handleUpload('style_ref', e)}
                />
              </label>
            </div>

            <div className="asset-list">
              {assets
                .filter((a) => a.kind !== 'pdf_page_preview' && a.kind !== 'generated_concept')
                .map((a) => (
                  <div key={a.id} className="asset-item">
                    <div className="row-between">
                      <span className="asset-name" title={a.filename}>
                        {a.filename}
                      </span>
                      <span className="badge">{a.kind.replace(/_/g, ' ')}</span>
                    </div>
                    <div className="asset-actions">
                      {a.kind === 'site_photo' && (
                        <button
                          type="button"
                          className="btn ghost xs-btn"
                          onClick={() => {
                            setActiveSitePhotoId(a.id);
                            setCenterTab('calibrator');
                          }}
                        >
                          {a.metadata?.calibration ? 'Re-calibrate' : 'Calibrate 2-Pt'}
                        </button>
                      )}
                      {a.kind === 'brand_pdf' && (
                        <button
                          type="button"
                          className="btn ghost xs-btn"
                          onClick={() => {
                            setActivePdfId(a.id);
                            setCenterTab('pdf');
                          }}
                        >
                          {a.metadata?.pdf ? 'View Brief' : 'Ingest PDF'}
                        </button>
                      )}
                      {(a.kind === 'brand_logo' || a.kind === 'style_ref') && (
                        <label className="small muted" style={{ display: 'flex', gap: 4 }}>
                          <input
                            type="checkbox"
                            checked={
                              a.kind === 'brand_logo'
                                ? selectedLogoIds.includes(a.id)
                                : selectedStyleIds.includes(a.id)
                            }
                            onChange={(e) => {
                              const checked = e.target.checked;
                              if (a.kind === 'brand_logo') {
                                setSelectedLogoIds((prev) =>
                                  checked ? [...prev, a.id] : prev.filter((id) => id !== a.id),
                                );
                              } else {
                                setSelectedStyleIds((prev) =>
                                  checked ? [...prev, a.id] : prev.filter((id) => id !== a.id),
                                );
                              }
                            }}
                          />
                          Use Ref
                        </label>
                      )}
                      {(a.kind === 'true_scale_svg' || a.kind === 'true_scale_dxf') &&
                        a.signedUrl && (
                          <a
                            href={a.signedUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn ghost xs-btn"
                          >
                            Download 1:1
                          </a>
                        )}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}
      </aside>

      {/* CENTER STAGE: Concepts, 3D True-Scale Stage, 2-Point Calibrator, PDF Brand-Book */}
      <main className="stage studio-center" aria-label="Workspace">
        {!project ? (
          <>
            <ViewportBoundary>
              <Suspense fallback={null}>
                <Viewport mode="concept" />
              </Suspense>
            </ViewportBoundary>
            <div className="empty">
              <h2>Empty workspace</h2>
              <p className="muted">
                Select or create a project to upload site photos, ingest brand PDFs, calibrate true
                scale, validate DFM, and generate concepts.
              </p>
            </div>
          </>
        ) : (
          <div className="center-shell">
            <div className="tab-bar">
              <button
                type="button"
                className={centerTab === 'concepts' ? 'tab active' : 'tab'}
                onClick={() => setCenterTab('concepts')}
              >
                Concepts ({concepts.length})
              </button>
              <button
                type="button"
                className={centerTab === 'calibrator' ? 'tab active' : 'tab'}
                onClick={() => setCenterTab('calibrator')}
              >
                2-Point Scale Calibrator
              </button>
              <button
                type="button"
                className={centerTab === 'pdf' ? 'tab active' : 'tab'}
                onClick={() => setCenterTab('pdf')}
              >
                PDF Brand-Book
              </button>
              <button
                type="button"
                className={centerTab === 'viewport' ? 'tab active' : 'tab'}
                onClick={() => setCenterTab('viewport')}
              >
                3D True-Scale Mockup
              </button>
              <span className="spacer" />
              <span className="muted small">
                {project.name} · {widthMm}×{heightMm}×{depthMm} mm
              </span>
            </div>

            {error && (
              <div role="alert" className="error banner-box">
                {error}
              </div>
            )}
            {missingKeyWarning && (
              <div role="status" className="warn-box">
                <strong>Model API Key Required:</strong> {missingKeyWarning.message}
                {missingKeyWarning.missingKeys.length > 0 && (
                  <div className="small muted" style={{ marginTop: 4 }}>
                    Configure in <code>services/api/.env</code>:{' '}
                    {missingKeyWarning.missingKeys.join(', ')}
                  </div>
                )}
              </div>
            )}

            <div className="center-body">
              {centerTab === 'viewport' && (
                <div className="viewport-box">
                  <ViewportBoundary>
                    <Suspense fallback={null}>
                      <Viewport
                        mode="concept"
                        widthMm={widthMm}
                        heightMm={heightMm}
                        depthMm={depthMm}
                        wallWidthMm={activeSitePhoto?.metadata?.calibration?.photoRealWidthMm}
                        wallHeightMm={activeSitePhoto?.metadata?.calibration?.photoRealHeightMm}
                        materialColor={
                          selectedMaterial?.category === 'acrylic' ? '#f8fafc' : '#cbd5e1'
                        }
                        metallic={selectedMaterial?.category === 'metal' ? 0.82 : 0.08}
                        roughness={finishId.includes('matte') ? 0.72 : 0.25}
                        ledColorHex={selectedLed ? '#fde68a' : null}
                      />
                    </Suspense>
                  </ViewportBoundary>
                </div>
              )}

              {centerTab === 'calibrator' &&
                (activeSitePhoto ? (
                  <ScaleCalibrator
                    asset={activeSitePhoto}
                    materialLabel={selectedMaterial?.name ?? materialId}
                    finishLabel={selectedFinish?.name ?? finishId}
                    ledLabel={selectedLed?.name ?? 'Non-illuminated'}
                    onCalibrate={handleCalibrate}
                    busy={busyAction === 'calibrate'}
                  />
                ) : (
                  <div className="panel-empty">
                    Upload a <strong>Site Photo</strong> from the left vault to calibrate 2-point
                    real-world scale and generate 1:1 SVG &amp; DXF fabrication sheets.
                  </div>
                ))}

              {centerTab === 'pdf' &&
                (activePdf ? (
                  <PdfIngestPanel
                    pdfAsset={activePdf}
                    selectedPages={selectedPdfPages}
                    onTogglePage={(p) =>
                      setSelectedPdfPages((prev) =>
                        prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p],
                      )
                    }
                    onIngest={handleIngestPdf}
                    busy={busyAction === 'ingest-pdf'}
                  />
                ) : (
                  <div className="panel-empty">
                    Upload a <strong>Brand PDF</strong> from the left vault to extract page
                    thumbnails, hex swatches, typography, dimensions, and an AI brief.
                  </div>
                ))}

              {centerTab === 'concepts' && (
                <div className="concept-gallery">
                  {concepts.length === 0 ? (
                    <div className="panel-empty">
                      No concepts generated yet. Configure your materials, DFM constraints, and
                      prompt on the right, then click <strong>Generate Concept</strong> or{' '}
                      <strong>Compile Prompt</strong>.
                    </div>
                  ) : (
                    concepts.map((c) => (
                      <article key={c.id} className="concept-card">
                        <div className="row-between">
                          <span className="badge">
                            {c.status} · {c.provider ?? c.promptCompiler}
                          </span>
                          <span
                            className={
                              c.dfmReport.status === 'pass'
                                ? 'badge ok-badge'
                                : c.dfmReport.status === 'pass_with_warnings'
                                  ? 'badge warn-badge'
                                  : 'badge danger-badge'
                            }
                          >
                            DFM: {c.dfmReport.status.toUpperCase()}
                          </span>
                        </div>
                        {c.imageUrl && (
                          <img src={c.imageUrl} alt={c.prompt} className="concept-img" />
                        )}
                        {c.errorMessage && <div className="warn-box small">{c.errorMessage}</div>}
                        <div className="small">
                          <strong>Prompt:</strong> {c.prompt}
                        </div>
                        <div className="small muted">
                          <strong>Grounded Spec:</strong> {c.compiledPrompt}
                        </div>
                      </article>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* RIGHT INSPECTOR: KB + DFM Constraints & Prompt Studio */}
      {project && kb && (
        <aside className="inspector" aria-label="Manufacturing & Concept Controls">
          <h2>Material &amp; Machine DFM</h2>
          <div className="form-stack">
            <label>
              Artifact Archetype
              <select value={archetypeId} onChange={(e) => setArchetypeId(e.target.value)}>
                {kb.archetypes.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="two-col">
              <label>
                Environment
                <select
                  value={environment}
                  onChange={(e) => setEnvironment(e.target.value as 'indoor' | 'outdoor')}
                >
                  <option value="outdoor">Outdoor</option>
                  <option value="indoor">Indoor</option>
                </select>
              </label>
              <label>
                Thickness (mm)
                <select
                  value={thicknessMm}
                  onChange={(e) => setThicknessMm(Number(e.target.value))}
                >
                  {(selectedMaterial?.thicknessesMm ?? [1.5, 3, 5]).map((t) => (
                    <option key={t} value={t}>
                      {t} mm
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label>
              Substrate Material{' '}
              {selectedMaterial?.placeholderSpec && (
                <span className="badge warn-badge">PLACEHOLDER</span>
              )}
              <select value={materialId} onChange={(e) => setMaterialId(e.target.value)}>
                {(compatible?.materials ?? kb.materials).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Finish
              <select value={finishId} onChange={(e) => setFinishId(e.target.value)}>
                {(compatible?.finishes ?? kb.finishes).map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>

            <label>
              LED Illumination
              <select value={ledModuleId} onChange={(e) => setLedModuleId(e.target.value)}>
                <option value="">Non-illuminated</option>
                {(compatible?.ledModules ?? kb.ledModules).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="three-col">
              <label>
                W (mm)
                <input
                  type="number"
                  value={widthMm}
                  onChange={(e) => setWidthMm(Number(e.target.value))}
                />
              </label>
              <label>
                H (mm)
                <input
                  type="number"
                  value={heightMm}
                  onChange={(e) => setHeightMm(Number(e.target.value))}
                />
              </label>
              <label>
                D (mm)
                <input
                  type="number"
                  value={depthMm}
                  onChange={(e) => setDepthMm(Number(e.target.value))}
                />
              </label>
            </div>

            <div>
              <div className="small muted" style={{ marginBottom: 4 }}>
                Shop Floor Machines
              </div>
              <div className="chip-grid">
                {PROCESS_LABELS.map((proc) => (
                  <label key={proc.id} className="chip-check">
                    <input
                      type="checkbox"
                      checked={processIds.includes(proc.id)}
                      onChange={() => toggleProcess(proc.id)}
                    />
                    {proc.label}
                  </label>
                ))}
              </div>
            </div>

            <label className="chip-check">
              <input
                type="checkbox"
                checked={allowSeamSplit}
                onChange={(e) => setAllowSeamSplit(e.target.checked)}
              />
              Allow multi-sheet seam splits if over bed size
            </label>

            <button
              type="button"
              className="btn ghost"
              disabled={busyAction === 'dfm'}
              onClick={() => void handleValidateDfm()}
            >
              {busyAction === 'dfm' ? 'Validating DFM…' : 'Validate Manufacturability'}
            </button>

            {dfmReport && (
              <div className="dfm-box">
                <div className="row-between">
                  <strong>DFM Check</strong>
                  <span
                    className={
                      dfmReport.status === 'pass'
                        ? 'badge ok-badge'
                        : dfmReport.status === 'pass_with_warnings'
                          ? 'badge warn-badge'
                          : 'badge danger-badge'
                    }
                  >
                    {dfmReport.status.toUpperCase()}
                  </span>
                </div>
                {dfmReport.violations.length === 0 ? (
                  <div className="small muted">All shop machine envelopes &amp; rules passed.</div>
                ) : (
                  <ul className="dfm-list">
                    {dfmReport.violations.map((v, idx) => (
                      <li key={`${v.code}-${idx}`} className={v.severity}>
                        <strong>[{v.process}]</strong> {v.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <h2 style={{ marginTop: 18 }}>Concept Generator</h2>
          <div className="form-stack">
            <label>
              Design Prompt
              <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            </label>

            <div className="two-col">
              <label>
                Image Provider
                <select
                  value={preferredProvider}
                  onChange={(e) =>
                    setPreferredProvider(e.target.value as 'auto' | 'gemini' | 'openai')
                  }
                >
                  <option value="auto">Auto (Gemini → OpenAI)</option>
                  <option value="gemini">Gemini Image</option>
                  <option value="openai">OpenAI Image</option>
                </select>
              </label>
              <label>
                Aspect Ratio
                <select
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value as '16:9' | '4:3' | '1:1')}
                >
                  <option value="16:9">16:9</option>
                  <option value="4:3">4:3</option>
                  <option value="1:1">1:1</option>
                </select>
              </label>
            </div>

            <div className="small muted">
              Refs: {activeSitePhoto ? `Site (${activeSitePhoto.filename})` : 'No site photo'} ·{' '}
              {selectedLogoIds.length} logo(s) · {selectedStyleIds.length} style(s) ·{' '}
              {activePdf ? `PDF p.${selectedPdfPages.join(',')}` : 'No PDF'}
            </div>

            <div className="two-col">
              <button
                type="button"
                className="btn ghost"
                disabled={busyAction !== null}
                onClick={() => void handleGenerate(true)}
              >
                {busyAction === 'compile' ? 'Compiling…' : 'Compile Prompt'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busyAction !== null}
                onClick={() => void handleGenerate(false)}
              >
                {busyAction === 'generate' ? 'Generating…' : 'Generate Concept'}
              </button>
            </div>
          </div>
        </aside>
      )}
    </>
  );
}

type StudioTab = 'ops' | 'materials' | 'sheet' | 'render';

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function CadWorkspaceView({ project, projectNavigation }: WorkspaceViewProps) {
  const user = useAuth((s) => s.user)!;
  const authed = useAuth((s) => s.authed);
  const canWrite = hasPermission(user.role, 'cad:write');
  const projectId = project?.id;

  const [error, setError] = useState<string | null>(null);

  const [materials, setMaterials] = useState<MaterialProfileDto[]>([]);
  const [samples, setSamples] = useState<SampleStepDto[]>([]);
  const [selectedSampleId, setSelectedSampleId] = useState('layered_lightbox');

  const [sessions, setSessions] = useState<CadSessionDto[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [glbBytes, setGlbBytes] = useState<ArrayBuffer | null>(null);

  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [selectedFaceId, setSelectedFaceId] = useState<string | null>(null);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('three_quarter');
  const [presetTrigger, setPresetTrigger] = useState(0);

  const [studioTab, setStudioTab] = useState<StudioTab>('ops');
  const [busy, setBusy] = useState(false);

  const [exportsList, setExportsList] = useState<CadExportDto[]>([]);
  const [svgPreview, setSvgPreview] = useState<string | null>(null);

  const [renders, setRenders] = useState<RenderJobDto[]>([]);
  const [renderImages, setRenderImages] = useState<Record<string, string>>({});

  useEffect(() => {
    authed(async (token) => {
      const [m, s] = await Promise.all([cadApi.getMaterials(token), cadApi.getSamples(token)]);
      return { materials: m.materials, samples: s.samples };
    })
      .then((res) => {
        setMaterials(res.materials);
        setSamples(res.samples);
        if (res.samples[0]) setSelectedSampleId(res.samples[0].id);
      })
      .catch(() => {
        // Compute catalog is optional when running isolated shell tests
      });
  }, [authed]);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

  const loadSessionArtifacts = useCallback(
    async (session: CadSessionDto) => {
      try {
        const [glb, sheetsRes, rendersRes] = await Promise.all([
          authed((token) => cadApi.fetchBinary(session.glbUrl, token)),
          authed((token) => cadApi.listSheets(token, session.projectId, session.id)),
          authed((token) => cadApi.listRenders(token, session.projectId, session.id)),
        ]);
        setGlbBytes(glb);
        setExportsList(sheetsRes.exports);
        setRenders(rendersRes.renders);
        setSelectedPartId((prev) => prev ?? session.metadata.parts[0]?.partId ?? null);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'Failed to load CAD artifacts');
      }
    },
    [authed],
  );

  useEffect(() => {
    if (!projectId) return;
    setError(null);
    authed((token) => cadApi.listSessions(token, projectId))
      .then((res) => {
        setSessions(res.sessions);
        const first = res.sessions[0] ?? null;
        setActiveSessionId(first?.id ?? null);
        setSvgPreview(null);
        setRenderImages({});
        if (first) {
          void loadSessionArtifacts(first);
        } else {
          setGlbBytes(null);
          setExportsList([]);
          setRenders([]);
        }
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : 'Failed to load CAD sessions'),
      );
  }, [projectId, authed, loadSessionArtifacts]);

  // Poll running/queued render jobs
  useEffect(() => {
    if (!activeSession) return;
    const hasPending = renders.some((r) => r.status === 'queued' || r.status === 'running');
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      authed((token) => cadApi.listRenders(token, activeSession.projectId, activeSession.id))
        .then((res) => setRenders(res.renders))
        .catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, [renders, activeSession, authed]);

  const handleLoadRenderImage = useCallback(
    async (job: RenderJobDto) => {
      if (!job.imageUrl) return;
      const buf = await authed((token) => cadApi.fetchBinary(job.imageUrl!, token));
      const url = URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
      setRenderImages((prev) => ({ ...prev, [job.id]: url }));
    },
    [authed],
  );

  useEffect(() => {
    for (const r of renders) {
      if (r.status === 'completed' && r.imageUrl && !renderImages[r.id]) {
        void handleLoadRenderImage(r);
      }
    }
  }, [renders, renderImages, handleLoadRenderImage]);

  const handleCreateSample = async () => {
    if (!project) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authed((token) =>
        cadApi.createSampleSession(token, project.id, { sampleId: selectedSampleId }),
      );
      setSessions((prev) => [res.session, ...prev]);
      setActiveSessionId(res.session.id);
      setSelectedPartId(res.session.metadata.parts[0]?.partId ?? null);
      setSelectedFaceId(null);
      await loadSessionArtifacts(res.session);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to create sample CAD session');
    } finally {
      setBusy(false);
    }
  };

  const handleStepUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !project) return;
    setBusy(true);
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const res = await authed((token) =>
        cadApi.uploadStepSession(token, project.id, {
          name: file.name.replace(/\.(step|stp)$/i, ''),
          filename: file.name,
          stepBase64: arrayBufferToBase64(buf),
        }),
      );
      setSessions((prev) => [res.session, ...prev]);
      setActiveSessionId(res.session.id);
      setSelectedPartId(res.session.metadata.parts[0]?.partId ?? null);
      setSelectedFaceId(null);
      await loadSessionArtifacts(res.session);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'STEP upload failed');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleApplyOps = async (nextOps: CadOp[]) => {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authed((token) =>
        cadApi.applyOps(token, activeSession.projectId, activeSession.id, nextOps),
      );
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
      const glb = await authed((token) => cadApi.fetchBinary(res.session.glbUrl, token));
      setGlbBytes(glb);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to rebuild CAD');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBinary = async (path: string, filename: string) => {
    try {
      const buf = await authed((token) => cadApi.fetchBinary(path, token));
      const url = URL.createObjectURL(new Blob([buf]));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Download failed');
    }
  };

  const handlePreviewSvg = async (exp: CadExportDto) => {
    const buf = await authed((token) => cadApi.fetchBinary(exp.downloadUrl, token));
    setSvgPreview(new TextDecoder().decode(buf));
  };

  const handleGenerateSheet = async (opts: Partial<SheetExportRequest>) => {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authed((token) =>
        cadApi.exportSheet(token, activeSession.projectId, activeSession.id, opts),
      );
      setExportsList((prev) => [res.export, ...prev]);
      if (res.export.format === 'svg') {
        await handlePreviewSvg(res.export);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Sheet export failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitRender = async (opts: Partial<RenderJobRequest>) => {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authed((token) =>
        cadApi.submitRender(token, activeSession.projectId, activeSession.id, opts),
      );
      setRenders((prev) => [res.render, ...prev]);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Render submission failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRender = async (jobId: string) => {
    if (!activeSession) return;
    const res = await authed((token) =>
      cadApi.cancelRenderJob(token, activeSession.projectId, activeSession.id, jobId),
    );
    setRenders((prev) => prev.map((r) => (r.id === res.render.id ? res.render : r)));
  };

  const triggerPreset = (preset: CameraPreset) => {
    setCameraPreset(preset);
    setPresetTrigger((n) => n + 1);
  };

  return (
    <>
      <aside className="sidebar" aria-label="Projects and CAD sessions">
        {projectNavigation}
        {error && (
          <div role="alert" className="error small" style={{ marginBottom: 8 }}>
            {error}
          </div>
        )}

        {project && (
          <div className="sidebar-cad">
            <h2>CAD Sessions</h2>
            {canWrite && (
              <div className="cad-actions">
                <label className="btn small-btn upload-btn">
                  Upload .STEP / .STP
                  <input
                    type="file"
                    accept=".step,.stp"
                    hidden
                    disabled={busy}
                    onChange={(e) => void handleStepUpload(e)}
                  />
                </label>
                <div className="row-gap">
                  <select
                    aria-label="Sample STEP"
                    value={selectedSampleId}
                    onChange={(e) => setSelectedSampleId(e.target.value)}
                  >
                    {(samples.length > 0
                      ? samples
                      : [
                          { id: 'layered_lightbox', name: 'Layered Lightbox', description: '' },
                          { id: 'channel_sign_plate', name: 'Channel Sign Plate', description: '' },
                          { id: 'mounting_bracket', name: 'Mounting Bracket', description: '' },
                        ]
                    ).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn ghost small-btn"
                    disabled={busy}
                    onClick={() => void handleCreateSample()}
                  >
                    Load
                  </button>
                </div>
              </div>
            )}
            <ul>
              {sessions.map((s) => (
                <li key={s.id}>
                  <button
                    className={s.id === activeSessionId ? 'item active' : 'item'}
                    onClick={() => {
                      setActiveSessionId(s.id);
                      setSelectedPartId(s.metadata.parts[0]?.partId ?? null);
                      setSelectedFaceId(null);
                      void loadSessionArtifacts(s);
                    }}
                  >
                    <div>{s.name}</div>
                    <div className="small muted">
                      {s.ops.length} ops · {s.metadata.solidCount} solids
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>

      <main className="stage" aria-label="Workspace">
        <ViewportBoundary>
          <Suspense fallback={null}>
            <Viewport
              mode="cad"
              glbBytes={glbBytes}
              selectedPartId={selectedPartId}
              selectedFaceId={selectedFaceId}
              cameraPreset={cameraPreset}
              presetTrigger={presetTrigger}
              onSelectPartFace={(partId, faceId) => {
                setSelectedPartId(partId);
                setSelectedFaceId(faceId);
              }}
            />
          </Suspense>
        </ViewportBoundary>

        {activeSession && (
          <div className="viewport-hud">
            <div className="hud-badge small">{activeSession.name}</div>
            <div className="row-gap">
              {(['three_quarter', 'front', 'top', 'side', 'fit'] as const).map((p) => (
                <button key={p} type="button" className="pill" onClick={() => triggerPreset(p)}>
                  {p === 'three_quarter' ? '3/4' : p[0]!.toUpperCase() + p.slice(1)}
                </button>
              ))}
            </div>
            {selectedPartId && (
              <div className="hud-badge small">
                Selected: <strong>{selectedPartId}</strong>
                {selectedFaceId ? ` / ${selectedFaceId}` : ''}
              </div>
            )}
          </div>
        )}

        {!activeSession && (
          <div className="empty">
            <h2>{project ? project.name : 'Empty workspace'}</h2>
            <p className="muted">
              {project
                ? 'Upload a STEP model or load a SpaceCrafter sample STEP from the sidebar to begin.'
                : 'Select a project to get started.'}
            </p>
          </div>
        )}
      </main>

      {project && (
        <aside className="studio-dock" aria-label="CAD Studio Tools">
          <div className="studio-tabs" role="tablist">
            {(
              [
                ['ops', 'Model & Ops'],
                ['materials', 'Materials'],
                ['sheet', '2D Sheet'],
                ['render', 'Cycles Render'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={studioTab === id}
                className={studioTab === id ? 'tab-btn active' : 'tab-btn'}
                onClick={() => setStudioTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="studio-body">
            {!activeSession ? (
              <p className="muted small">
                Load or upload a STEP file to inspect geometry, apply ops, export 2D sheets, or
                render with Cycles.
              </p>
            ) : studioTab === 'ops' ? (
              <OpsPanel
                session={activeSession}
                materials={materials}
                selectedPartId={selectedPartId}
                selectedFaceId={selectedFaceId}
                canWrite={canWrite}
                busy={busy}
                onSelectPartFace={(partId, faceId) => {
                  setSelectedPartId(partId);
                  setSelectedFaceId(faceId);
                }}
                onApplyOps={handleApplyOps}
                onDownloadBinary={handleDownloadBinary}
              />
            ) : studioTab === 'materials' ? (
              <MaterialsPanel
                session={activeSession}
                materials={materials}
                selectedPartId={selectedPartId}
                selectedFaceId={selectedFaceId}
                canWrite={canWrite}
                busy={busy}
                onApplyOps={handleApplyOps}
              />
            ) : studioTab === 'sheet' ? (
              <SheetExporterPanel
                session={activeSession}
                exportsList={exportsList}
                canWrite={canWrite}
                busy={busy}
                svgPreview={svgPreview}
                onGenerateSheet={handleGenerateSheet}
                onPreviewSvg={handlePreviewSvg}
                onDownloadBinary={handleDownloadBinary}
              />
            ) : (
              <RenderQueuePanel
                renders={renders}
                renderImages={renderImages}
                canWrite={canWrite}
                busy={busy}
                onSubmitRender={handleSubmitRender}
                onCancelRender={handleCancelRender}
                onLoadRenderImage={handleLoadRenderImage}
                onDownloadBinary={handleDownloadBinary}
              />
            )}
          </div>
        </aside>
      )}
    </>
  );
}
