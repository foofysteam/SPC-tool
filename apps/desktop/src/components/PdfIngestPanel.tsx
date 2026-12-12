import { useId, useState, type FormEvent } from 'react';
import type { AssetDto, PdfPageSummary } from '@spc/shared';

const MAX_EXTRACT_PAGES = 12;
export const MAX_CONCEPT_PDF_PAGES = 8;

interface Props {
  pdfAsset: AssetDto;
  assets: AssetDto[];
  onIngest: (pages: number[], synthesizeBrief: boolean) => Promise<number[]>;
  onRefresh: () => void;
  busy: boolean;
  extracting: boolean;
}

function parsePages(value: string): number[] | null {
  const tokens = value.split(',').map((token) => token.trim());
  if (!tokens.every((token) => /^\d+$/.test(token))) return null;
  const pages = tokens.map(Number);
  if (!pages.every((page) => Number.isSafeInteger(page) && page > 0)) return null;
  return [...new Set(pages)].sort((a, b) => a - b);
}

function PdfTables({ pages }: { pages: PdfPageSummary[] }) {
  const unavailable: number[] = [];
  const empty: number[] = [];
  const shortened: number[] = [];
  const tables = pages.flatMap(({ pageNumber, tableExtraction }) => {
    if (tableExtraction?.status === 'unavailable') unavailable.push(pageNumber);
    if (tableExtraction?.status !== 'complete') return [];
    if (tableExtraction.truncated) shortened.push(pageNumber);
    if (!tableExtraction.tables.length && !tableExtraction.truncated) empty.push(pageNumber);
    return tableExtraction.tables.map((table, index) => ({ ...table, pageNumber, index }));
  });
  if (!tables.length && !unavailable.length && !empty.length && !shortened.length) return null;

  const pageList = (numbers: number[]) =>
    `page${numbers.length === 1 ? '' : 's'} ${numbers.join(', ')}`;
  return (
    <div>
      <h4>Extracted tables</h4>
      {!!unavailable.length && (
        <p className="small muted">
          Table extraction unavailable on {pageList(unavailable)}. Other page details are still
          available.
        </p>
      )}
      {!!empty.length && (
        <p className="small muted">No supported tables detected on {pageList(empty)}.</p>
      )}
      {!!shortened.length && (
        <p className="small muted">Table excerpts were shortened on {pageList(shortened)}.</p>
      )}
      {!!tables.length && (
        <div
          className="pdf-table-scroll"
          role="region"
          aria-label="Extracted PDF table rows"
          tabIndex={0}
        >
          {tables.map(({ rows, pageNumber, index }) => (
            <table key={`${pageNumber}-${index}`}>
              <caption>
                Page {pageNumber} · Table {index + 1}
              </caption>
              <tbody>
                {rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      )}
    </div>
  );
}

export function PdfIngestPanel({ pdfAsset, assets, onIngest, onRefresh, busy, extracting }: Props) {
  const pdf = pdfAsset.metadata?.pdf;
  const [pageInput, setPageInput] = useState(pdf?.selectedPages.join(', ') ?? '');
  const [synthesize, setSynthesize] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const [extractError, setExtractError] = useState(false);
  const [notice, setNotice] = useState('');
  const [brokenLinks, setBrokenLinks] = useState<Record<number, string>>({});
  const descriptionId = useId();
  const inputErrorId = useId();
  const selected = parsePages(pageInput);
  const pending = !!pdf && selected?.join(',') !== pdf.selectedPages.join(',');

  function changePages(value: string) {
    setPageInput(value);
    setSelectionError('');
    setNotice('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setNotice('');
    setExtractError(false);
    if (!selected) {
      setSelectionError('Enter comma-separated page numbers, like 1, 2, 4.');
      return;
    }
    if (selected.length > MAX_EXTRACT_PAGES) {
      setSelectionError(`Select at most ${MAX_EXTRACT_PAGES} pages per extraction.`);
      return;
    }
    if (pdf && selected.some((page) => page > pdf.pageCount)) {
      setSelectionError(`Choose page numbers from 1 to ${pdf.pageCount}.`);
      return;
    }
    setSelectionError('');
    try {
      const actual = await onIngest(selected, synthesize);
      setPageInput(actual.join(', '));
      setNotice(
        actual.length === selected.length
          ? `Brief extracted from pages ${actual.join(', ')}.`
          : `Only pages ${actual.join(', ')} were found in this PDF and extracted.`,
      );
    } catch {
      setExtractError(true);
    }
  }

  const thumbnails = (pdf?.pages ?? []).map((p) => ({
    ...p,
    url: assets.find((a) => a.id === p.thumbnailAssetId)?.signedUrl ?? p.thumbnailUrl,
  }));
  const previewUnavailable = thumbnails.some((p) => p.url && brokenLinks[p.pageNumber] === p.url);

  return (
    <div className="pdf-panel">
      {pdf && (
        <p className="small muted">
          {pdf.pageCount} pages · {pdf.workerEngine}
        </p>
      )}
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        <label>
          Page numbers
          <input
            value={pageInput}
            disabled={busy}
            placeholder="e.g. 1, 2, 4"
            aria-describedby={selectionError ? `${descriptionId} ${inputErrorId}` : descriptionId}
            aria-invalid={!!selectionError}
            onChange={(e) => changePages(e.target.value)}
          />
        </label>
        <p id={descriptionId} className="small muted">
          Select up to {MAX_EXTRACT_PAGES} pages per extraction, or {MAX_CONCEPT_PDF_PAGES} to use
          the brief in Concepts. Editing the selection won’t change the saved brief.
        </p>
        {selectionError && (
          <p id={inputErrorId} className="concepts-error" role="alert">
            {selectionError}
          </p>
        )}
        <label className="chip-check">
          <input
            type="checkbox"
            checked={synthesize}
            disabled={busy}
            onChange={(e) => setSynthesize(e.target.checked)}
          />
          Use a model to summarize selected pages
        </label>
        <div className="row-wrap">
          <button type="submit" className="btn" disabled={busy}>
            {extracting ? 'Extracting brief…' : extractError ? 'Retry extraction' : 'Extract brief'}
          </button>
          {extracting && <span role="status">Extracting PDF pages…</span>}
        </div>
      </form>
      {extractError && (
        <p className="concepts-error" role="alert">
          Could not extract these pages. Check the selection and file, then retry. Any saved brief
          has not changed.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {pdf && (
        <>
          <div className="concepts-heading">
            <h3>Saved extraction · pages {pdf.selectedPages.join(', ')}</h3>
            {pending && (
              <p className="small muted">Selection changed. Extract it to replace this brief.</p>
            )}
            {pdf.selectedPages.length > MAX_CONCEPT_PDF_PAGES && (
              <p className="small muted">
                Extract a selection of up to {MAX_CONCEPT_PDF_PAGES} pages to use this brief in
                Concepts.
              </p>
            )}
          </div>
          {pdf.brief?.warning && (
            <p className="small muted" role="status">
              Model summary unavailable. The details below were extracted from the PDF.
            </p>
          )}
          <div className="pdf-meta-grid">
            <div>
              <strong>Detected swatches</strong>
              <div className="swatch-row">
                {!pdf.brief?.colorsHex?.length && (
                  <span className="muted small">None detected</span>
                )}
                {pdf.brief?.colorsHex?.map((hex) => (
                  <span key={hex} className="swatch-chip">
                    <span className="swatch-dot" style={{ backgroundColor: hex }} />
                    {hex}
                  </span>
                ))}
              </div>
            </div>
            <div className="small">
              <div>
                <strong>Fonts:</strong> {pdf.brief?.typography?.join(', ') || 'None detected'}
              </div>
              <div>
                <strong>Dimensions mentioned:</strong>{' '}
                {pdf.brief?.dimensionsMentioned?.join(', ') || 'None detected'}
              </div>
            </div>
          </div>
          <div>
            <p className="concepts-text">{pdf.brief?.summary || 'No text brief extracted.'}</p>
            {pdf.brief?.extractedBy && (
              <p className="small muted">Source: {pdf.brief.extractedBy}</p>
            )}
          </div>
          <PdfTables pages={pdf.pages} />
          {previewUnavailable && (
            <div className="concepts-error">
              <span role="alert">Some page previews are unavailable or their links expired.</span>{' '}
              <button
                type="button"
                className="btn ghost small-btn"
                disabled={busy}
                onClick={onRefresh}
              >
                Refresh page previews
              </button>
            </div>
          )}
          <div className="pdf-pages-grid">
            {thumbnails.map((p) => {
              const checked = selected?.includes(p.pageNumber) ?? false;
              return (
                <label key={p.pageNumber} className={`pdf-page-card${checked ? ' active' : ''}`}>
                  <span className="row-wrap">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => {
                        const next = new Set(selected ?? []);
                        if (checked) next.delete(p.pageNumber);
                        else next.add(p.pageNumber);
                        changePages([...next].sort((a, b) => a - b).join(', '));
                      }}
                    />
                    <strong>Page {p.pageNumber}</strong>
                  </span>
                  {p.url && brokenLinks[p.pageNumber] !== p.url && (
                    <img
                      src={p.url}
                      alt=""
                      loading="lazy"
                      onError={() =>
                        setBrokenLinks((prev) => ({ ...prev, [p.pageNumber]: p.url! }))
                      }
                    />
                  )}
                  {!!p.extractedColorsHex.length && (
                    <span className="small muted" aria-hidden="true">
                      {p.extractedColorsHex.slice(0, 3).join(' ')}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
