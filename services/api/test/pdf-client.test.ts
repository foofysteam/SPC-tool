import { afterEach, describe, expect, it, vi } from 'vitest';
import { DefaultPdfComputeClient, parsePdfResult } from '../src/compute/pdf-client';
import { formatPdfTableContext } from '../src/compute/pdf-table-context';
import { loadConfig } from '../src/config';
import { pdfFixture } from './reference-fixtures';

afterEach(() => vi.unstubAllGlobals());

describe('PDF worker client', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    COMPUTE_WORKER_URL: 'http://worker.internal:8100/',
  });
  const page = {
    pageNumber: 1,
    widthPt: 400,
    heightPt: 300,
    thumbnailBase64: 'test',
    textPreview: '',
    extractedColorsHex: [],
    fonts: [],
    imageCount: 0,
  };
  const workerResult = {
    workerEngine: 'fake-parser',
    pageCount: 1,
    selectedPages: [1],
    pages: [page],
    summary: { colorsHex: [], fonts: [], dimensionsMentioned: [], combinedText: '' },
  };

  it('accepts legacy results and preserves valid table rows with empty cells', () => {
    expect(parsePdfResult(workerResult, [1]).pages[0]?.tableExtraction).toBeUndefined();
    const tableExtraction = {
      status: 'complete',
      tables: [
        {
          rows: [
            ['Sign type', 'Finish'],
            ['Halo letters', null],
          ],
        },
      ],
      truncated: false,
    };
    expect(
      parsePdfResult({ ...workerResult, pages: [{ ...page, tableExtraction }] }, [1]).pages[0]
        ?.tableExtraction,
    ).toEqual(tableExtraction);
  });

  it('rejects table payloads past the worker bounds', () => {
    const tableExtraction = {
      status: 'complete',
      tables: [{ rows: [['x'.repeat(121)]] }],
      truncated: false,
    };
    expect(() =>
      parsePdfResult({ ...workerResult, pages: [{ ...page, tableExtraction }] }, [1]),
    ).toThrow(expect.objectContaining({ status: 502, code: 'compute_worker_error' }));
  });

  it('caps prompt excerpts without cutting through rows or exposing unavailable pages', () => {
    const row = Array(8).fill('X'.repeat(120));
    const context = formatPdfTableContext([
      { pageNumber: 1, tableExtraction: { status: 'unavailable' } },
      {
        pageNumber: 2,
        tableExtraction: {
          status: 'complete',
          tables: [{ rows: Array(12).fill(row) }],
          truncated: false,
        },
      },
    ]);
    expect(context.length).toBeLessThanOrEqual(3000);
    expect(context).not.toContain('Page 1');
    expect(context).toMatch(/^Page 2, table 1:/);
    const rows = context.split('\n').slice(1, -1);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((line) => line === JSON.stringify(row))).toBe(true);
    expect(context.endsWith('[Additional table rows omitted from this prompt.]')).toBe(true);
  });

  it('only sends bytes to the configured endpoint and never follows a redirect', async () => {
    const fetch = vi.fn(async () => {
      throw new Error('private worker address and path');
    });
    vi.stubGlobal('fetch', fetch);
    await expect(
      new DefaultPdfComputeClient(config).ingestPdf(pdfFixture(), [1]),
    ).rejects.toMatchObject({
      status: 503,
      code: 'compute_worker_unavailable',
      message: 'PDF extraction is temporarily unavailable. Please retry.',
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'http://worker.internal:8100/jobs/pdf-ingest',
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
    );
  });

  it('does not expose remote worker response diagnostics', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('Traceback: private machine path and document data', { status: 400 }),
    );
    await expect(new DefaultPdfComputeClient(config).ingestPdf(pdfFixture())).rejects.toMatchObject(
      {
        status: 422,
        code: 'pdf_ingest_failed',
        message: expect.stringMatching(/^This PDF or page selection could not be opened/),
      },
    );
  });

  it('rejects a malformed nominally successful worker response', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        workerEngine: 'fake-parser',
        pageCount: 1,
        selectedPages: [1],
        pages: [],
      }),
    );
    await expect(
      new DefaultPdfComputeClient(config).ingestPdf(pdfFixture(), [1]),
    ).rejects.toMatchObject({ status: 502, code: 'compute_worker_error' });
  });
});
