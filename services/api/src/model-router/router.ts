import type {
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
  'pdf-brief-extraction': ['gemini', 'openai'],
  'constraint-reasoning': ['anthropic', 'openai'],
  'prompt-compilation': ['anthropic', 'openai'],
  'dfm-remediation': ['anthropic', 'openai'],
};

export class NoProviderAvailableError extends Error {
  constructor(task: ModelTask, failures: string[]) {
    super(
      `No model provider could handle task "${task}"${failures.length ? `: ${failures.join('; ')}` : ' (none configured)'}`,
    );
    this.name = 'NoProviderAvailableError';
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
  candidates(task: ModelTask): ModelProvider[] {
    return this.routing[task]
      .map((id) => this.byId.get(id))
      .filter((p): p is ModelProvider => !!p && p.isConfigured() && p.tasks.includes(task));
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
    throw new NoProviderAvailableError(request.task, failures);
  }

  status(): ModelProviderInfo[] {
    return [...this.byId.values()].map((p) => ({
      id: p.id,
      model: p.model,
      configured: p.isConfigured(),
      tasks: [...p.tasks],
    }));
  }
}
