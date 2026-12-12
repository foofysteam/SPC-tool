import { ApiError as GeminiApiError, GoogleGenAI, Modality } from '@google/genai';
import OpenAI, { APIError as OpenAiApiError, toFile } from 'openai';
import {
  MissingApiKeyError,
  ModelProviderError,
  type ImageGenerationRequest,
  type ImageGenerationResponse,
  type ModelProvider,
  type ModelProviderId,
  type ModelRequest,
  type ModelResponse,
  type ModelTask,
} from '@spc/shared';

export interface ProviderKeys {
  gemini?: string;
  openai?: string;
  anthropic?: string;
  geminiTextModel?: string;
  geminiImageModel?: string;
  openaiTextModel?: string;
  openaiImageModel?: string;
  anthropicTextModel?: string;
}

export interface ProviderOptions {
  fetchFn?: typeof fetch;
}

function upstreamErrorMessage(raw: string, fallback = ''): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string }; message?: string };
    return parsed.error?.message ?? parsed.message ?? (raw || fallback);
  } catch {
    return raw || fallback;
  }
}

async function parseErrorMessage(res: Response): Promise<string> {
  return upstreamErrorMessage(await res.text().catch(() => ''), res.statusText);
}

export class GeminiProvider implements ModelProvider {
  readonly id: ModelProviderId = 'gemini';
  readonly model = 'gemini';
  readonly envVar = 'GEMINI_API_KEY';
  readonly resolvedModel: string;
  readonly resolvedImageModel: string;
  readonly tasks: readonly ModelTask[] = [
    'pdf-brief-extraction',
    'constraint-reasoning',
    'prompt-compilation',
    'dfm-remediation',
    'image-generation',
  ];

  constructor(
    private readonly apiKey: string | undefined,
    opts: { textModel?: string; imageModel?: string; fetchFn?: typeof fetch } = {},
  ) {
    this.resolvedModel = opts.textModel || 'gemini-2.5-flash';
    this.resolvedImageModel = opts.imageModel || 'gemini-2.5-flash-image';
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private readonly fetchFn: typeof fetch;
  private imageClient?: GoogleGenAI;

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    if (!this.apiKey) throw new MissingApiKeyError('gemini', this.envVar);

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
      { text: request.prompt },
    ];
    for (const img of request.images ?? []) {
      if (img.label) parts.push({ text: `[Reference: ${img.role ?? 'image'} — ${img.label}]` });
      parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.resolvedModel)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(request.system ? { systemInstruction: { parts: [{ text: request.system }] } } : {}),
        contents: [{ role: 'user', parts }],
        generationConfig: {
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.maxTokens !== undefined ? { maxOutputTokens: request.maxTokens } : {}),
        },
      }),
    });

    if (!res.ok) {
      throw new ModelProviderError('gemini', await parseErrorMessage(res), res.status);
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const text =
      json.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join('')
        .trim() ?? '';
    if (!text) {
      throw new ModelProviderError('gemini', 'Gemini returned an empty text response');
    }
    return {
      provider: 'gemini',
      model: this.resolvedModel,
      text,
      usage: json.usageMetadata
        ? {
            inputTokens: json.usageMetadata.promptTokenCount ?? 0,
            outputTokens: json.usageMetadata.candidatesTokenCount ?? 0,
          }
        : undefined,
    };
  }

  async generateImage(request: ImageGenerationRequest): Promise<ImageGenerationResponse> {
    if (!this.apiKey) throw new MissingApiKeyError('gemini', this.envVar);
    const client = (this.imageClient ??= new GoogleGenAI({
      apiKey: this.apiKey,
      vertexai: false,
      httpOptions: {
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiVersion: 'v1beta',
        fetch: this.fetchFn,
        // The router owns fallback; don't implicitly retry billable image requests.
        retryOptions: { attempts: 1 },
      },
    }));

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
      {
        text: request.negativePrompt
          ? `${request.prompt}\n\nNegative constraints: ${request.negativePrompt}`
          : request.prompt,
      },
    ];
    for (const ref of request.references ?? []) {
      parts.push({
        text: `Reference image (${ref.role ?? 'style_ref'}${ref.label ? `: ${ref.label}` : ''}):`,
      });
      parts.push({ inlineData: { mimeType: ref.mimeType, data: ref.base64 } });
    }

    const response = await client.models
      .generateContent({
        model: this.resolvedImageModel,
        contents: [{ role: 'user', parts }],
        config: {
          responseModalities: [Modality.IMAGE, Modality.TEXT],
          ...(request.aspectRatio ? { imageConfig: { aspectRatio: request.aspectRatio } } : {}),
        },
      })
      .catch((error: unknown) => {
        if (error instanceof GeminiApiError) {
          throw new ModelProviderError('gemini', upstreamErrorMessage(error.message), error.status);
        }
        throw error;
      });
    const responseParts = response.candidates?.[0]?.content?.parts ?? [];
    const imgPart = responseParts.find((p) => p.inlineData?.data);
    if (!imgPart?.inlineData?.data) {
      throw new ModelProviderError('gemini', 'Gemini did not return image bytes in response');
    }
    const textPart = responseParts.find((p) => p.text)?.text;
    return {
      provider: 'gemini',
      model: this.resolvedImageModel,
      imageBase64: imgPart.inlineData.data,
      mimeType: imgPart.inlineData.mimeType || 'image/png',
      revisedPrompt: textPart,
    };
  }
}

