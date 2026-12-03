import { lazy, Suspense, useEffect, useState } from 'react';
import type { ProjectDto } from '@spc/shared';
import { projectsApi } from '../lib/api';
import { useAuth } from '../state/auth';
import { ViewportBoundary } from '../components/ViewportBoundary';

const Viewport = lazy(() => import('../components/Viewport'));

export function WorkspaceScreen() {
  const user = useAuth((s) => s.user)!;
  const authed = useAuth((s) => s.authed);
  const logout = useAuth((s) => s.logout);
  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    authed((token) => projectsApi.list(token))
      .then((r) => setProjects(r.projects))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Failed to load projects'));
  }, [authed]);

  const project = projects?.find((p) => p.id === selected);

  return (
    <div className="workspace">
      <header className="topbar">
        <strong>SpaceCrafter Studio</strong>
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
          <div role="alert" className="error">
            {error}
          </div>
        )}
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
      </aside>
      <main className="stage" aria-label="Workspace">
        <ViewportBoundary>
          <Suspense fallback={null}>
            <Viewport />
          </Suspense>
        </ViewportBoundary>
        <div className="empty">
          <h2>{project ? project.name : 'Empty workspace'}</h2>
          <p className="muted">
            {project
              ? 'This project has no assets yet. Uploads, AI concepts and CAD tools arrive in later phases.'
              : 'Select a project to get started. Concept generation and CAD tools arrive in later phases.'}
          </p>
        </div>
      </main>
    </div>
  );
}
