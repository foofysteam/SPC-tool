import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { hasPermission, type ProjectDto } from '@spc/shared';
import { projectsApi } from '../lib/api';
import { useAuth } from '../state/auth';
import './project-studio.css';

const ConceptWorkspace = lazy(() =>
  import('./ConceptWorkspace').then(({ ConceptWorkspace }) => ({ default: ConceptWorkspace })),
);
const ImageDesignWorkspace = lazy(() =>
  import('./ImageDesignWorkspace').then(({ ImageDesignWorkspace }) => ({
    default: ImageDesignWorkspace,
  })),
);
const CadStudio = lazy(() =>
  import('./CadStudio').then(({ CadStudio }) => ({ default: CadStudio })),
);

type View = 'image' | 'concepts' | 'cad' | 'outputs';
type ProjectState =
  { kind: 'loading' } | { kind: 'unavailable' } | { kind: 'ready'; projects: ProjectDto[] };

const VIEWS: Array<{ id: View; label: string; caption: string; description: string }> = [
  {
    id: 'image',
    label: 'From image',
    caption: 'Image to fabrication',
    description:
      'Start from scratch or drop a design image, confirm manufacturing data, then edit and export.',
  },
  {
    id: 'concepts',
    label: 'Concepts',
    caption: 'Design intent',
    description: 'Collect references, set design dimensions and explore visual direction.',
  },
  {
    id: 'cad',
    label: 'CAD',
    caption: 'Model workspace',
    description: 'Edit STEP geometry, specify stock and screws, then assign visual finishes.',
  },
  {
    id: 'outputs',
    label: 'Outputs',
    caption: 'Review & handoff',
    description: 'Create drawings and renders from a saved model revision.',
  },
];

