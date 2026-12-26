'use client';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  axes,
  designSchema,
  dimensions,
  finishes,
  materials,
  names,
  type Design,
  type Snapshot,
} from './model';
import { draftScrews, GaugeField, readScrews, ScrewFields } from './SpecFields';
import { formatScrews } from './fabrication';
import { Drawing, download } from './drawing';

const Preview = dynamic(() => import('./Preview').then((m) => m.Preview), {
  ssr: false,
  loading: () => <p className="stage">Opening the 3D model…</p>,
});
const tabs = ['Geometry', 'Stock & screws', 'Finish'] as const;
type Tab = (typeof tabs)[number];

function draftFor(design: Design) {
  return {
    ...design,
    parts: design.parts.map(({ finish, spec }) => ({
      finish,
      stock: spec.stock ?? '',
      gauge: String(spec.thicknessMm ?? ''),
      screws: draftScrews(spec.screws),
    })),
  };
}

type Session = { snapshot: Snapshot; name: string };
async function request(data?: Snapshot) {
  const response = await fetch(
    '/api/design',
    data
      ? {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(data),
        }
      : { cache: 'no-store' },
  );
  if (response.status === 401 || response.status === 403)
    throw new Error('Sign in with your team account and reopen Studio.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Could not reach Studio. Try again.');
  return result as Session;
}

export default function Studio() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    request()
      .then((data) => {
        if (active) setSession(data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  if (!session)
    return (
      <main>
        <h1>SpaceCrafter Studio</h1>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button onClick={() => location.reload()}>Retry</button>
          </>
        ) : (
          <p role="status">Opening your copy…</p>
        )}
      </main>
    );
  return <Workspace {...session} />;
}