export class OpenAiProvider implements ModelProvider {
  readonly id: ModelProviderId = 'openai';
  readonly model = 'gpt-6.2-astra';
  readonly envVar = 'OPENAI_API_KEY';
  readonly resolvedModel: string;
  readonly resolvedImageModel: string;
  readonly tasks: readonly ModelTask[] = [
    'pdf-brief-extraction',
    'constraint-reasoning',
    'prompt-compilation',
    'dfm-remediation',
    'image-generation',
  ];

  constructor(
    private readonly apiKey: string | undefined,
    opts: { textModel?: string; imageModel?: string; fetchFn?: typeof fetch } = {},
  ) {
    this.resolvedModel = opts.textModel || 'gpt-6.2-astra';
    this.resolvedImageModel = opts.imageModel || 'gpt-image-1';
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private readonly fetchFn: typeof fetch;
  private imageClient?: OpenAI;

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    if (!this.apiKey) throw new MissingApiKeyError('openai', this.envVar);

    const content: Array<
      { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
    > = [{ type: 'text', text: request.prompt }];

    for (const img of request.images ?? []) {
      if (img.label) {
        content.push({ type: 'text', text: `[Reference: ${img.role ?? 'image'} — ${img.label}]` });
      }
      content.push({
        type: 'image_url',
        image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
      });
    }

    const messages: Array<{ role: 'system' | 'user'; content: unknown }> = [];
    if (request.system) messages.push({ role: 'system', content: request.system });
    messages.push({ role: 'user', content });

    const res = await this.fetchFn('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.resolvedModel,
        messages,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
      }),
    });

    if (!res.ok) {
      throw new ModelProviderError('openai', await parseErrorMessage(res), res.status);
    }

    const json = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = json.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) {
      throw new ModelProviderError('openai', 'OpenAI returned an empty text response');
    }
    return {
      provider: 'openai',
      model: json.model ?? this.resolvedModel,
      text,
      usage: json.usage
        ? {
            inputTokens: json.usage.prompt_tokens ?? 0,
            outputTokens: json.usage.completion_tokens ?? 0,
          }
        : undefined,
    };
  }

  async generateImage(request: ImageGenerationRequest): Promise<ImageGenerationResponse> {
    if (!this.apiKey) throw new MissingApiKeyError('openai', this.envVar);
    const client = (this.imageClient ??= new OpenAI({
      apiKey: this.apiKey,
      baseURL: 'https://api.openai.com/v1',
      adminAPIKey: null,
      organization: null,
      project: null,
      fetch: this.fetchFn,
      // The router owns fallback; don't implicitly retry billable image requests.
      maxRetries: 0,
    }));

    const sizeMap: Record<NonNullable<ImageGenerationRequest['aspectRatio']>, string> = {
      '1:1': '1024x1024',
      '4:3': '1536x1024',
      '3:4': '1024x1536',
      '16:9': '1536x1024',
      '9:16': '1024x1536',
    };
    const size = request.aspectRatio ? sizeMap[request.aspectRatio] : '1536x1024';
    const fullPrompt = request.negativePrompt
      ? `${request.prompt}\n\nAvoid: ${request.negativePrompt}`
      : request.prompt;

    const refs = (request.references ?? []).filter((r) => r.role !== 'site_mask');
    const mask = (request.references ?? []).find((r) => r.role === 'site_mask');

    let response: Response;
    try {
      if (refs.length > 0) {
        const image = await Promise.all(
          refs.map((ref, i) => {
            const ext = ref.mimeType.includes('jpeg') ? 'jpg' : 'png';
            return toFile(Buffer.from(ref.base64, 'base64'), `ref-${i}.${ext}`, {
              type: ref.mimeType,
            });
          }),
        );
        const maskFile = mask
          ? await toFile(Buffer.from(mask.base64, 'base64'), 'mask.png', { type: mask.mimeType })
          : undefined;
        response = await client.images
          .edit({ model: this.resolvedImageModel, prompt: fullPrompt, size, image, mask: maskFile })
          .asResponse();
      } else {
        response = await client.images
          .generate({ model: this.resolvedImageModel, prompt: fullPrompt, size, n: 1 })
          .asResponse();
      }
    } catch (error) {
      if (error instanceof OpenAiApiError && error.status !== undefined) {
        const body = error.error as { message?: unknown } | undefined;
        const message =
          typeof body?.message === 'string' ? body.message : error.message.replace(/^\d{3} /, '');
        throw new ModelProviderError('openai', message, error.status);
      }
      throw error;
    }

    // Keep reading JSON even if a fetchFn response has no application/json header.
    const json = (await response.json()) as OpenAI.ImagesResponse;
    const first = json.data?.[0];
    let imageBase64 = first?.b64_json;
    if (!imageBase64 && first?.url) {
      const imgRes = await this.fetchFn(first.url);
      if (!imgRes.ok) {
        throw new ModelProviderError('openai', 'Failed to download generated image URL');
      }
      imageBase64 = Buffer.from(await imgRes.arrayBuffer()).toString('base64');
    }
    if (!imageBase64) {
      throw new ModelProviderError('openai', 'OpenAI image endpoint returned no image payload');
    }

    return {
      provider: 'openai',
      model: this.resolvedImageModel,
      imageBase64,
      mimeType: 'image/png',
      revisedPrompt: first?.revised_prompt,
    };
  }
}

