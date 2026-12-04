import { afterEach, describe, expect, it } from 'vitest';
import {
  AnthropicProvider,
  GeminiProvider,
  ModelRouter,
  OpenAiProvider,
} from '../src/model-router';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv | null = null;

afterEach(async () => {
  await env?.close();
  env = null;
});

describe('Concept Generation & Grounded Model Routing', () => {
  it('returns graceful 503 error with missingKeys and compiled prompt when provider keys are missing', async () => {
    env = await createTestEnv();
    const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'Concept Org',
      kind: 'client',
    });
    const proj = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Lobby Sign',
      orgId: org.json.org.id,
    });
    const designer = await env.createActiveUser({
      email: 'gen@spc.test',
      role: 'designer',
    });

    const res = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${proj.json.project.id}/concepts/generate`,
      {
        prompt: 'Brushed brass halo-lit wordmark mounted on terrazzo wall',
        archetypeId: 'halo_channel_letter',
        environment: 'indoor',
        dimensionsMm: { width: 1500, height: 420, depth: 50 },
        materialId: 'ss-304',
        thicknessMm: 1.5,
        finishId: 'brushed-metal',
        ledModuleId: 'led-3000k',
      },
    );

    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe('model_not_configured');
    expect(res.json.error.missingKeys).toEqual(
      expect.arrayContaining(['GEMINI_API_KEY', 'OPENAI_API_KEY']),
    );
    expect(res.json.concept.status).toBe('failed');
    expect(res.json.concept.compiledPrompt).toContain('1500×420×50 mm');
    expect(res.json.concept.dfmReport.status).toBe('pass');
  });

  it('generates image with reference images, saves to private storage, and prevents cross-project asset referencing', async () => {
    const mockedRouter = new ModelRouter([
      new AnthropicProvider('test-anth', {
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              content: [
                {
                  type: 'text',
                  text: 'Photorealistic architectural facade with 1800x450mm 304 SS halo letters at 4000K warm-neutral glow.',
                },
              ],
            }),
            { status: 200 },
          ),
      }),
      new GeminiProvider('test-gem', {
        fetchFn: async (_url, init) => {
          const parsed = JSON.parse(String(init?.body));
          // Ensure site_photo + brand_logo multimodal references reached the model
          expect(parsed.contents[0].parts.length).toBeGreaterThanOrEqual(3);
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        inlineData: {
                          mimeType: 'image/png',
                          data: Buffer.from('mock-generated-png').toString('base64'),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          );
        },
      }),
      new OpenAiProvider(undefined),
    ]);

    env = await createTestEnv({}, { modelRouter: mockedRouter });
    const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'Studio Org',
      kind: 'client',
    });
    const projA = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Flagship A',
      orgId: org.json.org.id,
    });
    const projB = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Flagship B',
      orgId: org.json.org.id,
    });
    const designer = await env.createActiveUser({
      email: 'studio@spc.test',
      role: 'designer',
    });

    const sitePhoto = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA.json.project.id}/assets`,
      {
        kind: 'site_photo',
        filename: 'facade.png',
        mimeType: 'image/png',
        dataBase64: Buffer.from('facade').toString('base64'),
      },
    );
    const logo = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA.json.project.id}/assets`,
      {
        kind: 'brand_logo',
        filename: 'logo.png',
        mimeType: 'image/png',
        dataBase64: Buffer.from('logo').toString('base64'),
      },
    );
    const otherProjAsset = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projB.json.project.id}/assets`,
      {
        kind: 'site_photo',
        filename: 'other.png',
        mimeType: 'image/png',
        dataBase64: Buffer.from('other').toString('base64'),
      },
    );

    // Cross-project asset reference is rejected
    const crossRef = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA.json.project.id}/concepts/generate`,
      {
        prompt: 'sign',
        archetypeId: 'halo_channel_letter',
        environment: 'outdoor',
        dimensionsMm: { width: 1800, height: 450, depth: 50 },
        materialId: 'ss-304',
        thicknessMm: 1.5,
        finishId: 'brushed-metal',
        sitePhotoAssetId: otherProjAsset.json.asset.id,
      },
    );
    expect(crossRef.status).toBe(400);

    // Valid generation succeeds and saves signed private image asset
    const gen = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA.json.project.id}/concepts/generate`,
      {
        prompt: 'SpaceCrafter flagship fascia halo sign',
        archetypeId: 'halo_channel_letter',
        environment: 'outdoor',
        dimensionsMm: { width: 1800, height: 450, depth: 50 },
        materialId: 'ss-304',
        thicknessMm: 1.5,
        finishId: 'brushed-metal',
        ledModuleId: 'led-4000k',
        sitePhotoAssetId: sitePhoto.json.asset.id,
        brandLogoAssetIds: [logo.json.asset.id],
      },
    );

    expect(gen.status).toBe(201);
    expect(gen.json.concept.status).toBe('completed');
    expect(gen.json.concept.provider).toBe('gemini');
    expect(gen.json.concept.promptCompiler).toBe('anthropic:claude-opus-5.5');
    expect(gen.json.concept.imageUrl).toContain('/v1/assets/signed/');

    const imgResp = await env.app.inject({
      method: 'GET',
      url: new URL(gen.json.concept.imageUrl).pathname,
    });
    expect(imgResp.statusCode).toBe(200);
    expect(imgResp.body).toBe('mock-generated-png');
  });
});
