import { useState } from 'react';
import type {
  CadExportDto,
  CadSessionDto,
  SheetExportFormat,
  SheetExportRequest,
  SheetProjection,
  SheetSize,
} from '@spc/shared';

interface SheetExporterPanelProps {
  session: CadSessionDto;
  exportsList: CadExportDto[];
  canWrite: boolean;
  busy: boolean;
  svgPreview: string | null;
  onGenerateSheet: (opts: Partial<SheetExportRequest>) => Promise<void>;
  onPreviewSvg: (exp: CadExportDto) => Promise<void>;
  onDownloadBinary: (path: string, filename: string) => Promise<void>;
}

export function SheetExporterPanel({
  session,
  exportsList,
  canWrite,
  busy,
  svgPreview,
  onGenerateSheet,
  onPreviewSvg,
  onDownloadBinary,
}: SheetExporterPanelProps) {
  const [format, setFormat] = useState<SheetExportFormat>('svg');
  const [projection, setProjection] = useState<SheetProjection>('third_angle');
  const [sheetSize, setSheetSize] = useState<SheetSize>('A3');
  const [purpose, setPurpose] = useState<'permit' | 'fabrication'>('permit');
  const [title, setTitle] = useState(session.name);
  const [clientName, setClientName] = useState('SpaceCrafter Client');
  const [revision, setRevision] = useState('A');

  const handleExport = async () => {
    await onGenerateSheet({
      format,
      projection,
      sheetSize,
      purpose,
      includeIsometric: true,
      title,
      clientName,
      revision,
    });
  };

  return (
    <div className="studio-stack">
      <section className="studio-card">
        <h3>2D Orthographic Permit &amp; Fabrication Sheet</h3>
        <div className="grid-2">
          <label>
            Format
            <select value={format} onChange={(e) => setFormat(e.target.value as SheetExportFormat)}>
              <option value="svg">SVG (Preview + Vector)</option>
              <option value="pdf">PDF (Multi-view Sheet)</option>
              <option value="dxf">DXF (True 1:1 mm)</option>
            </select>
          </label>
          <label>
            Projection
            <select
              value={projection}
              onChange={(e) => setProjection(e.target.value as SheetProjection)}
            >
              <option value="third_angle">3rd Angle (US / ANSI)</option>
              <option value="first_angle">1st Angle (ISO)</option>
            </select>
          </label>
          <label>
            Sheet Size
            <select value={sheetSize} onChange={(e) => setSheetSize(e.target.value as SheetSize)}>
              <option value="A3">A3 Landscape</option>
              <option value="A2">A2 Landscape</option>
              <option value="A1">A1 Landscape</option>
              <option value="ANSI_C">ANSI C</option>
              <option value="ANSI_D">ANSI D</option>
            </select>
          </label>
          <label>
            Purpose
            <select
              value={purpose}
              onChange={(e) => setPurpose(e.target.value as 'permit' | 'fabrication')}
            >
              <option value="permit">Permit Submittal</option>
              <option value="fabrication">Shop Fabrication</option>
            </select>
          </label>
          <label>
            Drawing Title
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            Client / Revision
            <div className="grid-2">
              <input value={clientName} onChange={(e) => setClientName(e.target.value)} />
              <input value={revision} onChange={(e) => setRevision(e.target.value)} />
            </div>
          </label>
        </div>
        {canWrite && (
          <button
            type="button"
            className="btn small-btn"
            disabled={busy}
            onClick={() => void handleExport()}
          >
            Generate 2D Sheet
          </button>
        )}
      </section>

      {svgPreview && (
        <section className="studio-card">
          <h3>SVG Sheet Preview</h3>
          <div className="svg-preview" dangerouslySetInnerHTML={{ __html: svgPreview }} />
        </section>
      )}

      <section className="studio-card">
        <h3>Exported Sheets ({exportsList.length})</h3>
        {exportsList.length === 0 ? (
          <p className="muted small">No 2D drawings exported yet.</p>
        ) : (
          <ul className="op-list">
            {exportsList.map((exp) => (
              <li key={exp.id} className="op-item">
                <span>
                  <strong>{exp.format.toUpperCase()}</strong>{' '}
                  <span className="small muted">
                    {exp.sheetSize} · {exp.purpose}
                  </span>
                </span>
                <div className="row-gap">
                  {exp.format === 'svg' && (
                    <button
                      type="button"
                      className="btn ghost small-btn"
                      onClick={() => void onPreviewSvg(exp)}
                    >
                      Preview
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn ghost small-btn"
                    onClick={() => void onDownloadBinary(exp.downloadUrl, exp.filename)}
                  >
                    Download
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
