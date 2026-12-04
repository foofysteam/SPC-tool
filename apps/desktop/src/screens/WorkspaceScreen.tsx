import { lazy, Suspense, useCallback, useEffect, useState, type ChangeEvent } from 'react';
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
import { cadApi, projectsApi } from '../lib/api';
import { useAuth } from '../state/auth';
import type { CameraPreset } from '../components/Viewport';
import { ViewportBoundary } from '../components/ViewportBoundary';
import { OpsPanel } from '../components/studio/OpsPanel';
import { MaterialsPanel } from '../components/studio/MaterialsPanel';
import { SheetExporterPanel } from '../components/studio/SheetExporterPanel';
import { RenderQueuePanel } from '../components/studio/RenderQueuePanel';

const Viewport = lazy(() => import('../components/Viewport'));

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

export function WorkspaceScreen() {
  const user = useAuth((s) => s.user)!;
  const authed = useAuth((s) => s.authed);
  const logout = useAuth((s) => s.logout);
  const canWrite = hasPermission(user.role, 'cad:write');

  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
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
    authed((token) => projectsApi.list(token))
      .then((r) => setProjects(r.projects))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Failed to load projects'));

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

  const project = projects?.find((p) => p.id === selectedProjectId);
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
    if (!selectedProjectId) {
      setSessions([]);
      setActiveSessionId(null);
      setGlbBytes(null);
      return;
    }
    setError(null);
    authed((token) => cadApi.listSessions(token, selectedProjectId))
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
  }, [selectedProjectId, authed, loadSessionArtifacts]);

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
    <div className={project ? 'workspace with-studio' : 'workspace'}>
      <header className="topbar">
        <strong>SpaceCrafter Studio</strong>
        {project && (
          <span className="muted small">
            / {project.name}
            {activeSession ? ` / ${activeSession.name}` : ''}
          </span>
        )}
        <span className="spacer" />
        <span className="muted">
          {user.name} <span className="badge">{user.role}</span>
        </span>
        <button className="btn ghost" onClick={() => void logout()}>
          Sign out
        </button>
      </header>

      <aside className="sidebar" aria-label="Projects">
        <h2>Projects</h2>
        {error && (
          <div role="alert" className="error small" style={{ marginBottom: 8 }}>
            {error}
          </div>
        )}
        {projects?.length === 0 && <p className="muted small">No projects assigned yet.</p>}
        <ul>
          {projects?.map((p) => (
            <li key={p.id}>
              <button
                className={p.id === selectedProjectId ? 'item active' : 'item'}
                onClick={() => setSelectedProjectId(p.id)}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>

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
    </div>
  );
}
