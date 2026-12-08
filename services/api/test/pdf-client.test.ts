import { afterEach, describe, expect, it, vi } from 'vitest';
import { DefaultPdfComputeClient } from '../src/compute/pdf-client';
import { loadConfig } from '../src/config';
import { pdfFixture } from './reference-fixtures';

afterEach(() => vi.unstubAllGlobals());

describe('PDF worker client', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    COMPUTE_WORKER_URL: 'http://worker.internal:8100/',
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