function Workspace({ snapshot, name }: Session) {
  const [saved, setSaved] = useState(snapshot);
  const [draft, setDraft] = useState(() => draftFor(snapshot.design));
  const [index, setIndex] = useState(0);
  const [tab, setTab] = useState<Tab>('Stock & screws');
  const [outputs, setOutputs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const drawing = useRef<HTMLDivElement>(null);
  const part = draft.parts[index];
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftFor(saved.design));
  const parsed = designSchema.safeParse({
    ...draft,
    parts: draft.parts.map((p) => ({
      finish: p.finish,
      spec: { stock: p.stock, thicknessMm: Number(p.gauge), screws: readScrews(p.screws).data },
    })),
  });
  const design = parsed.success ? parsed.data : saved.design;
  const issue = parsed.error?.issues[0];
  const problem =
    issue?.path[0] === 'parts'
      ? `Check stock, thickness and screws for ${names[Number(issue.path[1])]}.`
      : issue?.message;
  const rev = saved.revision ? `Revision ${saved.revision}` : 'Sample';
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function update(values: Partial<typeof part>) {
    setDraft({
      ...draft,
      parts: draft.parts.map((p, i) => (i === index ? { ...p, ...values } : p)),
    });
  }
  async function save() {
    if (!parsed.success || busy || !dirty) return;
    setBusy(true);
    setError('');
    try {
      const result = await request({ ...saved, design: parsed.data });
      setSaved(result.snapshot);
      setDraft(draftFor(result.snapshot.design));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Please retry.');
    } finally {
      setBusy(false);
    }
  }
  async function exportFile(type: 'svg' | 'glb' | 'json') {
    if (dirty || exporting) return;
    setExporting(true);
    setError('');
    try {
      const blob =
        type === 'svg'
          ? new Blob(
              [new XMLSerializer().serializeToString(drawing.current!.querySelector('svg')!)],
              { type: 'image/svg+xml' },
            )
          : type === 'glb'
            ? await (await import('./mesh')).modelFile(saved.design)
            : new Blob(
                [
                  JSON.stringify(
                    {
                      sample: 'Halo lightbox',
                      units: 'mm',
                      revision: saved.revision,
                      partNames: names,
                      design: saved.design,
                      notice: 'Stock and hardware are notes only. Not checked for fabrication.',
                    },
                    null,
                    2,
                  ),
                ],
                { type: 'application/json' },
              );
      download(blob, saved.revision, type);
    } catch {
      setError('Could not prepare the download. Try again.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <header className="mast">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ◈
          </span>{' '}
          SpaceCrafter <b>STUDIO</b>
        </div>
        <span>{name} &nbsp; / &nbsp; Personal copy</span>
      </header>
      <main>
        <div className="project">
          <div>
            <p className="eyebrow">Harbour House &nbsp; / &nbsp; Browser sample</p>
            <h1>Lobby lightbox</h1>
          </div>
          <nav aria-label="Workspace">
            <button aria-pressed={!outputs} onClick={() => setOutputs(false)}>
              01 &nbsp; CAD
            </button>
            <button
              aria-pressed={outputs}
              onClick={() => setOutputs(true)}
              disabled={dirty || busy}
            >
              02 &nbsp; Outputs
            </button>
          </nav>
        </div>
        <div className="summary">
          <div>
            <strong>Halo lightbox</strong>
            <span>2 parts</span>
            <span role="status" className="tag">
              {busy
                ? 'Saving…'
                : dirty
                  ? 'Unsaved edits'
                  : rev + (saved.revision ? ' · Saved' : '')}
            </span>
          </div>
          {outputs ? (
            <button onClick={() => setOutputs(false)}>Back to CAD</button>
          ) : (
            <button className="primary" disabled={dirty || busy} onClick={() => setOutputs(true)}>
              Open outputs →
            </button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        {outputs ? (
          <div className="layout">
            <section className="panel drawing" ref={drawing}>
              <Drawing design={saved.design} revision={saved.revision} />
            </section>
            <aside className="panel editor">
              <h2>Download {rev.toLowerCase()}</h2>
              <p>These files use the same saved assembly, without exploded spacing.</p>
              <button disabled={exporting} className="primary" onClick={() => exportFile('svg')}>
                Download SVG drawing
              </button>
              <button disabled={exporting} onClick={() => exportFile('glb')}>
                Download GLB model
              </button>
              <button disabled={exporting} onClick={() => exportFile('json')}>
                Download JSON specifications
              </button>
              <p>
                GLB is a mesh in metres. The SVG and JSON contain dimensions and the parts schedule
                in mm. Review only, not shop approval.
              </p>
            </aside>
          </div>
        ) : (
          <div className="layout">
            <section className="panel model">
              <Preview design={design} revision={saved.revision} />
              <div className="parts-title">
                <h2>Parts list</h2>
                <small>
                  {problem
                    ? 'Last saved values'
                    : dirty
                      ? 'Draft · unverified'
                      : 'Specs · unverified'}
                </small>
              </div>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Part</th>
                      <th>Stock &amp; thickness</th>
                      <th>Screws</th>
                      <th>Finish</th>
                    </tr>
                  </thead>
                  <tbody>
                    {design.parts.map(({ finish, spec }, i) => (
                      <tr key={i} data-selected={i === index}>
                        <td>
                          <button
                            type="button"
                            onClick={() => {
                              setIndex(i);
                              setTab('Stock & screws');
                            }}
                          >
                            {names[i]}
                          </button>
                        </td>
                        <td>
                          {spec.stock} · {spec.thicknessMm} mm
                        </td>
                        <td>{formatScrews(spec.screws)}</td>
                        <td>{finish}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <aside className="panel">
              <nav aria-label="CAD tools">
                {tabs.map((t) => (
                  <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
                    {t}
                  </button>
                ))}
              </nav>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <fieldset className="editor" disabled={busy}>
                  <h2>
                    {tab === 'Geometry'
                      ? 'Assembly dimensions'
                      : tab === 'Finish'
                        ? 'Visual finish'
                        : 'Part specification'}
                  </h2>
                  {tab === 'Geometry' ? (
                    <>
                      <div className="size">
                        {axes.map((k) => (
                          <label key={k}>
                            {dimensions[k][0]} (mm)
                            <input
                              type="number"
                              min={dimensions[k][1]}
                              max={dimensions[k][2]}
                              step="any"
                              required
                              value={draft[k] || ''}
                              onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })}
                            />
                          </label>
                        ))}
                      </div>
                      <p>
                        Face inset is measured from each cabinet edge. Overall depth includes the
                        face. Changing these dimensions rebuilds both mesh parts.
                      </p>
                    </>
                  ) : (
                    <>
                      <label>
                        Part
                        <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                          {names.map((n, i) => (
                            <option value={i} key={i}>
                              0{i + 1} · {n}
                            </option>
                          ))}
                        </select>
                      </label>
                      {tab === 'Stock & screws' ? (
                        <>
                          <label>
                            Stock material
                            <input
                              list="stocks"
                              maxLength={40}
                              value={part.stock}
                              required
                              onChange={(e) => update({ stock: e.target.value })}
                            />
                            <datalist id="stocks">
                              {materials.map((m) => (
                                <option key={m} value={m} />
                              ))}
                            </datalist>
                          </label>
                          <GaugeField
                            gauges={[1, 1.5, 2, 3, 4, 5]}
                            value={part.gauge}
                            onChange={(gauge) => update({ gauge })}
                          />
                          <ScrewFields
                            draft={part.screws}
                            onChange={(screws) => update({ screws })}
                          />
                          <p>
                            Stock and screws are drawing notes. They don’t resize the model or
                            create hardware.
                          </p>
                        </>
                      ) : (
                        <>
                          <div className="swatches">
                            {(Object.keys(finishes) as (keyof typeof finishes)[]).map((f) => (
                              <button
                                type="button"
                                key={f}
                                aria-pressed={part.finish === f}
                                onClick={() => update({ finish: f })}
                              >
                                <i style={{ background: finishes[f] }} />
                                {f}
                              </button>
                            ))}
                          </div>
                          <p>
                            Changes this part’s appearance and GLB colour only. Stock material stays
                            separate.
                          </p>
                        </>
                      )}
                    </>
                  )}
                  {problem && <div role="alert">{problem} Preview shows saved values.</div>}
                  <div className="actions">
                    <button
                      type="button"
                      disabled={!dirty}
                      onClick={() => {
                        setDraft(draftFor(saved.design));
                        setError('');
                      }}
                    >
                      Discard edits
                    </button>
                    <button className="primary" type="submit" disabled={!dirty || !parsed.success}>
                      {busy ? 'Saving…' : 'Save revision'}
                    </button>
                  </div>
                  <small>
                    {dirty
                      ? 'Save your changes to enable downloads.'
                      : 'Changes save to your personal copy only.'}
                  </small>
                </fieldset>
              </form>
            </aside>
          </div>
        )}
        <footer>
          <b>Browser edition</b> &nbsp; Sample geometry only. Full STEP import, solid editing and
          Blender renders are unavailable. Hardware fit and fabrication are not verified.
        </footer>
      </main>
    </>
  );
}
