import {
  ModelNotImplementedError,
  type ModelProvider,
  type ModelProviderId,
  type ModelRequest,
  type ModelResponse,
  type ModelTask,
} from '@spc/shared';

/**
 * Stub providers: they only know whether an API key is present in the environment.
 * Real SDK/HTTP calls are intentionally not implemented yet.
 */
class StubProvider implements ModelProvider {
  constructor(
    readonly id: ModelProviderId,
    readonly model: string,
    readonly tasks: readonly ModelTask[],
    private readonly apiKey: string | undefined,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  generate(_request: ModelRequest): Promise<ModelResponse> {
    return Promise.reject(new ModelNotImplementedError(this.id));
  }
}

export interface ProviderKeys {
  gemini?: string;
  openai?: string;
  anthropic?: string;
}

export function createDefaultProviders(keys: ProviderKeys): ModelProvider[] {
  return [
    new StubProvider('gemini', 'gemini', ['pdf-brief-extraction'], keys.gemini),
    new StubProvider(
      'openai',
      'gpt-6.2-astra',
      ['pdf-brief-extraction', 'constraint-reasoning', 'prompt-compilation', 'dfm-remediation'],
      keys.openai,
    ),
    new StubProvider(
      'anthropic',
      'claude-opus-5.5',
      ['constraint-reasoning', 'prompt-compilation', 'dfm-remediation'],
      keys.anthropic,
    ),
  ];
}
