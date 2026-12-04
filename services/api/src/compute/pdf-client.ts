import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from '../config';
import { AppError } from '../errors';

export interface ComputePdfPage {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  thumbnailBase64: string;
  textPreview: string;
  fullText: string;
  extractedColorsHex: string[];
  fonts: string[];
  imageCount: number;
  embeddedImages: Array<{
    ext: string;
    mimeType: string;
    width: number;
    height: number;
    base64: string;
  }>;
}

export interface ComputePdfResult {
  workerEngine: string;
  pageCount: number;
  selectedPages: number[];
  pages: ComputePdfPage[];
  summary: {
    colorsHex: string[];
    fonts: string[];
    dimensionsMentioned: string[];
    combinedText: string;
  };
}

export interface PdfComputeClient {
  ingestPdf(pdfBytes: Buffer, selectedPages?: number[]): Promise<ComputePdfResult>;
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
  throw new AppError(
    503,
    'compute_worker_unavailable',
    'Python compute package directory (services/compute) not found',
  );
}

export class DefaultPdfComputeClient implements PdfComputeClient {
  constructor(private readonly config: Config) {}

  async ingestPdf(pdfBytes: Buffer, selectedPages?: number[]): Promise<ComputePdfResult> {
    if (this.config.computeWorkerUrl) {
      const url = `${this.config.computeWorkerUrl.replace(/\/+$/, '')}/jobs/pdf-ingest`;
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            pdfBase64: pdfBytes.toString('base64'),
            ...(selectedPages && selectedPages.length > 0 ? { selectedPages } : {}),
          }),
        });
      } catch (err) {
        throw new AppError(
          503,
          'compute_worker_unavailable',
          `Cannot reach compute worker at ${url}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (!res.ok) {
        const msg = await res.text().catch(() => res.statusText);
        throw new AppError(502, 'compute_worker_error', `PDF compute worker failed: ${msg}`);
      }
      return (await res.json()) as ComputePdfResult;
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
      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

      child.on('error', (err) => {
        reject(
          new AppError(
            503,
            'compute_worker_unavailable',
            `Failed to launch Python PDF compute worker: ${err.message}`,
          ),
        );
      });

      child.on('close', (code) => {
        if (code !== 0) {
          const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
          const isMissingDep = stderr.includes('No module named') || stderr.includes('pymupdf');
          reject(
            new AppError(
              isMissingDep ? 503 : 422,
              isMissingDep ? 'compute_worker_unavailable' : 'pdf_ingest_failed',
              stderr || `PDF compute worker exited with code ${code}`,
            ),
          );
          return;
        }
        try {
          const raw = Buffer.concat(stdoutChunks).toString('utf8');
          resolve(JSON.parse(raw) as ComputePdfResult);
        } catch (err) {
          reject(
            new AppError(
              502,
              'compute_worker_error',
              `Invalid JSON from PDF compute worker: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        }
      });

      child.stdin.write(pdfBytes);
      child.stdin.end();
    });
  }
}
