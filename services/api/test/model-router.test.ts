import { describe, expect, it } from 'vitest';
import {
  ModelNotImplementedError,
  type ModelProvider,
  type ModelProviderId,
  type ModelRequest,
  type ModelTask,
} from '@spc/shared';
import { createDefaultProviders, ModelRouter, NoProviderAvailableError } from '../src/model-router';

function fake(
  id: ModelProviderId,
  opts: { configured?: boolean; fail?: boolean; tasks?: ModelTask[] } = {},
): ModelProvider {
  return {
    id,
    model: `${id}-model`,
    tasks: opts.tasks ?? ['constraint-reasoning'],
    isConfigured: () => opts.configured ?? true,
    generate: async (_r: ModelRequest) => {
      if (opts.fail) throw new Error('boom');
      return { provider: id, model: `${id}-model`, text: 'ok' };
    },
  };
}

const request: ModelRequest = { task: 'constraint-reasoning', prompt: 'hi' };

describe('ModelRouter', () => {
  it('routes to the primary provider for a task', async () => {
    const router = new ModelRouter([fake('openai'), fake('anthropic')]);
    expect((await router.generate(request)).provider).toBe('anthropic');
  });

  it('falls back when the primary fails or is not configured', async () => {
    const failing = new ModelRouter([fake('openai'), fake('anthropic', { fail: true })]);
    expect((await failing.generate(request)).provider).toBe('openai');
    const unconfigured = new ModelRouter([
      fake('openai'),
      fake('anthropic', { configured: false }),
    ]);
    expect((await unconfigured.generate(request)).provider).toBe('openai');
  });

  it('throws a clear error when nothing can serve the task', async () => {
    const router = new ModelRouter([fake('openai', { configured: false })]);
    await expect(router.generate(request)).rejects.toBeInstanceOf(NoProviderAvailableError);
  });

  it('default providers read keys from config and are stubs without real calls', async () => {
    const providers = createDefaultProviders({ anthropic: 'test-key' });
    const router = new ModelRouter(providers);
    expect(router.status().find((p) => p.id === 'anthropic')?.configured).toBe(true);
    expect(router.status().find((p) => p.id === 'openai')?.configured).toBe(false);
    const anthropic = providers.find((p) => p.id === 'anthropic')!;
    await expect(anthropic.generate(request)).rejects.toBeInstanceOf(ModelNotImplementedError);
    await expect(router.generate(request)).rejects.toThrow(/stub/);
  });

  it('exposes the planned model lineup', () => {
    const status = new ModelRouter(createDefaultProviders({})).status();
    expect(status.map((p) => p.model).sort()).toEqual([
      'claude-opus-5.5',
      'gemini',
      'gpt-6.2-astra',
    ]);
  });
});
