import type {
  ImageGenerationRequest,
  ImageGenerationResponse,
  ModelProvider,
  ModelProviderId,
  ModelProviderInfo,
  ModelRequest,
  ModelResponse,
  ModelTask,
} from '@spc/shared';

export type RoutingTable = Record<ModelTask, ModelProviderId[]>;

/** Primary first, then fallbacks (see plan section 4). */
export const DEFAULT_ROUTING: RoutingTable = {
  'pdf-brief-extraction': ['gemini', 'openai', 'anthropic'],
  'constraint-reasoning': ['anthropic', 'openai', 'gemini'],
  'prompt-compilation': ['anthropic', 'openai', 'gemini'],
  'dfm-remediation': ['anthropic', 'openai', 'gemini'],
  'image-generation': ['gemini', 'openai'],
};

const ENV_VAR_BY_PROVIDER: Record<ModelProviderId, string> = {
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
};

export class NoProviderAvailableError extends Error {
  readonly code: 'model_not_configured' | 'model_request_failed';
  constructor(
    public readonly task: ModelTask,
    public readonly failures: string[],
    public readonly missingKeys: string[],
  ) {
    const keyHint =
      missingKeys.length > 0
        ? `Missing API keys: ${missingKeys.join(', ')}. Configure at least one key in services/api/.env.`
        : '';
    const detail = failures.length > 0 ? failures.join('; ') : 'no configured providers';
    super(`No model provider could handle "${task}" (${detail}). ${keyHint}`.trim());
    this.name = 'NoProviderAvailableError';
    this.code = failures.length === 0 ? 'model_not_configured' : 'model_request_failed';
  }
}

export class ModelRouter {
  private readonly byId: Map<ModelProviderId, ModelProvider>;

  constructor(
    providers: ModelProvider[],
    private readonly routing: RoutingTable = DEFAULT_ROUTING,
  ) {
    this.byId = new Map(providers.map((p) => [p.id, p]));
  }

  /** Configured providers for a task, in fallback order. */
  candidates(task: ModelTask, preferredProvider?: ModelProviderId | 'auto'): ModelProvider[] {
    let order = [...this.routing[task]];
    if (preferredProvider && preferredProvider !== 'auto') {
      order = [preferredProvider];
    }
    return order
      .map((id) => this.byId.get(id))
      .filter((p): p is ModelProvider => !!p && p.isConfigured() && p.tasks.includes(task));
  }

  missingKeysFor(task: ModelTask, preferredProvider?: ModelProviderId | 'auto'): string[] {
    const order =
      preferredProvider && preferredProvider !== 'auto' ? [preferredProvider] : this.routing[task];
    const missing: string[] = [];
    for (const id of order) {
      const p = this.byId.get(id);
      if (p && p.tasks.includes(task) && !p.isConfigured()) {
        missing.push(p.envVar ?? ENV_VAR_BY_PROVIDER[id]);
      } else if (!p) {
        missing.push(ENV_VAR_BY_PROVIDER[id]);
      }
    }
    return [...new Set(missing)];
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const failures: string[] = [];
    for (const provider of this.candidates(request.task)) {
      try {
        return await provider.generate(request);
      } catch (err) {
        failures.push(`${provider.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    throw new NoProviderAvailableError(request.task, failures, this.missingKeysFor(request.task));
  }

  async generateImage(request: ImageGenerationRequest): Promise<ImageGenerationResponse> {
    const failures: string[] = [];
    const list = this.candidates('image-generation', request.preferredProvider);
    for (const provider of list) {
      if (!provider.generateImage) continue;
      try {
        return await provider.generateImage(request);
      } catch (err) {
        failures.push(`${provider.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    throw new NoProviderAvailableError(
      'image-generation',
      failures,
      this.missingKeysFor('image-generation', request.preferredProvider),
    );
  }

  status(): ModelProviderInfo[] {
    return [...this.byId.values()].map((p) => ({
      id: p.id,
      model: p.model,
      resolvedModel: p.resolvedModel,
      configured: p.isConfigured(),
      supportsImageGeneration: typeof p.generateImage === 'function',
      envVar: p.envVar ?? ENV_VAR_BY_PROVIDER[p.id],
      tasks: [...p.tasks],
    }));
  }
}
