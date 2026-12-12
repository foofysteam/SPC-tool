import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pdfTableExtractionSchema } from '@spc/shared';
import { z } from 'zod';
import type { Config } from '../config';
import { AppError } from '../errors';
import { readResponseBytes } from '../response-bytes';

const positiveInt = z.number().int().positive();
const pageSchema = z.object({
  pageNumber: positiveInt,
  widthPt: z.number().positive(),
  heightPt: z.number().positive(),
  thumbnailBase64: z.string().min(1),
  textPreview: z.string(),
  extractedColorsHex: z.array(z.string()),
  fonts: z.array(z.string()),
  imageCount: z.number().int().nonnegative(),
  tableExtraction: pdfTableExtractionSchema.optional(),
});
const resultSchema = z.object({
  workerEngine: z.string().min(1).max(100),
  pageCount: positiveInt,
  selectedPages: z.array(positiveInt).min(1).max(12),
  pages: z.array(pageSchema).min(1).max(12),
  summary: z.object({
    colorsHex: z.array(z.string()),
    fonts: z.array(z.string()),
    dimensionsMentioned: z.array(z.string()),
    combinedText: z.string(),
  }),
});
export type ComputePdfPage = z.infer<typeof pageSchema>;
export type ComputePdfResult = z.infer<typeof resultSchema>;

export interface PdfComputeClient {
  ingestPdf(pdfBytes: Buffer, selectedPages?: number[]): Promise<ComputePdfResult>;
}

const TIMEOUT_MS = 60_000;
// Includes embedded images returned by existing workers, though this client only needs thumbnails.
const MAX_RESPONSE_BYTES = 160 * 1024 * 1024;
const MAX_DIAGNOSTICS_BYTES = 8 * 1024;
const PDF_ERRORS = {
  compute_worker_unavailable: 'PDF extraction is temporarily unavailable. Please retry.',
  compute_worker_error: 'PDF extraction could not finish. Please retry.',
  pdf_ingest_failed:
    'This PDF or page selection could not be opened. Check the page numbers or re-export an unlocked PDF and try again.',
};
type PdfErrorCode = keyof typeof PDF_ERRORS;

export function pdfErrorMessage(code: string): string {
  return Object.hasOwn(PDF_ERRORS, code)
    ? PDF_ERRORS[code as PdfErrorCode]
    : PDF_ERRORS.compute_worker_error;
}

function pdfError(status: number, code: PdfErrorCode, cause?: unknown): AppError {
  const err = new AppError(status, code, PDF_ERRORS[code]);
  if (cause !== undefined) err.cause = cause;
  return err;
}

export function parsePdfResult(raw: unknown, requested?: number[]): ComputePdfResult {
  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) throw pdfError(502, 'compute_worker_error', parsed.error);
  const { pageCount, selectedPages, pages } = parsed.data;
  const expected = requested?.length
    ? [...new Set(requested)].sort((a, b) => a - b)
    : Array.from({ length: Math.min(pageCount, 12) }, (_, i) => i + 1);
  if (expected.some((page) => page > pageCount)) {
    throw pdfError(422, 'pdf_ingest_failed');
  }
  if (
    pages.length !== expected.length ||
    selectedPages.length !== expected.length ||
    expected.some((page, i) => selectedPages[i] !== page || pages[i]?.pageNumber !== page)
  ) {
    throw pdfError(
      502,
      'compute_worker_error',
      new Error('Unexpected page selection in PDF worker response'),
    );
  }
  return parsed.data;
}

function decodeResult(bytes: Buffer, selected?: number[]): ComputePdfResult {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw pdfError(502, 'compute_worker_error', err);
  }
  return parsePdfResult(raw, selected);
}

function findComputeRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'services', 'compute', 'spc_compute');
    if (existsSync(candidate)) return path.join(dir, 'services', 'compute');
    const sibling = path.join(dir, 'compute', 'spc_compute');
    if (existsSync(sibling)) return path.join(dir, 'compute');
    dir = path.dirname(dir);
  }
  throw pdfError(
    503,
    'compute_worker_unavailable',
    new Error('PDF compute package directory not found'),
  );
}

export class DefaultPdfComputeClient implements PdfComputeClient {
  constructor(private readonly config: Config) {}

  async ingestPdf(pdfBytes: Buffer, selectedPages?: number[]): Promise<ComputePdfResult> {
    if (this.config.computeWorkerUrl) {
      const url = `${this.config.computeWorkerUrl.replace(/\/+$/, '')}/jobs/pdf-ingest`;
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            pdfBase64: pdfBytes.toString('base64'),
            ...(selectedPages && selectedPages.length > 0 ? { selectedPages } : {}),
          }),
        });
      } catch (err) {
        throw pdfError(503, 'compute_worker_unavailable', err);
      }
      if (!res.ok) {
        const cause = new Error(`PDF worker returned HTTP ${res.status}`);
        await res.body?.cancel().catch(() => undefined);
        if (res.status === 400 || res.status === 422)
          throw pdfError(422, 'pdf_ingest_failed', cause);
        if (res.status === 503) throw pdfError(503, 'compute_worker_unavailable', cause);
        throw pdfError(502, 'compute_worker_error', cause);
      }
      const bytes = await readResponseBytes(
        res,
        MAX_RESPONSE_BYTES,
        () => new Error('PDF worker response exceeds size limit'),
      ).catch((err) => {
        throw pdfError(
          signal.aborted ? 503 : 502,
          signal.aborted ? 'compute_worker_unavailable' : 'compute_worker_error',
          err,
        );
      });
      return decodeResult(bytes, selectedPages);
    }

    const computeRoot = findComputeRoot();
    const args = ['-m', 'spc_compute.cli', 'pdf-ingest', '--input', '-'];
    if (selectedPages && selectedPages.length > 0) {
      args.push('--pages', selectedPages.join(','));
    }

    return new Promise<ComputePdfResult>((resolve, reject) => {
      const child = spawn(this.config.pythonBin, args, {
        cwd: computeRoot,
        env: {
          ...process.env,
          PYTHONPATH: [computeRoot, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let outputBytes = 0;
      let diagnosticBytes = 0;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(pdfError(503, 'compute_worker_unavailable', new Error('PDF worker timed out')));
      }, TIMEOUT_MS);
      child.stdout.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > MAX_RESPONSE_BYTES) {
          child.kill('SIGKILL');
          reject(
            pdfError(
              502,
              'compute_worker_error',
              new Error('PDF worker response exceeds size limit'),
            ),
          );
        } else {
          stdoutChunks.push(chunk);
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        const remaining = MAX_DIAGNOSTICS_BYTES - diagnosticBytes;
        if (remaining > 0) stderrChunks.push(chunk.subarray(0, remaining));
        diagnosticBytes += chunk.length;
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(pdfError(503, 'compute_worker_unavailable', err));
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
          const cause = new Error(stderr || `PDF compute worker exited with code ${code}`);
          if (/No module named|ImportError/.test(stderr)) {
            reject(pdfError(503, 'compute_worker_unavailable', cause));
          } else if (code === null) {
            reject(pdfError(502, 'compute_worker_error', cause));
          } else {
            reject(pdfError(422, 'pdf_ingest_failed', cause));
          }
          return;
        }
        try {
          resolve(decodeResult(Buffer.concat(stdoutChunks), selectedPages));
        } catch (err) {
          reject(err);
        }
      });

      // A worker that exits before reading stdin may raise EPIPE; close provides the error classification.
      child.stdin.on('error', () => undefined);
      child.stdin.end(pdfBytes);
    });
  }
}
