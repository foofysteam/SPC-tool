import { isDeepStrictEqual } from 'node:util';
import {
  cadComputeMetadataSchema,
  sheetComputeMetadataSchema,
  sheetExportFormatSchema,
  type CadMetadata,
  type CadOp,
  type MaterialProfileDto,
  type SampleStepDto,
  type SheetExportRequest,
  type SheetSnapshot,
} from '@spc/shared';
import { z } from 'zod';
import { AppError } from './errors';

const base64File = z.base64().min(4);
const ingestResponseSchema = z.object({
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  metadata: cadComputeMetadataSchema,
  glbBase64: base64File,
});
const rebuildResponseSchema = ingestResponseSchema.extend({ stepBase64: base64File });
const sampleResponseSchema = rebuildResponseSchema.extend({ filename: z.string().min(1) });
type WorkerOp = Exclude<CadOp, { type: 'part_spec' }>;
type SheetOptions = SheetExportRequest & SheetSnapshot;
const sheetResponseSchema = z.object({
  format: sheetExportFormatSchema,
  fileBase64: base64File,
  meta: sheetComputeMetadataSchema,
});

function invalidComputeResponse(path: string) {
  return new AppError(502, 'compute_invalid_response', `Invalid CAD worker response for ${path}.`);
}

export function matchesSheetSnapshot(
  meta: Record<string, unknown> | null,
  snapshot: SheetSnapshot,
) {
  return (
    meta?.modelRevision === snapshot.modelRevision &&
    isDeepStrictEqual(meta.partSchedule, snapshot.partSchedule)
  );
}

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
    ops: WorkerOp[],
  ): Promise<{ sourceSha256: string; metadata: CadMetadata; step: Buffer; glb: Buffer }>;
  exportSheet(
    step: Buffer,
    appliedMaterials: Record<string, Record<string, unknown>>,
    options: SheetOptions,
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

    try {
      return (await res.json()) as T;
    } catch {
      throw invalidComputeResponse(path);
    }
  }

  private async requestValidated<S extends z.ZodType>(
    path: string,
    schema: S,
    body: unknown,
  ): Promise<z.output<S>> {
    const raw = await this.requestJson<unknown>(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw invalidComputeResponse(path);
    return parsed.data as z.output<S>;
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
    const res = await this.requestValidated('/samples/generate', sampleResponseSchema, {
      sampleId,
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
    const res = await this.requestValidated('/cad/ingest', ingestResponseSchema, {
      filename,
      stepBase64: step.toString('base64'),
    });
    return {
      sourceSha256: res.sourceSha256,
      metadata: res.metadata,
      glb: Buffer.from(res.glbBase64, 'base64'),
    };
  }

  async rebuildCad(sourceStep: Buffer, ops: WorkerOp[]) {
    const res = await this.requestValidated('/cad/rebuild', rebuildResponseSchema, {
      sourceStepBase64: sourceStep.toString('base64'),
      ops,
    });
    if (res.metadata.appliedOpsCount !== ops.length) throw invalidComputeResponse('/cad/rebuild');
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
    options: SheetOptions,
  ) {
    const res = await this.requestValidated('/cad/sheet', sheetResponseSchema, {
      stepBase64: step.toString('base64'),
      appliedMaterials,
      options,
    });
    const { meta } = res;
    const modelSpace = options.format === 'dxf';
    if (
      !matchesSheetSnapshot(meta, options) ||
      meta.revision !== options.revision ||
      res.format !== options.format ||
      meta.format !== options.format ||
      meta.paperSize !== (modelSpace ? null : options.sheetSize) ||
      meta.artifactKind !== (modelSpace ? 'model_space_projection' : 'scaled_drawing') ||
      (modelSpace && meta.scaleRatio !== '1:1') ||
      meta.sheetMode !== options.purpose ||
      meta.projection !== options.projection ||
      (options.title !== undefined && meta.title !== options.title) ||
      Object.hasOwn(meta.views, 'iso') !== options.includeIsometric
    ) {
      throw invalidComputeResponse('/cad/sheet');
    }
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
