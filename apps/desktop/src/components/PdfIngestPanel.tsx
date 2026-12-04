import { useState } from 'react';
import type { AssetDto } from '@spc/shared';

interface Props {
  pdfAsset: AssetDto;
  selectedPages: number[];
  onTogglePage: (pageNum: number) => void;
  onIngest: (assetId: string, pages?: number[]) => Promise<void>;
  busy: boolean;
}

export function PdfIngestPanel({ pdfAsset, selectedPages, onTogglePage, onIngest, busy }: Props) {
  const [pageInput, setPageInput] = useState('');
  const pdf = pdfAsset.metadata?.pdf;

  function parsePages(): number[] | undefined {
    const nums = pageInput
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1);
    return nums.length > 0 ? nums : undefined;
  }

  return (
    <div className="pdf-panel">
      <div className="row-between">
        <div>
          <strong>{pdfAsset.filename}</strong>
          <span className="muted small" style={{ marginLeft: 8 }}>
            {pdf ? `${pdf.pageCount} page(s) · ${pdf.workerEngine}` : 'Not yet ingested'}
          </span>
        </div>
        <div className="row-wrap">
          <input
            placeholder="Pages e.g. 1,2,4"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            style={{ width: 130 }}
          />
          <button
            type="button"
            className="btn small-btn"
            disabled={busy}
            onClick={() => void onIngest(pdfAsset.id, parsePages())}
          >
            {busy ? 'Ingesting PDF…' : pdf ? 'Re-ingest PDF' : 'Ingest PDF'}
          </button>
        </div>
      </div>

      {pdf && (
        <>
          {pdf.brief?.warning && (
            <div className="warn-box small" role="status">
              <strong>Compute extracted text/swatches; AI synthesis skipped:</strong>{' '}
              {pdf.brief.warning}
            </div>
          )}

          <div className="pdf-meta-grid">
            <div>
              <div className="muted small">Detected Swatches</div>
              <div className="swatch-row">
                {(pdf.brief?.colorsHex ?? []).length === 0 && (
                  <span className="muted small">None</span>
                )}
                {(pdf.brief?.colorsHex ?? []).map((hex) => (
                  <span key={hex} className="swatch-chip" title={hex}>
                    <span className="swatch-dot" style={{ background: hex }} />
                    {hex}
                  </span>
                ))}
              </div>
            </div>
            <div>
              <div className="muted small">Fonts &amp; Dimensions</div>
              <div className="small">
                Fonts: {(pdf.brief?.typography ?? []).join(', ') || '—'} · Dims:{' '}
                {(pdf.brief?.dimensionsMentioned ?? []).join(', ') || '—'}
              </div>
            </div>
          </div>

          <div className="small muted" style={{ marginTop: 6 }}>
            Brief: {pdf.brief?.summary ?? 'No text brief extracted.'}
          </div>

          <div className="pdf-pages-grid">
            {pdf.pages.map((p) => {
              const checked = selectedPages.includes(p.pageNumber);
              return (
                <label
                  key={p.pageNumber}
                  className={checked ? 'pdf-page-card active' : 'pdf-page-card'}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onTogglePage(p.pageNumber)}
                  />
                  {p.thumbnailUrl && <img src={p.thumbnailUrl} alt={`Page ${p.pageNumber}`} />}
                  <div className="small">
                    <strong>Page {p.pageNumber}</strong>
                    <span className="muted"> · {p.extractedColorsHex.slice(0, 3).join(' ')}</span>
                  </div>
                </label>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
