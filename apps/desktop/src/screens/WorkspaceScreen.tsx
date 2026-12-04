import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  filterCompatibleOptions,
  type AssetDto,
  type AssetKind,
  type ConceptDto,
  type DfmReport,
  type KbCatalogData,
  type ModelProviderInfo,
  type ProjectDto,
  type ShopProcessId,
} from '@spc/shared';
import {
  ApiRequestError,
  assetsApi,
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

const Viewport = lazy(() => import('../components/Viewport'));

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

export function WorkspaceScreen() {
  const user = useAuth((s) => s.user)!;
  const authed = useAuth((s) => s.authed);
  const logout = useAuth((s) => s.logout);

  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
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

  // Initial load: projects + KB + optional model provider status
  useEffect(() => {
    authed(async (token) => {
      const [pRes, kRes] = await Promise.all([projectsApi.list(token), kbApi.get(token)]);
      setProjects(pRes.projects);
      setKb(kRes.kb.catalog);
      if (pRes.projects.length > 0 && !selected) {
        setSelected(pRes.projects[0]!.id);
      }
      if (user.role !== 'client') {
        try {
          const mRes = await modelsApi.status(token);
          setProviders(mRes.providers);
        } catch {
          // ignore if unauthorized
        }
      }
    }).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Failed to load workspace'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed]);

  const loadProjectData = useCallback(
    async (projectId: string) => {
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
    },
    [authed],
  );

  useEffect(() => {
    if (selected) void loadProjectData(selected);
  }, [selected, loadProjectData]);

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

  const project = projects?.find((p) => p.id === selected) ?? null;
  const activeSitePhoto = assets.find((a) => a.id === activeSitePhotoId) ?? null;
  const activePdf = assets.find((a) => a.id === activePdfId) ?? null;
  const selectedMaterial = kb?.materials.find((m) => m.id === materialId);
  const selectedFinish = kb?.finishes.find((f) => f.id === finishId);
  const selectedLed = kb?.ledModules.find((l) => l.id === ledModuleId);

  async function handleUpload(kind: AssetKind, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selected) return;
    setError(null);
    setBusyAction(`upload-${kind}`);
    try {
      const dataBase64 = await fileToBase64(file);
      const res = await authed((token) =>
        assetsApi.uploadDirect(token, selected, {
          kind,
          filename: file.name,
          mimeType: file.type || (kind === 'brand_pdf' ? 'application/pdf' : 'image/png'),
          dataBase64,
        }),
      );
      await loadProjectData(selected);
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
    if (!selected || !activeSitePhoto) return;
    setError(null);
    setBusyAction('calibrate');
    try {
      const res = await authed((token) =>
        assetsApi.calibrate(token, selected, activeSitePhoto.id, input),
      );
      if (res.calibration.targetArtifactMm) {
        setWidthMm(res.calibration.targetArtifactMm.widthMm);
        setHeightMm(res.calibration.targetArtifactMm.heightMm);
      }
      await loadProjectData(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Calibration failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleIngestPdf(assetId: string, pages?: number[]) {
    if (!selected) return;
    setError(null);
    setBusyAction('ingest-pdf');
    try {
      const res = await authed((token) =>
        assetsApi.ingestPdf(token, selected, assetId, {
          selectedPages: pages,
          synthesizeBrief: true,
        }),
      );
      setSelectedPdfPages(res.pdf.selectedPages);
      await loadProjectData(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF ingestion failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleValidateDfm() {
    if (!selected) return;
    setError(null);
    setBusyAction('dfm');
    try {
      const res = await authed((token) =>
        dfmApi.validate(token, selected, {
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
    if (!selected) return;
    setError(null);
    setMissingKeyWarning(null);
    setBusyAction(compileOnly ? 'compile' : 'generate');
    try {
      const res = await authed((token) =>
        conceptsApi.generate(token, selected, {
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
    <div className="workspace studio-grid">
      <header className="topbar">
        <strong>SpaceCrafter Studio</strong>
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
        <span className="spacer" />
        <span className="muted">
          {user.name} <span className="badge">{user.role}</span>
        </span>
        <button className="btn ghost" onClick={() => void logout()}>
          Sign out
        </button>
      </header>

      {/* LEFT SIDEBAR: Projects & Private Asset Vault */}
      <aside className="sidebar" aria-label="Projects">
        <h2>Projects</h2>
        {projects?.length === 0 && <p className="muted small">No projects assigned yet.</p>}
        <ul>
          {projects?.map((p) => (
            <li key={p.id}>
              <button
                className={p.id === selected ? 'item active' : 'item'}
                onClick={() => setSelected(p.id)}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>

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
                <Viewport />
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
    </div>
  );
}
