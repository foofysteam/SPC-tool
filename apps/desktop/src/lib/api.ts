import type {
  ApiErrorBody,
  AssetDto,
  AssetKind,
  AssetMetadata,
  CadExportDto,
  CadOp,
  CadRevisionPrecondition,
  CadSessionDto,
  ConceptDto,
  ImageDesignProposalDto,
  BuildImageDesignInput,
  CreateScratchDesignInput,
  ProposeImageDesignInput,
  DfmCheckInput,
  DfmReport,
  GenerateConceptRequest,
  KbSnapshotDto,
  MaterialProfileDto,
  ModelProviderInfo,
  ProjectDto,
  RenderJobDto,
  RenderJobRequest,
  SampleStepDto,
  ScaleCalibrationInput,
  ScaleCalibrationResult,
  SheetExportRequest,
  TokenPair,
} from '@spc/shared';
import { API_URL } from './config';
import { getDeviceId, getDeviceName } from './device';

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly missingKeys?: string[],
    public readonly concept?: ConceptDto,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export class NetworkError extends Error {
  constructor() {
    super('Cannot reach the SpaceCrafter server. Check your connection.');
    this.name = 'NetworkError';
  }
}

async function request<T>(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new NetworkError();
  }
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => null)) as
    | (ApiErrorBody & {
        error?: { code?: string; message?: string; missingKeys?: string[] };
        concept?: ConceptDto;
      } & T)
    | null;
  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      json?.error?.code ?? 'error',
      json?.error?.message ?? res.statusText,
      json?.error?.missingKeys,
      json?.concept,
    );
  }
  return json as T;
}

async function requestBinary(path: string, token: string): Promise<ArrayBuffer> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
  } catch {
    throw new NetworkError();
  }
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiRequestError(
      res.status,
      json?.error?.code ?? 'error',
      json?.error?.message ?? res.statusText,
    );
  }
  return res.arrayBuffer();
}

export const authApi = {
  login: (email: string, password: string) =>
    request<TokenPair>('POST', '/v1/auth/login', {
      body: { email, password, deviceId: getDeviceId(), deviceName: getDeviceName() },
    }),
  refresh: (refreshToken: string) =>
    request<TokenPair>('POST', '/v1/auth/refresh', {
      body: { refreshToken, deviceId: getDeviceId() },
    }),
  logout: (refreshToken: string) =>
    request<void>('POST', '/v1/auth/logout', { body: { refreshToken } }),
  changePassword: (token: string, currentPassword: string, newPassword: string) =>
    request<void>('POST', '/v1/auth/change-password', {
      token,
      body: { currentPassword, newPassword },
    }),
};

export const projectsApi = {
  list: (token: string) => request<{ projects: ProjectDto[] }>('GET', '/v1/projects', { token }),
};

export const kbApi = {
  get: (token: string) => request<{ kb: KbSnapshotDto }>('GET', '/v1/kb', { token }),
};

export const modelsApi = {
  status: (token: string) =>
    request<{ providers: ModelProviderInfo[] }>('GET', '/v1/models/status', { token }),
};

export const dfmApi = {
  validate: (
    token: string,
    projectId: string,
    input: DfmCheckInput & { includeAiRemediation?: boolean },
  ) =>
    request<{ kbVersion: number; report: DfmReport }>(
      'POST',
      `/v1/projects/${projectId}/dfm/validate`,
      { token, body: input },
    ),
};

export const assetsApi = {
  list: (token: string, projectId: string) =>
    request<{ assets: AssetDto[] }>('GET', `/v1/projects/${projectId}/assets`, { token }),
  uploadDirect: (
    token: string,
    projectId: string,
    input: {
      kind: AssetKind;
      filename: string;
      mimeType: string;
      dataBase64: string;
      widthPx?: number;
      heightPx?: number;
    },
  ) =>
    request<{ asset: AssetDto }>('POST', `/v1/projects/${projectId}/assets`, {
      token,
      body: input,
    }),
  ingestPdf: (
    token: string,
    projectId: string,
    assetId: string,
    input: { selectedPages?: number[]; synthesizeBrief?: boolean } = {},
  ) =>
    request<{ asset: AssetDto; pdf: NonNullable<AssetMetadata['pdf']> }>(
      'POST',
      `/v1/projects/${projectId}/assets/${assetId}/ingest-pdf`,
      { token, body: input },
    ),
  calibrate: (token: string, projectId: string, assetId: string, input: ScaleCalibrationInput) =>
    request<{
      asset: AssetDto;
      calibration: ScaleCalibrationResult;
      artifacts: { svgAsset: AssetDto | null; dxfAsset: AssetDto | null };
    }>('POST', `/v1/projects/${projectId}/assets/${assetId}/calibrate`, {
      token,
      body: input,
    }),
  delete: (token: string, projectId: string, assetId: string) =>
    request<void>('DELETE', `/v1/projects/${projectId}/assets/${assetId}`, { token }),
};