export function ProjectStudio() {
  const user = useAuth((s) => s.user)!;
  const authed = useAuth((s) => s.authed);
  const logout = useAuth((s) => s.logout);
  const [projectState, setProjectState] = useState<ProjectState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string>();
  const [search, setSearch] = useState('');
  const [view, setView] = useState<View>('concepts');
  const [visitedCad, setVisitedCad] = useState(false);
  const [preferredSessionId, setPreferredSessionId] = useState<string>();
  const [signingOut, setSigningOut] = useState(false);
  const mainHeading = useRef<HTMLHeadingElement>(null);
  const viewHeading = useRef<HTMLHeadingElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const moved = useRef(false);
  const focusView = useRef(false);

  useEffect(() => {
    let active = true;
    authed((token) => projectsApi.list(token)).then(
      ({ projects }) => {
        if (active) setProjectState({ kind: 'ready', projects });
      },
      () => {
        if (active) setProjectState({ kind: 'unavailable' });
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, authed]);

  const projects = projectState.kind === 'ready' ? projectState.projects : [];
  const project = projects.find(({ id }) => id === selectedId);
  const accessibleViews = VIEWS.filter(
    ({ id }) => id === 'concepts' || id === 'image' || hasPermission(user.role, 'cad:read'),
  );
  const currentView = accessibleViews.find(({ id }) => id === view) ?? VIEWS[0]!;
  const visible = projects.filter(({ name }) =>
    name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );

  useEffect(() => {
    if (moved.current) mainHeading.current?.focus();
  }, [selectedId]);

  useEffect(() => {
    if (!focusView.current) return;
    focusView.current = false;
    viewHeading.current?.focus();
  }, [view]);

  function openView(next: View, focusHeading = false) {
    moved.current = false;
    focusView.current = focusHeading;
    setView(next);
    if (next === 'cad' || next === 'outputs') setVisitedCad(true);
  }

  function chooseProject(id?: string) {
    moved.current = true;
    setView('concepts');
    setVisitedCad(false);
    setPreferredSessionId(undefined);
    setSelectedId(id);
    if (!id) {
      setProjectState({ kind: 'loading' });
      setAttempt((n) => n + 1);
    }
  }

  return (
    <div className="sc-app">
      <a className="sc-skip" href="#studio-main">
        Skip to workspace
      </a>
      <header className="sc-chrome">
        <div className="sc-brand">
          <span className="sc-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>
            SpaceCrafter <small>STUDIO</small>
          </span>
        </div>
        {project && (
          <button className="sc-back" type="button" onClick={() => chooseProject()}>
            All projects
          </button>
        )}
        <div className="sc-account">
          <span className="sc-avatar" aria-hidden="true">
            {user.name.trim().charAt(0).toUpperCase()}
          </span>
          <span className="sc-identity">
            {user.name} <small>{user.role}</small>
          </span>
          <button
            type="button"
            className="sc-signout"
            disabled={signingOut}
            onClick={() => {
              setSigningOut(true);
              void logout().finally(() => setSigningOut(false));
            }}
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      <main id="studio-main" tabIndex={-1} className={project ? 'sc-project' : 'sc-picker'}>
        {project ? (
          <>
            <section className="sc-project-head">
              <div className="sc-project-identity">
                <p className="sc-kicker">Project workspace</p>
                <h1 ref={mainHeading} tabIndex={-1}>
                  {project.name}
                </h1>
              </div>
              <nav className="sc-sections" aria-label="Workspace sections">
                {accessibleViews.map(({ id, label }, index) => (
                  <button
                    type="button"
                    key={id}
                    aria-current={currentView.id === id ? 'page' : undefined}
                    onClick={() => openView(id)}
                  >
                    <span className="sc-section-number" aria-hidden="true">
                      0{index + 1}
                    </span>
                    {label}
                  </button>
                ))}
              </nav>
            </section>
            <section className="sc-view" aria-label={currentView.label}>
              <header className="sc-view-head">
                <div>
                  <p className="sc-kicker">{currentView.caption}</p>
                  <h2 ref={viewHeading} tabIndex={-1}>
                    {currentView.label}
                  </h2>
                </div>
                <p className="sc-view-description">{currentView.description}</p>
              </header>
              <Suspense
                fallback={
                  <p role="status" className="sc-state">
                    Opening {currentView.label}…
                  </p>
                }
              >
                <div hidden={currentView.id !== 'concepts'}>
                  <ConceptWorkspace key={project.id} projectId={project.id} project={project} />
                </div>
                <div hidden={currentView.id !== 'image'}>
                  <ImageDesignWorkspace
                    key={project.id}
                    project={project}
                    onOpenCad={(sessionId) => {
                      setPreferredSessionId(sessionId);
                      openView('cad', true);
                    }}
                    onOpenOutputs={(sessionId) => {
                      setPreferredSessionId(sessionId);
                      openView('outputs', true);
                    }}
                  />
                </div>
                {visitedCad && (
                  <div hidden={currentView.id === 'concepts' || currentView.id === 'image'}>
                    <CadStudio
                      key={project.id}
                      project={project}
                      view={currentView.id === 'outputs' ? 'outputs' : 'cad'}
                      preferredSessionId={preferredSessionId}
                      onOpenCad={() => openView('cad', true)}
                      onOpenOutputs={() => openView('outputs', true)}
                    />
                  </div>
                )}
              </Suspense>
            </section>
          </>
        ) : (
          <>
            <section className="sc-intro">
              <div className="sc-intro-copy">
                <p className="sc-kicker">SPATIAL BRANDING / DESIGN STUDIO</p>
                <h1 ref={mainHeading} tabIndex={-1}>
                  A space to make.
                </h1>
                <p>
                  Develop ideas, refine STEP models and prepare work for review. Start with a
                  project.
                </p>
              </div>
              <div className="sc-intro-art" aria-hidden="true">
                <svg viewBox="0 0 390 176" fill="none">
                  <path d="M37 134 184 47l145 50-143 59L37 134Z" />
                  <path d="M37 117 184 30l145 50-143 59L37 117Zm0 0v17m149 5v17m143-76v17M184 30v17" />
                  <path d="M71 105 205 56l91 25-132 49-93-25Z" className="sc-art-accent" />
                  <path d="M106 100 199 65l64 17-92 35-65-17Zm28-6 39 10m-15-19 39 10m-15-19 38 10M32 146l151 25 153-63M338 79l25-10M159 30l-21-9" />
                  <text x="281" y="46">
                    STUDIO PLATE / 01
                  </text>
                  <text x="28" y="163">
                    FIG A.
                  </text>
                </svg>
              </div>
            </section>
            <section className="sc-library" aria-labelledby="library-title">
              <div className="sc-library-head">
                <div>
                  <p className="sc-kicker">WORK LIBRARY</p>
                  <h2 id="library-title">Your projects</h2>
                </div>
                {projects.length > 0 && (
                  <label className="sc-search">
                    <span>Find a project</span>
                    <input
                      type="search"
                      ref={searchField}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search projects"
                    />
                  </label>
                )}
              </div>
              {projectState.kind === 'loading' && (
                <p className="sc-state" role="status">
                  Loading projects…
                </p>
              )}
              {projectState.kind === 'unavailable' && (
                <div className="sc-state">
                  <p role="alert">
                    <strong>Projects couldn’t load.</strong> Check your connection and try again. If
                    access changed, contact your studio administrator.
                  </p>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      setProjectState({ kind: 'loading' });
                      setAttempt((n) => n + 1);
                    }}
                  >
                    Retry projects
                  </button>
                </div>
              )}
              {projectState.kind === 'ready' && projects.length === 0 && (
                <div className="sc-state">
                  <strong>No projects assigned</strong>
                  <p>Ask your studio administrator to give you access to a project.</p>
                </div>
              )}
              {projects.length > 0 && visible.length === 0 && (
                <div className="sc-state">
                  <p role="status">No projects match your search.</p>
                  <button
                    className="btn ghost"
                    type="button"
                    onClick={() => {
                      setSearch('');
                      searchField.current?.focus();
                    }}
                  >
                    Clear search
                  </button>
                </div>
              )}
              {visible.length > 0 && (
                <ul className="sc-project-grid">
                  {visible.map((item, index) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        aria-label={`Open ${item.name}`}
                        onClick={() => chooseProject(item.id)}
                      >
                        <span className="sc-project-no">
                          <span aria-hidden="true">{String(index + 1).padStart(2, '0')} /</span>{' '}
                          PROJECT
                        </span>
                        <strong>{item.name}</strong>
                        <span className="sc-project-open">
                          Open workspace <span aria-hidden="true">↗</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
      <footer className="sc-footer">
        <span>SPACECRAFTER / WORKSPACE</span>
        <span>Private studio</span>
      </footer>
    </div>
  );
}
