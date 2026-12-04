import type {
  CadMetadata,
  CadOp,
  MaterialProfileDto,
  SampleStepDto,
  SheetExportRequest,
} from '@spc/shared';
import { AppError } from './errors';

export interface ComputeRenderJob {
  jobId: string;
  cacheKey: string;
  preset: string;
  width: number;
  height: number;
  samples: number;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progressPct: number;
  stage: string;
  cached: boolean;
  hasOutput: boolean;
  error: string | null;
}

export interface ComputeClient {
  getMaterials(): Promise<MaterialProfileDto[]>;
  getSamples(): Promise<SampleStepDto[]>;
  generateSample(sampleId: string): Promise<{
    filename: string;
    step: Buffer;
    glb: Buffer;
    sourceSha256: string;
    metadata: CadMetadata;
  }>;
  ingestStep(
    filename: string,
    step: Buffer,
  ): Promise<{ sourceSha256: string; metadata: CadMetadata; glb: Buffer }>;
  rebuildCad(
    sourceStep: Buffer,
    ops: CadOp[],
  ): Promise<{ sourceSha256: string; metadata: CadMetadata; step: Buffer; glb: Buffer }>;
  exportSheet(
    step: Buffer,
    appliedMaterials: Record<string, Record<string, unknown>>,
    options: SheetExportRequest,
  ): Promise<{ format: 'dxf' | 'pdf' | 'svg'; file: Buffer; meta: Record<string, unknown> }>;
  submitRender(input: {
    glb: Buffer;
    appliedMaterials: Record<string, Record<string, unknown>>;
    preset: string;
    width: number;
    height: number;
    samples: number;
  }): Promise<ComputeRenderJob>;
  getRenderJob(jobId: string): Promise<ComputeRenderJob>;
  cancelRenderJob(jobId: string): Promise<ComputeRenderJob>;
  getRenderResult(jobId: string): Promise<Buffer>;
}

export class HttpComputeClient implements ComputeClient {
  constructor(private readonly baseUrl: string) {}

  private async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          'content-type': 'application/json',
          ...(init?.headers ?? {}),
        },
      });
    } catch (err) {
      throw new AppError(
        503,
        'compute_unavailable',
        `CAD compute worker unreachable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!res.ok) {
      let detail = `Compute worker returned ${res.status}`;
      try {
        const body = (await res.json()) as { detail?: string };
        if (body.detail) detail = body.detail;
      } catch {
        // ignore JSON parse error
      }
      if (res.status >= 400 && res.status < 500) {
        throw new AppError(res.status, 'compute_error', detail);
      }
      throw new AppError(502, 'compute_error', detail);
    }

    return (await res.json()) as T;
  }

  async getMaterials(): Promise<MaterialProfileDto[]> {
    const res = await this.requestJson<{ materials: MaterialProfileDto[] }>('/materials');
    return res.materials;
  }

  async getSamples(): Promise<SampleStepDto[]> {
    const res = await this.requestJson<{ samples: SampleStepDto[] }>('/samples');
    return res.samples;
  }

  async generateSample(sampleId: string) {
    const res = await this.requestJson<{
      filename: string;
      stepBase64: string;
      glbBase64: string;
      sourceSha256: string;
      metadata: CadMetadata;
    }>('/samples/generate', {
      method: 'POST',
      body: JSON.stringify({ sampleId }),
    });
    return {
      filename: res.filename,
      step: Buffer.from(res.stepBase64, 'base64'),
      glb: Buffer.from(res.glbBase64, 'base64'),
      sourceSha256: res.sourceSha256,
      metadata: res.metadata,
    };
  }

  async ingestStep(filename: string, step: Buffer) {
    const res = await this.requestJson<{
      sourceSha256: string;
      metadata: CadMetadata;
      glbBase64: string;
    }>('/cad/ingest', {
      method: 'POST',
      body: JSON.stringify({ filename, stepBase64: step.toString('base64') }),
    });
    return {
      sourceSha256: res.sourceSha256,
      metadata: res.metadata,
      glb: Buffer.from(res.glbBase64, 'base64'),
    };
  }

  async rebuildCad(sourceStep: Buffer, ops: CadOp[]) {
    const res = await this.requestJson<{
      sourceSha256: string;
      metadata: CadMetadata;
      stepBase64: string;
      glbBase64: string;
    }>('/cad/rebuild', {
      method: 'POST',
      body: JSON.stringify({ sourceStepBase64: sourceStep.toString('base64'), ops }),
    });
    return {
      sourceSha256: res.sourceSha256,
      metadata: res.metadata,
      step: Buffer.from(res.stepBase64, 'base64'),
      glb: Buffer.from(res.glbBase64, 'base64'),
    };
  }

  async exportSheet(
    step: Buffer,
    appliedMaterials: Record<string, Record<string, unknown>>,
    options: SheetExportRequest,
  ) {
    const res = await this.requestJson<{
      format: 'dxf' | 'pdf' | 'svg';
      fileBase64: string;
      meta: Record<string, unknown>;
    }>('/cad/sheet', {
      method: 'POST',
      body: JSON.stringify({
        stepBase64: step.toString('base64'),
        appliedMaterials,
        options,
      }),
    });
    return {
      format: res.format,
      file: Buffer.from(res.fileBase64, 'base64'),
      meta: res.meta,
    };
  }

  async submitRender(input: {
    glb: Buffer;
    appliedMaterials: Record<string, Record<string, unknown>>;
    preset: string;
    width: number;
    height: number;
    samples: number;
  }): Promise<ComputeRenderJob> {
    const res = await this.requestJson<{ job: ComputeRenderJob }>('/render/jobs', {
      method: 'POST',
      body: JSON.stringify({
        glbBase64: input.glb.toString('base64'),
        appliedMaterials: input.appliedMaterials,
        preset: input.preset,
        width: input.width,
        height: input.height,
        samples: input.samples,
      }),
    });
    return res.job;
  }

  async getRenderJob(jobId: string): Promise<ComputeRenderJob> {
    const res = await this.requestJson<{ job: ComputeRenderJob }>(`/render/jobs/${jobId}`);
    return res.job;
  }

  async cancelRenderJob(jobId: string): Promise<ComputeRenderJob> {
    const res = await this.requestJson<{ job: ComputeRenderJob }>(`/render/jobs/${jobId}/cancel`, {
      method: 'POST',
    });
    return res.job;
  }

  async getRenderResult(jobId: string): Promise<Buffer> {
    const res = await fetch(`${this.baseUrl}/render/jobs/${jobId}/result`);
    if (!res.ok) {
      throw new AppError(
        res.status,
        'compute_error',
        `Failed to fetch render result (${res.status})`,
      );
    }
    return Buffer.from(await res.arrayBuffer());
  }
}