export const conceptsApi = {
  list: (token: string, projectId: string) =>
    request<{ concepts: ConceptDto[] }>('GET', `/v1/projects/${projectId}/concepts`, { token }),
  generate: (token: string, projectId: string, input: GenerateConceptRequest) =>
    request<{ concept: ConceptDto }>('POST', `/v1/projects/${projectId}/concepts/generate`, {
      token,
      body: input,
    }),
};

export const imageDesignApi = {
  propose: (token: string, projectId: string, body: ProposeImageDesignInput) =>
    request<{ proposal: ImageDesignProposalDto }>(
      'POST',
      `/v1/projects/${projectId}/image-designs/propose`,
      { token, body },
    ),
  build: (token: string, projectId: string, body: BuildImageDesignInput) =>
    request<{ session: CadSessionDto; notice: string }>(
      'POST',
      `/v1/projects/${projectId}/image-designs/build`,
      { token, body },
    ),
  scratch: (token: string, projectId: string, body: CreateScratchDesignInput) =>
    request<{ session: CadSessionDto; notice: string }>(
      'POST',
      `/v1/projects/${projectId}/designs/scratch`,
      { token, body },
    ),
};

export const cadApi = {
  getMaterials: (token: string) =>
    request<{ materials: MaterialProfileDto[] }>('GET', '/v1/cad/materials', { token }),
  getSamples: (token: string) =>
    request<{ samples: SampleStepDto[] }>('GET', '/v1/cad/samples', { token }),
  listSessions: (token: string, projectId: string) =>
    request<{ sessions: CadSessionDto[] }>('GET', `/v1/projects/${projectId}/cad/sessions`, {
      token,
    }),
  createSampleSession: (
    token: string,
    projectId: string,
    body: { sampleId: string; name?: string },
  ) =>
    request<{ session: CadSessionDto }>('POST', `/v1/projects/${projectId}/cad/sessions/sample`, {
      token,
      body,
    }),
  uploadStepSession: (
    token: string,
    projectId: string,
    body: { name: string; filename: string; stepBase64: string },
  ) =>
    request<{ session: CadSessionDto }>('POST', `/v1/projects/${projectId}/cad/sessions`, {
      token,
      body,
    }),
  applyOps: (
    token: string,
    projectId: string,
    sessionId: string,
    ops: CadOp[],
    expectedRevision?: string,
  ) =>
    request<{ session: CadSessionDto }>(
      'POST',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/ops`,
      { token, body: { ops, expectedRevision } },
    ),
  listSheets: (token: string, projectId: string, sessionId: string, revision?: string) =>
    request<{ exports: CadExportDto[] }>(
      'GET',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/sheets${revision ? `?revision=${encodeURIComponent(revision)}` : ''}`,
      { token },
    ),
  exportSheet: (
    token: string,
    projectId: string,
    sessionId: string,
    body: Partial<SheetExportRequest & CadRevisionPrecondition>,
  ) =>
    request<{ export: CadExportDto; meta: Record<string, unknown> }>(
      'POST',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/sheets`,
      { token, body },
    ),
  listRenders: (token: string, projectId: string, sessionId: string, revision?: string) =>
    request<{ renders: RenderJobDto[] }>(
      'GET',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/renders${revision ? `?revision=${encodeURIComponent(revision)}` : ''}`,
      { token },
    ),
  submitRender: (
    token: string,
    projectId: string,
    sessionId: string,
    body: Partial<RenderJobRequest & CadRevisionPrecondition>,
  ) =>
    request<{ render: RenderJobDto }>(
      'POST',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/renders`,
      { token, body },
    ),
  getRenderJob: (token: string, projectId: string, sessionId: string, jobId: string) =>
    request<{ render: RenderJobDto }>(
      'GET',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/renders/${jobId}`,
      { token },
    ),
  cancelRenderJob: (token: string, projectId: string, sessionId: string, jobId: string) =>
    request<{ render: RenderJobDto }>(
      'POST',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/renders/${jobId}/cancel`,
      { token },
    ),
  fetchBinary: requestBinary,
};
