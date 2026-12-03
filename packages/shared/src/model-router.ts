export type ModelProviderId = 'gemini' | 'openai' | 'anthropic';

export type ModelTask =
  'pdf-brief-extraction' | 'constraint-reasoning' | 'prompt-compilation' | 'dfm-remediation';

export interface ModelRequest {
  task: ModelTask;
  prompt: string;
  system?: string;
  /** Tenant used for per-tenant cost tracking (later). */
  orgId?: string | null;
}

export interface ModelResponse {
  provider: ModelProviderId;
  model: string;
  text: string;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface ModelProviderInfo {
  id: ModelProviderId;
  model: string;
  configured: boolean;
  tasks: ModelTask[];
}

export interface ModelProvider {
  readonly id: ModelProviderId;
  readonly model: string;
  readonly tasks: readonly ModelTask[];
  isConfigured(): boolean;
  generate(request: ModelRequest): Promise<ModelResponse>;
}

export class ModelNotImplementedError extends Error {
  constructor(provider: ModelProviderId) {
    super(`Provider "${provider}" is a stub: real API calls are not implemented yet.`);
    this.name = 'ModelNotImplementedError';
  }
}
