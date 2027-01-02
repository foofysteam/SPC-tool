export type ModelProviderId = 'gemini' | 'openai' | 'anthropic';

export type ModelTask =
  | 'pdf-brief-extraction'
  | 'constraint-reasoning'
  | 'prompt-compilation'
  | 'dfm-remediation'
  | 'image-generation';

export type ModelImageRole = 'site_photo' | 'site_mask' | 'brand_logo' | 'style_ref' | 'pdf_page';

export interface ModelImageInput {
  mimeType: string;
  base64: string;
  label?: string;
  role?: ModelImageRole;
}

export interface ModelRequest {
  task: ModelTask;
  prompt: string;
  system?: string;
  images?: ModelImageInput[];
  temperature?: number;
  maxTokens?: number;
  /** Tenant used for per-tenant cost tracking. */
  orgId?: string | null;
}

export interface ModelResponse {
  provider: ModelProviderId;
  model: string;
  text: string;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface ImageGenerationRequest {
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
  references?: ModelImageInput[];
  preferredProvider?: ModelProviderId | 'auto';
  orgId?: string | null;
}

export interface ImageGenerationResponse {
  provider: ModelProviderId;
  model: string;
  imageBase64: string;
  mimeType: string;
  revisedPrompt?: string;
}

export interface ModelProviderInfo {
  id: ModelProviderId;
  model: string;
  resolvedModel?: string;
  configured: boolean;
  supportsImageGeneration: boolean;
  envVar: string;
  tasks: ModelTask[];
}

export interface ModelProvider {
  readonly id: ModelProviderId;
  readonly model: string;
  readonly resolvedModel?: string;
  readonly envVar?: string;
  readonly tasks: readonly ModelTask[];
  isConfigured(): boolean;
  generate(request: ModelRequest): Promise<ModelResponse>;
  generateImage?(request: ImageGenerationRequest): Promise<ImageGenerationResponse>;
}

export class MissingApiKeyError extends Error {
  readonly code = 'model_key_missing';
  constructor(
    public readonly provider: ModelProviderId,
    public readonly envVar: string,
  ) {
    super(`API key for "${provider}" is not configured (set ${envVar} in the API environment).`);
    this.name = 'MissingApiKeyError';
  }
}

export class ModelProviderError extends Error {
  constructor(
    public readonly provider: ModelProviderId,
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'ModelProviderError';
  }
}

export class ModelNotImplementedError extends Error {
  constructor(provider: ModelProviderId) {
    super(`Provider "${provider}" does not implement the requested capability.`);
    this.name = 'ModelNotImplementedError';
  }
}
