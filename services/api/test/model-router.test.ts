import { describe, expect, it } from 'vitest';
import {
  MissingApiKeyError,
  ModelProviderError,
  type ImageGenerationRequest,
  type ModelProvider,
  type ModelProviderId,
  type ModelRequest,
  type ModelTask,
} from '@spc/shared';
import {
  AnthropicProvider,
  createDefaultProviders,
  GeminiProvider,
  ModelRouter,
  NoProviderAvailableError,
  OpenAiProvider,
} from '../src/model-router';

function fake(
  id: ModelProviderId,
  opts: { configured?: boolean; fail?: boolean; tasks?: ModelTask[]; supportsImage?: boolean } = {},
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
    generateImage: opts.supportsImage
      ? async (_r: ImageGenerationRequest) => {
          if (opts.fail) throw new Error('image boom');
          return {
            provider: id,
            model: `${id}-image`,
            imageBase64: Buffer.from('png').toString('base64'),
            mimeType: 'image/png',
          };
        }
      : undefined,
  };
}

const request: ModelRequest = { task: 'constraint-reasoning', prompt: 'hi' };

describe('ModelRouter & Providers', () => {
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

  it('throws NoProviderAvailableError with missing env var names when keys are absent', async () => {
    const router = new ModelRouter(createDefaultProviders({}));
    await expect(router.generate(request)).rejects.toMatchObject({
      code: 'model_not_configured',
      missingKeys: expect.arrayContaining(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']),
    });
    await expect(
      router.generateImage({ prompt: 'lobby sign', references: [] }),
    ).rejects.toMatchObject({
      code: 'model_not_configured',
      missingKeys: expect.arrayContaining(['GEMINI_API_KEY', 'OPENAI_API_KEY']),
    });
  });

  it('throws MissingApiKeyError when calling an unconfigured provider directly', async () => {
    const gemini = new GeminiProvider(undefined);
    const openai = new OpenAiProvider(undefined);
    const anthropic = new AnthropicProvider(undefined);

    await expect(
      gemini.generate({ task: 'pdf-brief-extraction', prompt: 'x' }),
    ).rejects.toBeInstanceOf(MissingApiKeyError);
    await expect(openai.generate(request)).rejects.toBeInstanceOf(MissingApiKeyError);
    await expect(anthropic.generate(request)).rejects.toBeInstanceOf(MissingApiKeyError);
  });

  it('executes real HTTP formatting for Gemini, GPT-6.2 Astra, and Claude Opus 5.5 via injected fetch', async () => {
    const calls: string[] = [];

    const gemini = new GeminiProvider('g-key', {
      fetchFn: async (url, init) => {
        calls.push(String(url));
        const body = JSON.parse(String(init?.body));
        expect(body.contents[0].parts.length).toBeGreaterThanOrEqual(2);
        const isImage = String(url).includes('gemini-2.5-flash-image');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: isImage
                    ? [
                        { text: 'rendered sign' },
                        { inlineData: { mimeType: 'image/png', data: 'AQID' } },
                      ]
                    : [{ text: 'gemini-text-ok' }],
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    const openai = new OpenAiProvider('o-key', {
      fetchFn: async (url, init) => {
        calls.push(String(url));
        const isImage = String(url).includes('/images/');
        if (isImage) {
          return new Response(
            JSON.stringify({ data: [{ b64_json: 'BAUG', revised_prompt: 'clean sign' }] }),
            { status: 200 },
          );
        }
        const body = JSON.parse(String(init?.body));
        expect(body.model).toBe('gpt-6.2-astra');
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'gpt-astra-ok' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200 },
        );
      },
    });

    const anthropic = new AnthropicProvider('a-key', {
      fetchFn: async (url, init) => {
        calls.push(String(url));
        const body = JSON.parse(String(init?.body));
        expect(body.model).toBe('claude-opus-5.5');
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'claude-opus-ok' }],
            usage: { input_tokens: 12, output_tokens: 6 },
          }),
          { status: 200 },
        );
      },
    });

    const router = new ModelRouter([gemini, openai, anthropic]);

    const pdfRes = await router.generate({
      task: 'pdf-brief-extraction',
      prompt: 'extract',
      images: [{ mimeType: 'image/png', base64: 'AQID', role: 'pdf_page' }],
    });
    expect(pdfRes.provider).toBe('gemini');
    expect(pdfRes.text).toBe('gemini-text-ok');

    const reasonRes = await router.generate({ task: 'constraint-reasoning', prompt: 'dfm' });
    expect(reasonRes.provider).toBe('anthropic');
    expect(reasonRes.text).toBe('claude-opus-ok');

    const imgRes = await router.generateImage({
      prompt: 'halo sign on concrete',
      references: [{ mimeType: 'image/png', base64: 'AQID', role: 'site_photo' }],
    });
    expect(imgRes.provider).toBe('gemini');
    expect(imgRes.imageBase64).toBe('AQID');

    const openaiImg = await router.generateImage({
      prompt: 'halo sign on concrete',
      references: [],
      preferredProvider: 'openai',
    });
    expect(openaiImg.provider).toBe('openai');
    expect(openaiImg.imageBase64).toBe('BAUG');
    expect(calls.length).toBe(4);
  });

  it('wraps upstream HTTP failures as ModelProviderError and falls back across image providers', async () => {
    const failingGemini = new GeminiProvider('g-key', {
      fetchFn: async () =>
        new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 429 }),
    });
    await expect(
      failingGemini.generateImage({ prompt: 'sign', references: [] }),
    ).rejects.toBeInstanceOf(ModelProviderError);

    const workingOpenAi = new OpenAiProvider('o-key', {
      fetchFn: async () =>
        new Response(JSON.stringify({ data: [{ b64_json: 'QkFS' }] }), { status: 200 }),
    });
    const router = new ModelRouter([failingGemini, workingOpenAi]);
    const res = await router.generateImage({ prompt: 'sign', references: [] });
    expect(res.provider).toBe('openai');
    expect(res.imageBase64).toBe('QkFS');
  });

  it('exposes the planned model lineup including image capabilities and envVar names', () => {
    const status = new ModelRouter(createDefaultProviders({})).status();
    expect(status.map((p) => p.model).sort()).toEqual([
      'claude-opus-5.5',
      'gemini',
      'gpt-6.2-astra',
    ]);
    expect(status.find((p) => p.id === 'gemini')?.supportsImageGeneration).toBe(true);
    expect(status.find((p) => p.id === 'openai')?.supportsImageGeneration).toBe(true);
    expect(status.find((p) => p.id === 'anthropic')?.supportsImageGeneration).toBe(false);
    expect(status.find((p) => p.id === 'anthropic')?.envVar).toBe('ANTHROPIC_API_KEY');
  });

  it('distinguishes model_request_failed when configured provider errors', async () => {
    const router = new ModelRouter([fake('anthropic', { configured: true, fail: true })]);
    await expect(router.generate(request)).rejects.toBeInstanceOf(NoProviderAvailableError);
    await expect(router.generate(request)).rejects.toMatchObject({
      code: 'model_request_failed',
    });
  });
});
