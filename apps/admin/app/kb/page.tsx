'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { KbCatalogData, KbSnapshotDto } from '@spc/shared';
import { Shell } from '@/components/Shell';
import { api, ApiError } from '@/lib/client-api';

export default function KbPage() {
  const [snapshot, setSnapshot] = useState<KbSnapshotDto | null>(null);
  const [draft, setDraft] = useState<KbCatalogData | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<{ kb: KbSnapshotDto }>('GET', 'v1/kb');
      setSnapshot(res.kb);
      setDraft(structuredClone(res.kb.catalog));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load Shop Knowledge Base');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setError(null);
    setSavedMsg(null);
    try {
      const res = await api<{ kb: KbSnapshotDto }>('PUT', 'v1/kb', {
        catalog: draft,
        notes: notes.trim() || 'Shop spec update via Admin portal',
      });
      setSnapshot(res.kb);
      setDraft(structuredClone(res.kb.catalog));
      setNotes('');
      setSavedMsg(`Saved Knowledge Base v${res.kb.version}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save KB');
    }
  }

  return (
    <Shell>
      <h2>Shop Knowledge Base &amp; Machine Constraints</h2>
      <p style={{ color: 'var(--muted)', marginTop: -8 }}>
        Active version: {snapshot ? `v${snapshot.version}` : '…'}. Values marked with{' '}
        <span className="badge off">PLACEHOLDER</span> should be confirmed with the fabrication
        floor.
      </p>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {savedMsg && <div className="secret">{savedMsg}</div>}

      {draft && (
        <form onSubmit={save} style={{ display: 'grid', gap: 16 }}>
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Machine Envelopes &amp; Process Rules</h3>
            <table>
              <thead>
                <tr>
                  <th>Machine</th>
                  <th>Key Parameters</th>
                  <th>Spec Status</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>CNC Router</td>
                  <td>
                    <div className="row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <label>
                        Bed W (mm)
                        <input
                          type="number"
                          value={draft.machines.cncRouter.bedWidthMm}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              machines: {
                                ...draft.machines,
                                cncRouter: {
                                  ...draft.machines.cncRouter,
                                  bedWidthMm: Number(e.target.value),
                                },
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        Bed L (mm)
                        <input
                          type="number"
                          value={draft.machines.cncRouter.bedLengthMm}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              machines: {
                                ...draft.machines,
                                cncRouter: {
                                  ...draft.machines.cncRouter,
                                  bedLengthMm: Number(e.target.value),
                                },
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        Min Corner R (mm)
                        <input
                          type="number"
                          step="0.5"
                          value={draft.machines.cncRouter.minInternalCornerRadiusMm}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              machines: {
                                ...draft.machines,
                                cncRouter: {
                                  ...draft.machines.cncRouter,
                                  minInternalCornerRadiusMm: Number(e.target.value),
                                },
                              },
                            })
                          }
                        />
                      </label>
                    </div>
                  </td>
                  <td>
                    <span
                      className={draft.machines.cncRouter.placeholderSpec ? 'badge off' : 'badge'}
                    >
                      {draft.machines.cncRouter.placeholderSpec ? 'PLACEHOLDER' : 'Confirmed'}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>CO2 &amp; Fiber Lasers</td>
                  <td>
                    CO2 bed {draft.machines.laserCo2.bedWidthMm}×
                    {draft.machines.laserCo2.bedLengthMm}mm (acrylic max{' '}
                    {draft.machines.laserCo2.maxAcrylicThicknessMm}mm, wood max{' '}
                    {draft.machines.laserCo2.maxWoodThicknessMm}mm); Fiber bed{' '}
                    {draft.machines.laserFiber.bedWidthMm}×{draft.machines.laserFiber.bedLengthMm}
                    mm
                  </td>
                  <td>
                    <span className="badge off">PLACEHOLDER</span>
                  </td>
                </tr>
                <tr>
                  <td>Channel Bender</td>
                  <td>
                    <div className="row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <label>
                        Max Return (mm)
                        <input
                          type="number"
                          value={draft.machines.channelBender.maxReturnHeightMm}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              machines: {
                                ...draft.machines,
                                channelBender: {
                                  ...draft.machines.channelBender,
                                  maxReturnHeightMm: Number(e.target.value),
                                },
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        Min Auto Letter H (mm)
                        <input
                          type="number"
                          value={draft.machines.channelBender.minAutomatedLetterHeightMm}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              machines: {
                                ...draft.machines,
                                channelBender: {
                                  ...draft.machines.channelBender,
                                  minAutomatedLetterHeightMm: Number(e.target.value),
                                },
                              },
                            })
                          }
                        />
                      </label>
                    </div>
                  </td>
                  <td>
                    <span
                      className={
                        draft.machines.channelBender.placeholderSpec ? 'badge off' : 'badge'
                      }
                    >
                      {draft.machines.channelBender.placeholderSpec ? 'PLACEHOLDER' : 'Confirmed'}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>Aluminum &amp; Hand Welding</td>
                  <td>
                    Min Al {draft.machines.welding.minAluminumThicknessMm}mm; Subframe span
                    threshold {draft.machines.welding.structuralSubframeSpanThresholdMm}mm; Torch
                    clearance {draft.machines.welding.minTorchClearanceMm}mm
                  </td>
                  <td>
                    <span className="badge off">PLACEHOLDER</span>
                  </td>
                </tr>
                <tr>
                  <td>Paint Shop</td>
                  <td>
                    Booth {draft.machines.paintShop.boothWidthMm}×
                    {draft.machines.paintShop.boothHeightMm}×{draft.machines.paintShop.boothDepthMm}
                    mm @ {draft.machines.paintShop.maxOvenTempC}°C (cure before acrylic/LED)
                  </td>
                  <td>
                    <span className="badge off">PLACEHOLDER</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Materials ({draft.materials.length})</h3>
            <table>
              <thead>
                <tr>
                  <th>Material</th>
                  <th>Category</th>
                  <th>Thicknesses (mm)</th>
                  <th>Outdoor</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {draft.materials.map((m) => (
                  <tr key={m.id}>
                    <td>{m.name}</td>
                    <td>{m.category}</td>
                    <td>{m.thicknessesMm.join(', ')}</td>
                    <td>{m.outdoorRated ? 'Yes' : 'Indoor only'}</td>
                    <td>
                      <span className={m.placeholderSpec ? 'badge off' : 'badge'}>
                        {m.placeholderSpec ? 'PLACEHOLDER' : 'Confirmed'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card">
            <div className="row" style={{ display: 'flex', gap: 12, alignItems: 'flex-end' }}>
              <label style={{ flex: 1 }}>
                Version notes
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Confirmed CNC bed or coil gauge limits…"
                />
              </label>
              <button type="submit" className="btn">
                Save KB Version
              </button>
            </div>
          </div>
        </form>
      )}
    </Shell>
  );
}
