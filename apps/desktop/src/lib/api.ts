import type {
  ApiErrorBody,
  CadExportDto,
  CadOp,
  CadSessionDto,
  MaterialProfileDto,
  ProjectDto,
  RenderJobDto,
  RenderJobRequest,
  SampleStepDto,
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
  const json = (await res.json().catch(() => null)) as (ApiErrorBody & T) | null;
  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      json?.error?.code ?? 'error',
      json?.error?.message ?? res.statusText,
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
  applyOps: (token: string, projectId: string, sessionId: string, ops: CadOp[]) =>
    request<{ session: CadSessionDto }>(
      'POST',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/ops`,
      { token, body: { ops } },
    ),
  listSheets: (token: string, projectId: string, sessionId: string) =>
    request<{ exports: CadExportDto[] }>(
      'GET',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/sheets`,
      { token },
    ),
  exportSheet: (
    token: string,
    projectId: string,
    sessionId: string,
    body: Partial<SheetExportRequest>,
  ) =>
    request<{ export: CadExportDto; meta: Record<string, unknown> }>(
      'POST',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/sheets`,
      { token, body },
    ),
  listRenders: (token: string, projectId: string, sessionId: string) =>
    request<{ renders: RenderJobDto[] }>(
      'GET',
      `/v1/projects/${projectId}/cad/sessions/${sessionId}/renders`,
      { token },
    ),
  submitRender: (
    token: string,
    projectId: string,
    sessionId: string,
    body: Partial<RenderJobRequest>,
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