export class AnthropicProvider implements ModelProvider {
  readonly id: ModelProviderId = 'anthropic';
  readonly model = 'claude-opus-5.5';
  readonly envVar = 'ANTHROPIC_API_KEY';
  readonly resolvedModel: string;
  readonly tasks: readonly ModelTask[] = [
    'constraint-reasoning',
    'prompt-compilation',
    'dfm-remediation',
    'pdf-brief-extraction',
  ];

  constructor(
    private readonly apiKey: string | undefined,
    opts: { textModel?: string; fetchFn?: typeof fetch } = {},
  ) {
    this.resolvedModel = opts.textModel || 'claude-opus-5.5';
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private readonly fetchFn: typeof fetch;

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    if (!this.apiKey) throw new MissingApiKeyError('anthropic', this.envVar);

    const content: Array<
      | { type: 'text'; text: string }
      | {
          type: 'image';
          source: { type: 'base64'; media_type: string; data: string };
        }
    > = [];
    for (const img of request.images ?? []) {
      if (img.label) {
        content.push({ type: 'text', text: `[Reference: ${img.role ?? 'image'} — ${img.label}]` });
      }
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType,
          data: img.base64,
        },
      });
    }
    content.push({ type: 'text', text: request.prompt });

    const res = await this.fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.resolvedModel,
        max_tokens: request.maxTokens ?? 1500,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.system ? { system: request.system } : {}),
        messages: [{ role: 'user', content }],
      }),
    });

    if (!res.ok) {
      throw new ModelProviderError('anthropic', await parseErrorMessage(res), res.status);
    }

    const json = (await res.json()) as {
      model?: string;
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text =
      json.content
        ?.filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('')
        .trim() ?? '';
    if (!text) {
      throw new ModelProviderError('anthropic', 'Claude returned an empty text response');
    }

    return {
      provider: 'anthropic',
      model: json.model ?? this.resolvedModel,
      text,
      usage: json.usage
        ? {
            inputTokens: json.usage.input_tokens ?? 0,
            outputTokens: json.usage.output_tokens ?? 0,
          }
        : undefined,
    };
  }
}

export function createDefaultProviders(
  keys: ProviderKeys,
  opts: ProviderOptions = {},
): ModelProvider[] {
  return [
    new GeminiProvider(keys.gemini, {
      textModel: keys.geminiTextModel,
      imageModel: keys.geminiImageModel,
      fetchFn: opts.fetchFn,
    }),
    new OpenAiProvider(keys.openai, {
      textModel: keys.openaiTextModel,
      imageModel: keys.openaiImageModel,
      fetchFn: opts.fetchFn,
    }),
    new AnthropicProvider(keys.anthropic, {
      textModel: keys.anthropicTextModel,
      fetchFn: opts.fetchFn,
    }),
  ];
}
