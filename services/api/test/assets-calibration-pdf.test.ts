import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv | null = null;

afterEach(async () => {
  await env?.close();
  env = null;
});

function createSamplePdfBase64(): string | null {
  const res = spawnSync(
    'python3',
    [
      '-c',
      [
        'import base64, fitz',
        'doc = fitz.open()',
        'p = doc.new_page(width=400, height=300)',
        'p.draw_rect(fitz.Rect(20, 20, 120, 80), fill=(0.8, 0.1, 0.2))',
        'p.insert_text((30, 120), "Brand Book Spec: 2400mm x 600mm Halo Sign", fontsize=12)',
        'print(base64.b64encode(doc.tobytes()).decode())',
      ].join('; '),
    ],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) return null;
  return res.stdout.trim();
}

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
    const bytes = Buffer.from('fake-png-bytes-1234');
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
    expect(confirm.json.asset.signedUrl).toContain('/v1/assets/signed/');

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
        dataBase64: Buffer.from('png').toString('base64'),
        widthPx: 2000,
        heightPx: 1000,
      },
    );
    expect(uploaded.status).toBe(201);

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

    const dxfDownload = await env.app.inject({
      method: 'GET',
      url: new URL(calRes.json.artifacts.dxfAsset.signedUrl).pathname,
    });
    expect(dxfDownload.statusCode).toBe(200);
    expect(dxfDownload.body).toContain('$INSUNITS');
    expect(dxfDownload.body).toContain('SIGN_ENVELOPE');
  });

  it('ingests a brand PDF via the Python compute worker and extracts thumbnails, colors, and dimensions', async () => {
    const pdfB64 = createSamplePdfBase64();
    if (!pdfB64) return; // skip gracefully only if pymupdf is absent on host

    env = await createTestEnv();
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

    const ingestRes = await env.api(
      designer.tokens.accessToken,
      'POST',
      `/v1/projects/${proj.json.project.id}/assets/${pdfAsset.json.asset.id}/ingest-pdf`,
      { selectedPages: [1], synthesizeBrief: true },
    );
    expect(ingestRes.status).toBe(200);
    expect(ingestRes.json.pdf.pageCount).toBe(1);
    expect(ingestRes.json.pdf.pages[0].thumbnailUrl).toContain('/v1/assets/signed/');
    expect(ingestRes.json.pdf.brief.colorsHex.some((c: string) => c.startsWith('#'))).toBe(true);
    expect(ingestRes.json.pdf.brief.dimensionsMentioned).toContain('2400mm');
    // Since no model keys are set in test env, brief synthesis records graceful warning instead of crashing
    expect(ingestRes.json.pdf.brief.warning).toMatch(
      /ANTHROPIC_API_KEY|GEMINI_API_KEY|configured/i,
    );
  });
});
