import { describe, expect, it, vi } from 'vitest';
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
    await expect(gemini.generateImage({ prompt: 'x' })).rejects.toBeInstanceOf(MissingApiKeyError);
    await expect(openai.generateImage({ prompt: 'x' })).rejects.toBeInstanceOf(MissingApiKeyError);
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
    expect(await openai.generate(request)).toMatchObject({
      model: 'gpt-6.2-astra',
      text: 'gpt-astra-ok',
      usage: { inputTokens: 10, outputTokens: 5 },
    });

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
    expect(calls.length).toBe(5);
  });

  it('uses the Gemini image model override and sends labeled references and mask inline', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(
        'https://generativelanguage.googleapis.com/v1beta/models/custom-gemini-image:generateContent',
      );
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('g-key');
      expect(JSON.parse(String(init?.body))).toEqual({
        contents: [
          {
            role: 'user',
            parts: [
              { text: 'sign\n\nNegative constraints: reflections' },
              { text: 'Reference image (site_photo: lobby):' },
              { inlineData: { mimeType: 'image/jpeg', data: 'AQID' } },
              { text: 'Reference image (site_mask):' },
              { inlineData: { mimeType: 'image/png', data: 'BAUG' } },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ['IMAGE', 'TEXT'],
          imageConfig: { aspectRatio: '4:3' },
        },
      });
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                { text: 'rendered sign' },
                { inlineData: { mimeType: 'image/webp', data: 'BwgJ' } },
              ],
            },
          },
        ],
      });
    });
    const provider = new GeminiProvider('g-key', { imageModel: 'custom-gemini-image', fetchFn });
    await expect(
      provider.generateImage({
        prompt: 'sign',
        negativePrompt: 'reflections',
        aspectRatio: '4:3',
        references: [
          { role: 'site_photo', label: 'lobby', mimeType: 'image/jpeg', base64: 'AQID' },
          { role: 'site_mask', mimeType: 'image/png', base64: 'BAUG' },
        ],
      }),
    ).resolves.toEqual({
      provider: 'gemini',
      model: 'custom-gemini-image',
      imageBase64: 'BwgJ',
      mimeType: 'image/webp',
      revisedPrompt: 'rendered sign',
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('uploads OpenAI references in image[] order with a separate site mask', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith('data:')) return new Response();
      expect(String(url)).toBe('https://api.openai.com/v1/images/edits');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer o-key');
      const form = await new Request(url, init).formData();
      expect(form.get('model')).toBe('custom-openai-image');
      expect(String(form.get('prompt')).replaceAll('\r\n', '\n')).toBe(
        'sign\n\nAvoid: reflections',
      );
      expect(form.get('size')).toBe('1024x1536');
      const files = form.getAll('image[]');
      expect(files).toHaveLength(2);
      const [site, brand] = files as File[];
      expect(site).toMatchObject({ name: 'ref-0.jpg', type: 'image/jpeg' });
      expect(Buffer.from(await site!.arrayBuffer()).toString('base64')).toBe('AQID');
      expect(brand).toMatchObject({ name: 'ref-1.png', type: 'image/png' });
      expect(Buffer.from(await brand!.arrayBuffer()).toString('base64')).toBe('BwgJ');
      const mask = form.get('mask') as File;
      expect(mask).toMatchObject({ name: 'mask.png', type: 'image/png' });
      expect(Buffer.from(await mask.arrayBuffer()).toString('base64')).toBe('BAUG');
      return Response.json({ data: [{ b64_json: 'CgsM', revised_prompt: 'clean sign' }] });
    });
    const provider = new OpenAiProvider('o-key', { imageModel: 'custom-openai-image', fetchFn });
    await expect(
      provider.generateImage({
        prompt: 'sign',
        negativePrompt: 'reflections',
        aspectRatio: '9:16',
        references: [
          { role: 'site_photo', mimeType: 'image/jpeg', base64: 'AQID' },
          { role: 'site_mask', mimeType: 'image/png', base64: 'BAUG' },
          { role: 'brand_logo', mimeType: 'image/png', base64: 'BwgJ' },
        ],
      }),
    ).resolves.toEqual({
      provider: 'openai',
      model: 'custom-openai-image',
      imageBase64: 'CgsM',
      mimeType: 'image/png',
      revisedPrompt: 'clean sign',
    });
    expect(fetchFn.mock.calls.filter(([url]) => String(url).startsWith('https:'))).toHaveLength(1);
  });

  it('keeps the OpenAI generation size and downloads URL-only images without API credentials', async () => {
    const imageUrl = 'https://images.example/generated.png';
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (url, init) => {
        expect(String(url)).toBe('https://api.openai.com/v1/images/generations');
        expect(JSON.parse(String(init?.body))).toEqual({
          model: 'gpt-image-1',
          prompt: 'sign',
          size: '1536x1024',
          n: 1,
        });
        return Response.json({ data: [{ url: imageUrl }] });
      })
      .mockResolvedValueOnce(new Response(Uint8Array.of(1, 2, 3)));
    const provider = new OpenAiProvider('o-key', { fetchFn });
    await expect(
      provider.generateImage({ prompt: 'sign', aspectRatio: '16:9' }),
    ).resolves.toMatchObject({
      imageBase64: 'AQID',
      mimeType: 'image/png',
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenNthCalledWith(2, imageUrl);
  });

  it('keeps missing image payloads and download failures as provider errors', async () => {
    const gemini = new GeminiProvider('g-key', {
      fetchFn: async () =>
        Response.json({
          candidates: [{ content: { parts: [{ text: 'no image' }] } }],
        }),
    });
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(
        Response.json({ data: [{ url: 'https://images.example/expired.png' }] }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    const openai = new OpenAiProvider('o-key', { fetchFn });

    await expect(gemini.generateImage({ prompt: 'sign' })).rejects.toThrow(
      new ModelProviderError('gemini', 'Gemini did not return image bytes in response'),
    );
    await expect(openai.generateImage({ prompt: 'sign' })).rejects.toThrow(
      new ModelProviderError('openai', 'OpenAI image endpoint returned no image payload'),
    );
    await expect(openai.generateImage({ prompt: 'sign' })).rejects.toThrow(
      new ModelProviderError('openai', 'Failed to download generated image URL'),
    );
  });

  it('wraps upstream HTTP failures as ModelProviderError and falls back across image providers', async () => {
    const geminiFetch = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { message: 'quota exceeded' } }, { status: 429 }),
    );
    const failingGemini = new GeminiProvider('g-key', {
      fetchFn: geminiFetch,
    });
    const openAiFetch = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { message: 'rate limited' } }, { status: 429 }),
    );
    const failingOpenAi = new OpenAiProvider('o-key', { fetchFn: openAiFetch });
    await expect(failingGemini.generateImage({ prompt: 'sign' })).rejects.toMatchObject({
      name: 'ModelProviderError',
      provider: 'gemini',
      message: 'quota exceeded',
      statusCode: 429,
    });
    await expect(failingOpenAi.generateImage({ prompt: 'sign' })).rejects.toMatchObject({
      name: 'ModelProviderError',
      provider: 'openai',
      message: 'rate limited',
      statusCode: 429,
    });
    expect(openAiFetch).toHaveBeenCalledTimes(1);

    const workingOpenAi = new OpenAiProvider('o-key', {
      fetchFn: async () => Response.json({ data: [{ b64_json: 'QkFS' }] }),
    });
    const router = new ModelRouter([failingGemini, workingOpenAi]);
    const res = await router.generateImage({ prompt: 'sign', references: [] });
    expect(res.provider).toBe('openai');
    expect(res.imageBase64).toBe('QkFS');
    expect(geminiFetch).toHaveBeenCalledTimes(2);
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
