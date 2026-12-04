import type {
  ApiErrorBody,
  AssetDto,
  AssetKind,
  AssetMetadata,
  ConceptDto,
  DfmCheckInput,
  DfmReport,
  GenerateConceptRequest,
  KbSnapshotDto,
  ModelProviderInfo,
  ProjectDto,
  ScaleCalibrationInput,
  ScaleCalibrationResult,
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
