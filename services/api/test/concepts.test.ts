import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnthropicProvider,
  GeminiProvider,
  ModelRouter,
  OpenAiProvider,
} from '../src/model-router';
import { LocalPrivateStorageDriver } from '../src/storage/local-storage';
import { createTestEnv, type TestEnv } from './helpers';
import { pngFixture } from './reference-fixtures';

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
        ledModuleId: 'led-3000k-ip65',
      },
    );

    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe('model_not_configured');
    expect(res.json.error.missingKeys).toEqual(
      expect.arrayContaining(['GEMINI_API_KEY', 'OPENAI_API_KEY']),
    );
    expect(res.json.concept.status).toBe('failed');
    expect(res.json.concept.compiledPrompt).toContain('1500×420×50 mm');
    expect(res.json.concept.compiledPrompt).toContain('Screws not specified');
    expect(res.json.concept.referenceSummary.shopSpec.screws).toEqual({ mode: 'unspecified' });
    expect(res.json.concept.referenceSummary.shopSpec.processIds).toEqual(
      res.json.concept.referenceSummary.processIds,
    );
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
                          data: pngFixture().toString('base64'),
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

    const compiler = vi.spyOn(mockedRouter, 'generate');
    const image = vi.spyOn(mockedRouter, 'generateImage');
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
        dataBase64: pngFixture().toString('base64'),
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
        dataBase64: pngFixture().toString('base64'),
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
        dataBase64: pngFixture().toString('base64'),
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
    const shopSpec = {
      archetypeId: 'halo_channel_letter',
      environment: 'outdoor',
      dimensionsMm: { width: 1800, height: 450, depth: 50 },
      materialId: 'ss-304',
      thicknessMm: 1.75,
      screws: { mode: 'specified', size: 'M4', lengthMm: 16, count: 6 },
      finishId: 'brushed-metal',
      ledModuleId: 'led-3000k-ip65',
      processIds: ['laser_fiber', 'general_fab'],
      allowSeamSplit: true,
    };
    const gen = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA.json.project.id}/concepts/generate`,
      {
        prompt: 'SpaceCrafter flagship fascia halo sign',
        ...shopSpec,
        sitePhotoAssetId: sitePhoto.json.asset.id,
        brandLogoAssetIds: [logo.json.asset.id],
      },
    );

    expect(gen.status).toBe(201);
    expect(gen.json.concept.status).toBe('completed');
    expect(gen.json.concept.provider).toBe('gemini');
    expect(gen.json.concept.promptCompiler).toBe('anthropic:claude-opus-5.5');
    expect(gen.json.concept.imageUrl).toContain('/v1/assets/signed/');
    expect(compiler.mock.calls[0]?.[0].system).toContain('Do not infer fasteners');
    // The mock compiler omits the gauge and screws. The image request must retain both.
    for (const prompt of [compiler.mock.calls[0]?.[0].prompt, image.mock.calls[0]?.[0].prompt]) {
      expect(prompt).toContain('1.75 mm Stainless Steel 304');
      expect(prompt).toContain('6 × M4 · 16 mm long');
      expect(prompt).toContain('Screw fit, retention and placement are unchecked');
    }
    expect(image.mock.calls[0]?.[0].negativePrompt).toContain('Do not infer fasteners');
    expect(gen.json.concept.dfmReport).toMatchObject({
      status: 'pass_with_warnings',
      violations: expect.arrayContaining([
        expect.objectContaining({ code: 'NON_STANDARD_THICKNESS' }),
        expect.objectContaining({ code: 'SCREW_REVIEW_REQUIRED', severity: 'warning' }),
      ]),
      provenance: {
        notChecked: expect.arrayContaining(['screw_fit', 'screw_retention', 'screw_placement']),
      },
    });
    const history = await env.api(
      designer.tokens.accessToken,
      'GET',
      `/v1/projects/${projA.json.project.id}/concepts`,
    );
    expect(history.json.concepts[0].referenceSummary.shopSpec).toEqual(shopSpec);
    expect(history.json.concepts[0].compiledPrompt).toBe(image.mock.calls[0]?.[0].prompt);

    const imgResp = await env.app.inject({
      method: 'GET',
      url: new URL(gen.json.concept.imageUrl).pathname,
    });
    expect(imgResp.statusCode).toBe(200);
    expect(imgResp.rawPayload).toEqual(pngFixture());
  });

  it('compiles locally using submitted dimensions and requires explicit, current photo provenance', async () => {
    const fetchFn = vi.fn(
      async () => new Response('provider should not be called', { status: 500 }),
    );
    const router = new ModelRouter([new AnthropicProvider('configured', { fetchFn })]);
    const storage = new LocalPrivateStorageDriver(
      ':memory:',
      'reference-test',
      'http://127.0.0.1:4000',
    );
    const readObject = vi.spyOn(storage, 'getObject');
    env = await createTestEnv({}, { modelRouter: router, storage });
    const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'Measured',
      kind: 'client',
    });
    const project = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Examined',
      orgId: org.json.org.id,
    });
    const path = `/v1/projects/${project.json.project.id}`;
    const photo = await env.api(env.adminToken, 'POST', `${path}/assets`, {
      kind: 'site_photo',
      filename: 'photo.png',
      mimeType: 'image/png',
      dataBase64: pngFixture(200, 100).toString('base64'),
    });
    const calibrated = await env.api(
      env.adminToken,
      'POST',
      `${path}/assets/${photo.json.asset.id}/calibrate`,
      {
        pointA: { x: 0.1, y: 0.5 },
        pointB: { x: 0.6, y: 0.5 },
        knownLengthMm: 2000,
        imageWidthPx: 200,
        imageHeightPx: 100,
        targetRegion: { x: 0.1, y: 0.1, width: 0.5, height: 0.25 },
        generateArtifacts: false,
      },
    );
    expect(calibrated.status).toBe(200);
    readObject.mockClear();
    const input = {
      prompt: 'Lobby sign',
      archetypeId: 'halo_channel_letter',
      environment: 'indoor',
      dimensionsMm: { width: 1500, height: 420, depth: 51 },
      materialId: 'ss-304',
      thicknessMm: 1.5,
      finishId: 'brushed-metal',
      compileOnly: true,
      sitePhotoAssetId: photo.json.asset.id,
    };
    const compile = (data: object) =>
      env!.api(env!.adminToken, 'POST', `${path}/concepts/generate`, data);
    const manual = await compile(input);
    expect(manual.status).toBe(201);
    expect(manual.json.concept).toMatchObject({
      status: 'compiled_only',
      promptCompiler: 'deterministic-kb',
      compiledPrompt: expect.stringContaining('1500×420×51 mm'),
      referenceSummary: { dimensionsMm: input.dimensionsMm, dimensionSource: { kind: 'manual' } },
      dfmReport: {
        compiledConstraintsSummary: expect.stringContaining('1500×420×51 mm'),
        provenance: {
          kbVersion: manual.json.concept.kbVersion,
          scope: 'submitted_inputs_only',
          dimensionsMm: input.dimensionsMm,
          dimensionSource: { kind: 'manual' },
          notChecked: expect.arrayContaining(['site_fit', 'geometry_and_attachment']),
        },
      },
    });
    expect(manual.json.concept.compiledPrompt).not.toContain('True-scale');
    expect(manual.json.concept.dfmReport.provenance.usesPlaceholderSpecs).toBe(true);

    const noScrews = await compile({ ...input, screws: { mode: 'none' } });
    expect(noScrews.json.concept.referenceSummary.shopSpec.screws).toEqual({ mode: 'none' });
    expect(noScrews.json.concept.compiledPrompt).toContain('No screws');
    expect(noScrews.json.concept.compiledPrompt).not.toContain('Screws not specified');
    for (const invalid of [
      { materialId: 'custom-material' },
      { thicknessMm: 1001 },
      { screws: { mode: 'specified', size: 'M4', lengthMm: 10, count: 0 } },
      { screws: { mode: 'none', count: 2 } },
    ]) {
      expect((await compile({ ...input, ...invalid })).status).toBe(400);
    }

    const dimensionSource = {
      kind: 'photo_calibration',
      calibratedAt: calibrated.json.calibration.calibratedAt,
    };
    const result = await compile({
      ...input,
      dimensionSource,
      dimensionsMm: { width: 2000, height: 500, depth: 51 },
    });
    expect(result.status).toBe(201);
    expect(result.json.concept).toMatchObject({
      referenceSummary: {
        dimensionsMm: { width: 2000, height: 500, depth: 51 },
        dimensionSource,
      },
      dfmReport: { provenance: { dimensionSource } },
    });

    for (const bad of [
      { ...input, dimensionSource },
      {
        ...input,
        dimensionsMm: { width: 2000, height: 500, depth: 51 },
        dimensionSource: { ...dimensionSource, calibratedAt: '2021-01-01T00:00:00.000Z' },
      },
    ]) {
      const rejected = await compile(bad);
      expect(rejected.status).toBe(400);
      expect(rejected.json.error.code).toBe('invalid_dimension_source');
    }

    const wrongKind = await compile({
      ...input,
      sitePhotoAssetId: null,
      brandLogoAssetIds: [photo.json.asset.id],
    });
    expect(wrongKind.status).toBe(400);
    expect(wrongKind.json.error.code).toBe('invalid_reference_asset');

    const unknownLed = await compile({ ...input, ledModuleId: 'unknown-led' });
    expect(unknownLed.status).toBe(201);
    expect(unknownLed.json.concept.dfmReport).toMatchObject({
      status: 'fail',
      compiledConstraintsSummary: expect.stringContaining('unknown-led'),
      violations: expect.arrayContaining([expect.objectContaining({ code: 'UNKNOWN_LED_MODULE' })]),
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(readObject).not.toHaveBeenCalled();
  });
});
