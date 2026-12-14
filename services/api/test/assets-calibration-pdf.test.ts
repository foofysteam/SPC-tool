import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PdfComputeClient } from '../src/compute/pdf-client';
import { ModelRouter } from '../src/model-router';
import { createTestEnv, type TestEnv } from './helpers';
import { pdfFixture, pngFixture } from './reference-fixtures';

let env: TestEnv | null = null;

afterEach(async () => {
  await env?.close();
  env = null;
});

const pythonBin = process.env.PYTHON_BIN ?? 'python3';
const hasPdfRuntime = spawnSync(pythonBin, ['-c', 'import pypdfium2, pdfplumber']).status === 0;
const httpWorkerUrl = process.env.SPC_CAD_TEST_WORKER_URL;
const pdfTransports = [
  { transport: 'CLI', enabled: hasPdfRuntime, workerUrl: '' },
  { transport: 'HTTP', enabled: Boolean(httpWorkerUrl), workerUrl: httpWorkerUrl ?? '' },
];

describe('Private Assets, Signed URLs, 2-Point Calibration & PDF Ingestion', () => {
  it('supports 2-step signed upload, private download URLs, and enforces tenant isolation', async () => {
    env = await createTestEnv();
    const orgA = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'Tenant A',
      kind: 'client',
    });
    const orgB = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'Tenant B',
      kind: 'client',
    });
    const projA = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Store A',
      orgId: orgA.json.org.id,
    });
    const projB = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Store B',
      orgId: orgB.json.org.id,
    });

    const clientA = await env.createActiveUser({
      email: 'a@tenant.test',
      role: 'client',
      orgId: orgA.json.org.id,
      projectIds: [projA.json.project.id],
    });
    const clientB = await env.createActiveUser({
      email: 'b@tenant.test',
      role: 'client',
      orgId: orgB.json.org.id,
      projectIds: [projB.json.project.id],
    });
    const designer = await env.createActiveUser({
      email: 'des@spc.test',
      role: 'designer',
    });

    // 2-step signed upload by designer
    const bytes = pngFixture();
    const step1 = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA.json.project.id}/assets/upload-url`,
      {
        kind: 'site_photo',
        filename: 'storefront.png',
        mimeType: 'image/png',
        sizeBytes: bytes.length,
        widthPx: 1600,
        heightPx: 900,
      },
    );
    expect(step1.status).toBe(201);
    const uploadPath = new URL(step1.json.uploadUrl).pathname;

    const putRes = await env.app.inject({
      method: 'PUT',
      url: uploadPath,
      headers: { 'content-type': 'image/png' },
      payload: bytes,
    });
    expect(putRes.statusCode).toBe(200);

    const confirm = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${projA.json.project.id}/assets/${step1.json.asset.id}/confirm`,
    );
    expect(confirm.status).toBe(200);
    expect(confirm.json.asset.status).toBe('ready');
    expect(confirm.json.asset).toMatchObject({ widthPx: 4, heightPx: 3 });
    expect(confirm.json.asset.signedUrl).toContain('/v1/assets/signed/');

    // The PUT URL cannot replace verified bytes after confirmation.
    await env.app.inject({
      method: 'PUT',
      url: uploadPath,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.alloc(bytes.length),
    });
    // Fetch via signed URL without Bearer token
    const dlPath = new URL(confirm.json.asset.signedUrl).pathname;
    const dlRes = await env.app.inject({ method: 'GET', url: dlPath });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.rawPayload).toEqual(bytes);

    // Client A can read Project A assets, Client B gets 404
    const listA = await env.api(
      clientA.tokens.accessToken,
      'GET',
      `/v1/projects/${projA.json.project.id}/assets`,
    );
    expect(listA.status).toBe(200);
    expect(listA.json.assets).toHaveLength(1);

    const listB = await env.api(
      clientB.tokens.accessToken,
      'GET',
      `/v1/projects/${projA.json.project.id}/assets`,
    );
    expect(listB.status).toBe(404);
  });

  it('rejects invalid and mismatched reference bytes without replacing the last ready photo', async () => {
    env = await createTestEnv();
    const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'Refs',
      kind: 'client',
    });
    const proj = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'References',
      orgId: org.json.org.id,
    });
    const path = `/v1/projects/${proj.json.project.id}/assets`;
    const bytes = pngFixture();
    const photo = { kind: 'site_photo', filename: 'photo.png', mimeType: 'image/png' };
    const valid = await env.api(env.adminToken, 'POST', path, {
      ...photo,
      mimeType: 'application/octet-stream',
      widthPx: 500,
      heightPx: 500,
      dataBase64: bytes.toString('base64'),
    });
    expect(valid.status).toBe(201);
    expect(valid.json.asset).toMatchObject({ widthPx: 4, heightPx: 3, mimeType: 'image/png' });
    for (const upload of [
      { ...photo, dataBase64: Buffer.from('plain text').toString('base64') },
      { ...photo, dataBase64: bytes.subarray(0, 40).toString('base64') },
      { ...photo, mimeType: 'image/webp', dataBase64: bytes.toString('base64') },
      {
        ...photo,
        kind: 'brand_pdf',
        mimeType: 'application/pdf',
        dataBase64: bytes.toString('base64'),
      },
      {
        ...photo,
        kind: 'brand_pdf',
        mimeType: 'application/pdf',
        dataBase64: Buffer.from('%PDF-1.7\n%%EOF\n').toString('base64'),
      },
      { ...photo, dataBase64: 'https://example.invalid/anything' },
      { ...photo, kind: 'pdf_page_preview', dataBase64: bytes.toString('base64') },
    ]) {
      const rejected = await env.api(env.adminToken, 'POST', path, upload);
      expect(rejected.status, JSON.stringify(rejected.json)).toBe(400);
    }

    const slot = await env.api(env.adminToken, 'POST', `${path}/upload-url`, {
      ...photo,
      sizeBytes: bytes.length,
    });
    expect(slot.status).toBe(201);
    const uploaded = await env.app.inject({
      method: 'PUT',
      url: new URL(slot.json.uploadUrl).pathname,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.alloc(bytes.length),
    });
    expect(uploaded.statusCode).toBe(200);
    const confirmUrl = `${path}/${slot.json.asset.id}/confirm`;
    expect((await env.api(env.adminToken, 'POST', confirmUrl)).status).toBe(400);
    const listing = await env.api(env.adminToken, 'GET', path);
    expect(
      listing.json.assets.filter((asset: { status: string }) => asset.status === 'ready'),
    ).toEqual([expect.objectContaining({ id: valid.json.asset.id })]);
    expect(
      listing.json.assets.find((asset: { id: string }) => asset.id === slot.json.asset.id),
    ).toMatchObject({ status: 'pending_upload', signedUrl: null });
  });

  it('calibrates 2-point site photo scale and writes true-scale 1:1 SVG and DXF artifacts', async () => {
    env = await createTestEnv();
    const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'Cal Org',
      kind: 'client',
    });
    const proj = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Facade Sign',
      orgId: org.json.org.id,
    });
    const designer = await env.createActiveUser({
      email: 'cal@spc.test',
      role: 'designer',
    });

    const uploaded = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${proj.json.project.id}/assets`,
      {
        kind: 'site_photo',
        filename: 'wall.png',
        mimeType: 'image/png',
        dataBase64: pngFixture(2000, 1000).toString('base64'),
        widthPx: 2000,
        heightPx: 1000,
      },
    );
    expect(uploaded.status).toBe(201);

    const mismatch = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${proj.json.project.id}/assets/${uploaded.json.asset.id}/calibrate`,
      {
        pointA: { x: 0.1, y: 0.5 },
        pointB: { x: 0.6, y: 0.5 },
        knownLengthMm: 2000,
        imageWidthPx: 1000,
        imageHeightPx: 1000,
        generateArtifacts: false,
      },
    );
    expect(mismatch.status).toBe(400);
    expect(mismatch.json.error.code).toBe('image_dimensions_mismatch');

    const calRes = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${proj.json.project.id}/assets/${uploaded.json.asset.id}/calibrate`,
      {
        pointA: { x: 0.1, y: 0.5 },
        pointB: { x: 0.6, y: 0.5 },
        knownLengthMm: 2000,
        referenceLabel: 'Storefront window frame',
        imageWidthPx: 2000,
        imageHeightPx: 1000,
        targetRegion: { x: 0.15, y: 0.2, width: 0.5, height: 0.25 },
        materialLabel: '304 Stainless Steel 1.5mm',
        finishLabel: 'PU Satin',
        ledLabel: '4000K Halo',
      },
    );

    expect(calRes.status).toBe(200);
    expect(calRes.json.calibration.pxPerMm).toBe(0.5);
    expect(calRes.json.calibration.targetArtifactMm).toMatchObject({
      widthMm: 2000,
      heightMm: 500,
    });
    expect(calRes.json.artifacts.svgAsset.kind).toBe('true_scale_svg');
    expect(calRes.json.artifacts.dxfAsset.kind).toBe('true_scale_dxf');

    const svgDownload = await env.app.inject({
      method: 'GET',
      url: new URL(calRes.json.artifacts.svgAsset.signedUrl).pathname,
    });
    expect(svgDownload.statusCode).toBe(200);
    expect(svgDownload.body).toContain('width="4240mm"');
    expect(svgDownload.body).toContain('ARTIFACT 1:1 (2000 × 500 × 75 mm)');
    expect(svgDownload.body).toContain('304 Stainless Steel 1.5mm');
    expect(svgDownload.body).toContain('Not for fabrication');

    const dxfDownload = await env.app.inject({
      method: 'GET',
      url: new URL(calRes.json.artifacts.dxfAsset.signedUrl).pathname,
    });
    expect(dxfDownload.statusCode).toBe(200);
    expect(dxfDownload.body).toContain('$INSUNITS');
    expect(dxfDownload.body).toContain('SIGN_ENVELOPE');
    expect(dxfDownload.body).toContain('NOT FOR FABRICATION');
  });

  describe.each(pdfTransports)('PDF via $transport', ({ enabled, workerUrl }) => {
    it.skipIf(!enabled)(
      'extracts thumbnails, colors, dimensions, and selected-page tables after upload',
      async () => {
        const pdfB64 = pdfFixture(true).toString('base64');
        env = await createTestEnv({ PYTHON_BIN: pythonBin, COMPUTE_WORKER_URL: workerUrl });
        const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
          name: 'PDF Org',
          kind: 'client',
        });
        const proj = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
          name: 'Brand Rollout',
          orgId: org.json.org.id,
        });
        const designer = await env.createActiveUser({
          email: 'pdf@spc.test',
          role: 'designer',
        });

        const pdfAsset = await env.api(
          designer.tokens.accessToken,
          'POST',
          `/v1/projects/${proj.json.project.id}/assets`,
          {
            kind: 'brand_pdf',
            filename: 'brand-guidelines.pdf',
            mimeType: 'application/pdf',
            dataBase64: pdfB64,
          },
        );
        expect(pdfAsset.status).toBe(201);
        expect(pdfAsset.json.asset.metadata?.pdf).toBeUndefined();

        const ingestRes = await env.api(
          designer.tokens.accessToken,
          'POST',
          `/v1/projects/${proj.json.project.id}/assets/${pdfAsset.json.asset.id}/ingest-pdf`,
          { selectedPages: [1], synthesizeBrief: true },
        );
        expect(ingestRes.status).toBe(200);
        expect(ingestRes.json.pdf.workerEngine).toMatch(/^pypdfium2-/);
        expect(ingestRes.json.pdf.pageCount).toBe(1);
        expect(ingestRes.json.pdf.pages[0].thumbnailUrl).toContain('/v1/assets/signed/');
        expect(ingestRes.json.pdf.brief.colorsHex.some((c: string) => c.startsWith('#'))).toBe(
          true,
        );
        expect(
          ingestRes.json.pdf.brief.dimensionsMentioned.some((d: string) => d.includes('2400mm')),
        ).toBe(true);
        // Since no model keys are set in test env, brief synthesis records graceful warning instead of crashing
        expect(ingestRes.json.pdf.brief.warning).toMatch(
          /synthesis is unavailable.*extracted PDF pages are still available/i,
        );
        const extractedPage = {
          pageNumber: 1,
          tableExtraction: {
            status: 'complete',
            tables: [
              {
                rows: [
                  ['Element', 'Finish'],
                  ['Halo sign', 'Satin brass'],
                ],
              },
            ],
            truncated: false,
          },
        };
        expect(ingestRes.json.pdf.pages[0]).toMatchObject(extractedPage);
        const list = await env.api(
          designer.tokens.accessToken,
          'GET',
          `/v1/projects/${proj.json.project.id}/assets`,
        );
        expect(
          list.json.assets.find((a: { kind: string }) => a.kind === 'pdf_page_preview'),
        ).toMatchObject({ mimeType: 'image/png', widthPx: 720, heightPx: 540 });
        expect(
          list.json.assets.find((a: { kind: string }) => a.kind === 'brand_pdf').metadata.pdf
            .pages[0],
        ).toMatchObject(extractedPage);

        const invalidPage = await env.api(
          designer.tokens.accessToken,
          'POST',
          `/v1/projects/${proj.json.project.id}/assets/${pdfAsset.json.asset.id}/ingest-pdf`,
          { selectedPages: [1, 2], synthesizeBrief: false },
        );
        expect(invalidPage.status).toBe(422);
        expect(invalidPage.json.error.message).toMatch(/check the page numbers/i);
        const afterFailure = await env.api(
          designer.tokens.accessToken,
          'GET',
          `/v1/projects/${proj.json.project.id}/assets`,
        );
        expect(afterFailure.json.assets).toHaveLength(2);
      },
    );
  });

  it('passes page-attributed table data into synthesis and only the concept’s selected pages to prompt compilation', async () => {
    const png = pngFixture().toString('base64');
    const summary = {
      colorsHex: [],
      fonts: [],
      dimensionsMentioned: [],
      combinedText: 'Brand text',
    };
    const pages = ['Satin brass', 'Blue enamel'].map((finish, index) => ({
      pageNumber: index + 1,
      widthPt: 400,
      heightPt: 300,
      thumbnailBase64: png,
      textPreview: `Preview ${index + 1}`,
      extractedColorsHex: [],
      fonts: [],
      imageCount: 0,
      tableExtraction: {
        status: 'complete' as const,
        tables: [
          {
            rows: [
              ['Sign type', 'Finish'],
              ['Halo letters', finish],
            ],
          },
        ],
        truncated: false,
      },
    }));
    const ingestPdf = vi.fn<PdfComputeClient['ingestPdf']>().mockResolvedValue({
      workerEngine: 'fake-parser',
      pageCount: 2,
      selectedPages: [1, 2],
      pages,
      summary,
    });
    const modelRouter = new ModelRouter([]);
    const generate = vi
      .spyOn(modelRouter, 'generate')
      .mockImplementation(async ({ task, prompt }) => ({
        provider: 'gemini',
        model: 'test',
        text:
          task === 'pdf-brief-extraction'
            ? '{"summary":"Aggregate notes: Satin brass and Blue enamel."}'
            : prompt,
      }));
    vi.spyOn(modelRouter, 'generateImage').mockResolvedValue({
      provider: 'gemini',
      model: 'test-image',
      imageBase64: png,
      mimeType: 'image/png',
    });
    env = await createTestEnv({}, { pdfCompute: { ingestPdf }, modelRouter });
    const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'PDF',
      kind: 'client',
    });
    const project = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Brand',
      orgId: org.json.org.id,
    });
    const projectPath = `/v1/projects/${project.json.project.id}`;
    const upload = await env.api(env.adminToken, 'POST', `${projectPath}/assets`, {
      kind: 'brand_pdf',
      filename: 'brand.pdf',
      mimeType: 'application/pdf',
      dataBase64: pdfFixture().toString('base64'),
    });
    expect(upload.status).toBe(201);
    expect(ingestPdf).not.toHaveBeenCalled();
    const brandPdfAssetId = upload.json.asset.id;
    const ingest = await env.api(
      env.adminToken,
      'POST',
      `${projectPath}/assets/${brandPdfAssetId}/ingest-pdf`,
      { selectedPages: [1, 2], synthesizeBrief: true },
    );
    expect(ingest.status).toBe(200);
    expect(ingest.json.pdf.pages[0].tableExtraction).toEqual(pages[0]?.tableExtraction);
    const synthesis = generate.mock.calls[0]?.[0];
    expect(synthesis?.task).toBe('pdf-brief-extraction');
    expect(synthesis?.prompt).toContain(
      'Page 1, table 1:\n["Sign type","Finish"]\n["Halo letters","Satin brass"]',
    );
    expect(synthesis?.prompt).toContain(
      'Page 2, table 1:\n["Sign type","Finish"]\n["Halo letters","Blue enamel"]',
    );

    const input = {
      prompt: 'A new storefront concept',
      archetypeId: 'halo_channel_letter',
      environment: 'indoor',
      dimensionsMm: { width: 1500, height: 420, depth: 50 },
      materialId: 'ss-304',
      thicknessMm: 1.5,
      finishId: 'brushed-metal',
      brandPdfAssetId,
      selectedPdfPages: [2],
    };
    const compile = await env.api(env.adminToken, 'POST', `${projectPath}/concepts/generate`, {
      ...input,
      compileOnly: true,
    });
    expect(compile.status).toBe(201);
    expect(compile.json.concept.compiledPrompt).toContain('Page 2, table 1');
    expect(compile.json.concept.compiledPrompt).toContain('Blue enamel');
    expect(compile.json.concept.compiledPrompt).not.toContain('Satin brass');
    const concept = await env.api(
      env.adminToken,
      'POST',
      `${projectPath}/concepts/generate`,
      input,
    );
    expect(concept.status).toBe(201);
    const compilation = generate.mock.calls[1]?.[0];
    expect(compilation?.task).toBe('prompt-compilation');
    expect(compilation?.prompt).toContain('Page 2, table 1');
    expect(compilation?.prompt).toContain('Blue enamel');
    expect(compilation?.prompt).not.toContain('Satin brass');
  });

  it('keeps uploaded PDFs downloadable when extraction is unavailable and returns a safe support reference', async () => {
    env = await createTestEnv({ PYTHON_BIN: '/private/internal/path/no-python' });
    const org = await env.api(env.adminToken, 'POST', '/v1/admin/orgs', {
      name: 'PDF',
      kind: 'client',
    });
    const proj = await env.api(env.adminToken, 'POST', '/v1/admin/projects', {
      name: 'Brand',
      orgId: org.json.org.id,
    });
    const path = `/v1/projects/${proj.json.project.id}/assets`;
    const upload = await env.api(env.adminToken, 'POST', path, {
      kind: 'brand_pdf',
      filename: 'brand.pdf',
      mimeType: 'application/pdf',
      dataBase64: pdfFixture().toString('base64'),
    });
    expect(upload.status).toBe(201);
    const downloaded = await env.app.inject({ url: new URL(upload.json.asset.signedUrl).pathname });
    expect(downloaded.headers['content-disposition']).toMatch(/^attachment/);
    const ingest = await env.api(
      env.adminToken,
      'POST',
      `${path}/${upload.json.asset.id}/ingest-pdf`,
      {
        selectedPages: [1],
        synthesizeBrief: false,
      },
    );
    expect(ingest.status).toBe(503);
    expect(ingest.json.error).toMatchObject({
      code: 'compute_worker_unavailable',
      message: expect.stringMatching(/retry.*reference/i),
    });
    expect(JSON.stringify(ingest.json)).not.toMatch(/internal\/path|ENOENT|traceback/i);
    const list = await env.api(env.adminToken, 'GET', path);
    expect(list.json.assets).toEqual([
      expect.objectContaining({ id: upload.json.asset.id, status: 'ready' }),
    ]);
  });
});
