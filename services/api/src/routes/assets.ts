import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  computeScaleCalibration,
  createUploadUrlSchema,
  directUploadSchema,
  generateTrueScaleDxf,
  generateTrueScaleSvg,
  ingestPdfRequestSchema,
  scaleCalibrationInputSchema,
  type AssetDto,
  type AssetMetadata,
  type PdfExtractedBrief,
  type PdfPageSummary,
} from '@spc/shared';
import { requireProjectAccess } from '../access';
import type { AppContext } from '../app';
import { audit } from '../audit';
import { assets } from '../db/schema';
import { AppError, badRequest, notFound } from '../errors';
import { NoProviderAvailableError } from '../model-router';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? 'asset';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'asset';
}

export async function toAssetDto(
  ctx: AppContext,
  row: typeof assets.$inferSelect,
): Promise<AssetDto> {
  let signedUrl: string | null = null;
  let signedUrlExpiresAt: string | null = null;
  if (row.status === 'ready') {
    const signed = await ctx.storage.createSignedDownloadUrl(row.storageKey, {
      ttlSeconds: 600,
      filename: row.filename,
      contentType: row.mimeType,
    });
    signedUrl = signed.url;
    signedUrlExpiresAt = signed.expiresAt;
  }
  return {
    id: row.id,
    projectId: row.projectId,
    orgId: row.orgId,
    uploadedBy: row.uploadedBy,
    kind: row.kind,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    widthPx: row.widthPx,
    heightPx: row.heightPx,
    status: row.status,
    metadata: row.metadata ?? null,
    signedUrl,
    signedUrlExpiresAt,
    createdAt: row.createdAt.toISOString(),
  };
}

export function registerAssetRoutes(app: FastifyInstance, ctx: AppContext) {
  // Raw binary stream parser for local signed-upload PUTs
  app.addContentTypeParser(
    [
      'application/octet-stream',
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/svg+xml',
      'application/pdf',
    ],
    { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES },
    (_req, body, done) => done(null, body),
  );

  // Public cryptographic signed download URL endpoint (no Bearer header; HMAC verified)
  app.get<{ Params: { token: string } }>('/assets/signed/:token', async (req, reply) => {
    if (!ctx.storage.verifySignedToken) {
      throw notFound('Signed asset proxy unavailable for remote S3 storage');
    }
    const payload = ctx.storage.verifySignedToken(req.params.token, 'download');
    const bytes = await ctx.storage.getObject(payload.key);
    if (!bytes) throw notFound('Asset object not found');
    const safeName = (payload.filename ?? 'asset').replaceAll('"', '');
    return reply
      .header('content-type', payload.contentType ?? 'application/octet-stream')
      .header('content-disposition', `inline; filename="${safeName}"`)
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(bytes);
  });

  // Public cryptographic signed upload URL endpoint (HMAC verified)
  app.put<{ Params: { token: string } }>(
    '/assets/signed-upload/:token',
    { bodyLimit: MAX_UPLOAD_BYTES },
    async (req, reply) => {
      if (!ctx.storage.verifySignedToken) {
        throw notFound('Signed upload proxy unavailable for remote S3 storage');
      }
      const payload = ctx.storage.verifySignedToken(req.params.token, 'upload');
      const body = Buffer.isBuffer(req.body)
        ? req.body
        : typeof req.body === 'string'
          ? Buffer.from(req.body, 'utf8')
          : null;
      if (!body || body.length === 0) {
        throw badRequest('Upload body is empty');
      }
      if (payload.maxBytes && body.length > payload.maxBytes) {
        throw new AppError(413, 'payload_too_large', `Upload exceeds ${payload.maxBytes} bytes`);
      }
      const meta = await ctx.storage.putObject(
        payload.key,
        body,
        payload.contentType ?? 'application/octet-stream',
      );
      return reply.status(200).send({ ok: true, ...meta });
    },
  );

  app.get<{ Params: { id: string } }>(
    '/projects/:id/assets',
    { preHandler: ctx.requirePermission('assets:read') },
    async (req) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      const rows = await ctx.db
        .select()
        .from(assets)
        .where(eq(assets.projectId, project.id))
        .orderBy(desc(assets.createdAt));
      const dtoList = await Promise.all(rows.map((r) => toAssetDto(ctx, r)));
      return { assets: dtoList };
    },
  );

  // Step 1 of 2-step signed upload flow
  app.post<{ Params: { id: string } }>(
    '/projects/:id/assets/upload-url',
    { preHandler: ctx.requirePermission('assets:write') },
    async (req, reply) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      const input = ctx.parse(createUploadUrlSchema, req.body);
      const id = randomUUID();
      const safeName = sanitizeFilename(input.filename);
      const storageKey = `org/${project.orgId}/projects/${project.id}/assets/${id}-${safeName}`;

      const [created] = await ctx.db
        .insert(assets)
        .values({
          id,
          projectId: project.id,
          orgId: project.orgId,
          uploadedBy: req.auth!.user.id,
          kind: input.kind,
          filename: safeName,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          sha256: 'pending',
          storageKey,
          widthPx: input.widthPx ?? null,
          heightPx: input.heightPx ?? null,
          status: 'pending_upload',
        })
        .returning();

      const upload = await ctx.storage.createSignedUploadUrl(storageKey, {
        ttlSeconds: 300,
        contentType: input.mimeType,
        maxBytes: input.sizeBytes,
      });

      return reply.status(201).send({
        asset: await toAssetDto(ctx, created!),
        uploadUrl: upload.url,
        expiresAt: upload.expiresAt,
      });
    },
  );

  // Step 2: confirm signed upload landed in private storage
  app.post<{ Params: { id: string; assetId: string } }>(
    '/projects/:id/assets/:assetId/confirm',
    { preHandler: ctx.requirePermission('assets:write') },
    async (req) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      if (!UUID.test(req.params.assetId)) throw notFound('Asset not found');
      const [asset] = await ctx.db
        .select()
        .from(assets)
        .where(and(eq(assets.id, req.params.assetId), eq(assets.projectId, project.id)))
        .limit(1);
      if (!asset) throw notFound('Asset not found');

      const stored = await ctx.storage.headObject(asset.storageKey);
      if (!stored) {
        throw badRequest('Uploaded object not found in private storage', 'upload_incomplete');
      }

      const [updated] = await ctx.db
        .update(assets)
        .set({
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          status: 'ready',
        })
        .where(eq(assets.id, asset.id))
        .returning();

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'asset.upload',
        targetType: 'asset',
        targetId: asset.id,
        metadata: { projectId: project.id, kind: asset.kind, sizeBytes: stored.sizeBytes },
      });

      return { asset: await toAssetDto(ctx, updated!) };
    },
  );

  // Single-request base64 upload for desktop UI & tests
  app.post<{ Params: { id: string } }>(
    '/projects/:id/assets',
    { preHandler: ctx.requirePermission('assets:write'), bodyLimit: 36 * 1024 * 1024 },
    async (req, reply) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      const input = ctx.parse(directUploadSchema, req.body);
      const rawB64 = input.dataBase64.includes(',')
        ? (input.dataBase64.split(',').pop() ?? '')
        : input.dataBase64;
      const bytes = Buffer.from(rawB64, 'base64');
      if (bytes.length === 0) throw badRequest('Uploaded file is empty');
      if (bytes.length > MAX_UPLOAD_BYTES) {
        throw new AppError(413, 'payload_too_large', 'File exceeds 25 MB limit');
      }

      const id = randomUUID();
      const safeName = sanitizeFilename(input.filename);
      const storageKey = `org/${project.orgId}/projects/${project.id}/assets/${id}-${safeName}`;
      const stored = await ctx.storage.putObject(storageKey, bytes, input.mimeType);

      const [created] = await ctx.db
        .insert(assets)
        .values({
          id,
          projectId: project.id,
          orgId: project.orgId,
          uploadedBy: req.auth!.user.id,
          kind: input.kind,
          filename: safeName,
          mimeType: input.mimeType,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          storageKey,
          widthPx: input.widthPx ?? null,
          heightPx: input.heightPx ?? null,
          status: 'ready',
        })
        .returning();

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'asset.upload',
        targetType: 'asset',
        targetId: created!.id,
        metadata: { projectId: project.id, kind: input.kind, sizeBytes: stored.sizeBytes },
      });

      return reply.status(201).send({ asset: await toAssetDto(ctx, created!) });
    },
  );

  app.get<{ Params: { id: string; assetId: string } }>(
    '/projects/:id/assets/:assetId/signed-url',
    { preHandler: ctx.requirePermission('assets:read') },
    async (req) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      if (!UUID.test(req.params.assetId)) throw notFound('Asset not found');
      const [asset] = await ctx.db
        .select()
        .from(assets)
        .where(and(eq(assets.id, req.params.assetId), eq(assets.projectId, project.id)))
        .limit(1);
      if (!asset || asset.status !== 'ready') throw notFound('Asset not found');
      return ctx.storage.createSignedDownloadUrl(asset.storageKey, {
        ttlSeconds: 300,
        filename: asset.filename,
        contentType: asset.mimeType,
      });
    },
  );

  app.delete<{ Params: { id: string; assetId: string } }>(
    '/projects/:id/assets/:assetId',
    { preHandler: ctx.requirePermission('assets:write') },
    async (req, reply) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      if (!UUID.test(req.params.assetId)) throw notFound('Asset not found');
      const [asset] = await ctx.db
        .select()
        .from(assets)
        .where(and(eq(assets.id, req.params.assetId), eq(assets.projectId, project.id)))
        .limit(1);
      if (!asset) throw notFound('Asset not found');
      await ctx.storage.deleteObject(asset.storageKey);
      await ctx.db.delete(assets).where(eq(assets.id, asset.id));
      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'asset.delete',
        targetType: 'asset',
        targetId: asset.id,
      });
      return reply.status(204).send();
    },
  );

  // PDF Brand-book ingestion via Python PyMuPDF compute worker + ModelRouter brief synthesis
  app.post<{ Params: { id: string; assetId: string } }>(
    '/projects/:id/assets/:assetId/ingest-pdf',
    { preHandler: ctx.requirePermission('assets:write') },
    async (req) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      if (!UUID.test(req.params.assetId)) throw notFound('Asset not found');
      const [asset] = await ctx.db
        .select()
        .from(assets)
        .where(and(eq(assets.id, req.params.assetId), eq(assets.projectId, project.id)))
        .limit(1);
      if (!asset || asset.status !== 'ready') throw notFound('Asset not found');
      if (asset.kind !== 'brand_pdf' && !asset.mimeType.includes('pdf')) {
        throw badRequest('Only PDF assets can be ingested by the PDF worker', 'invalid_asset_kind');
      }

      const body = ctx.parse(ingestPdfRequestSchema, req.body ?? {});
      const pdfBytes = await ctx.storage.getObject(asset.storageKey);
      if (!pdfBytes) throw notFound('PDF file missing in private storage');

      const workerResult = await ctx.pdfCompute.ingestPdf(pdfBytes, body.selectedPages);

      const pageSummaries: PdfPageSummary[] = [];
      for (const page of workerResult.pages) {
        const thumbBytes = Buffer.from(page.thumbnailBase64, 'base64');
        const thumbId = randomUUID();
        const thumbName = `${asset.filename.replace(/\.pdf$/i, '')}-p${page.pageNumber}.png`;
        const thumbKey = `org/${project.orgId}/projects/${project.id}/assets/${thumbId}-${thumbName}`;
        const storedThumb = await ctx.storage.putObject(thumbKey, thumbBytes, 'image/png');

        const [thumbRow] = await ctx.db
          .insert(assets)
          .values({
            id: thumbId,
            projectId: project.id,
            orgId: project.orgId,
            uploadedBy: req.auth!.user.id,
            kind: 'pdf_page_preview',
            filename: thumbName,
            mimeType: 'image/png',
            sizeBytes: storedThumb.sizeBytes,
            sha256: storedThumb.sha256,
            storageKey: thumbKey,
            status: 'ready',
            metadata: { sourceAssetId: asset.id, notes: `PDF page ${page.pageNumber}` },
          })
          .returning();

        const signed = await ctx.storage.createSignedDownloadUrl(thumbKey, {
          ttlSeconds: 600,
          filename: thumbName,
          contentType: 'image/png',
        });

        pageSummaries.push({
          pageNumber: page.pageNumber,
          widthPt: page.widthPt,
          heightPt: page.heightPt,
          textPreview: page.textPreview,
          extractedColorsHex: page.extractedColorsHex,
          fonts: page.fonts,
          imageCount: page.imageCount,
          thumbnailAssetId: thumbRow!.id,
          thumbnailUrl: signed.url,
        });
      }

      let brief: PdfExtractedBrief = {
        colorsHex: workerResult.summary.colorsHex,
        typography: workerResult.summary.fonts,
        dimensionsMentioned: workerResult.summary.dimensionsMentioned,
        materialCues: [],
        summary:
          workerResult.summary.combinedText.slice(0, 600) ||
          `Extracted ${workerResult.pages.length} page(s) from ${asset.filename}.`,
        extractedBy: workerResult.workerEngine,
      };

      if (body.synthesizeBrief) {
        try {
          const llmRes = await ctx.modelRouter.generate({
            task: 'pdf-brief-extraction',
            orgId: project.orgId,
            system:
              'You extract structured spatial branding specs from brand books. Return JSON with keys: brandName, colorsHex (array), typography (array), dimensionsMentioned (array), materialCues (array), summary (string).',
            prompt: `PDF: ${asset.filename}\nPages: ${workerResult.selectedPages.join(', ')}\nDetected hex colors: ${workerResult.summary.colorsHex.join(', ')}\nFonts: ${workerResult.summary.fonts.join(', ')}\nDimensions: ${workerResult.summary.dimensionsMentioned.join(', ')}\nText:\n${workerResult.summary.combinedText}`,
            images: workerResult.pages.slice(0, 4).map((p) => ({
              mimeType: 'image/png',
              base64: p.thumbnailBase64,
              role: 'pdf_page' as const,
              label: `Page ${p.pageNumber}`,
            })),
            maxTokens: 900,
          });
          const jsonMatch = llmRes.text.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]) as Partial<PdfExtractedBrief>;
            brief = {
              brandName: parsed.brandName,
              colorsHex:
                parsed.colorsHex && parsed.colorsHex.length > 0
                  ? parsed.colorsHex
                  : workerResult.summary.colorsHex,
              typography:
                parsed.typography && parsed.typography.length > 0
                  ? parsed.typography
                  : workerResult.summary.fonts,
              dimensionsMentioned:
                parsed.dimensionsMentioned && parsed.dimensionsMentioned.length > 0
                  ? parsed.dimensionsMentioned
                  : workerResult.summary.dimensionsMentioned,
              materialCues: parsed.materialCues ?? [],
              summary: parsed.summary || llmRes.text.slice(0, 800),
              extractedBy: `${workerResult.workerEngine} + ${llmRes.provider}:${llmRes.model}`,
            };
          } else {
            brief = {
              ...brief,
              summary: llmRes.text.slice(0, 800),
              extractedBy: `${workerResult.workerEngine} + ${llmRes.provider}:${llmRes.model}`,
            };
          }
        } catch (err) {
          brief.warning =
            err instanceof NoProviderAvailableError
              ? err.message
              : err instanceof Error
                ? err.message
                : 'Model brief synthesis skipped';
        }
      }

      const nextMetadata: AssetMetadata = {
        ...(asset.metadata ?? {}),
        pdf: {
          pageCount: workerResult.pageCount,
          selectedPages: workerResult.selectedPages,
          pages: pageSummaries,
          brief,
          workerEngine: workerResult.workerEngine,
          ingestedAt: new Date().toISOString(),
        },
      };

      const [updated] = await ctx.db
        .update(assets)
        .set({ metadata: nextMetadata })
        .where(eq(assets.id, asset.id))
        .returning();

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'asset.pdf_ingest',
        targetType: 'asset',
        targetId: asset.id,
        metadata: {
          pageCount: workerResult.pageCount,
          selectedPages: workerResult.selectedPages,
          workerEngine: workerResult.workerEngine,
        },
      });

      return { asset: await toAssetDto(ctx, updated!), pdf: nextMetadata.pdf };
    },
  );

  // 2-Point Site-Photo Scale Calibrator -> generates true-scale 1:1 SVG & DXF artifacts
  app.post<{ Params: { id: string; assetId: string } }>(
    '/projects/:id/assets/:assetId/calibrate',
    { preHandler: ctx.requirePermission('assets:write') },
    async (req) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      if (!UUID.test(req.params.assetId)) throw notFound('Asset not found');
      const [asset] = await ctx.db
        .select()
        .from(assets)
        .where(and(eq(assets.id, req.params.assetId), eq(assets.projectId, project.id)))
        .limit(1);
      if (!asset || asset.status !== 'ready') throw notFound('Asset not found');
      if (asset.kind !== 'site_photo') {
        throw badRequest('Scale calibration requires a site_photo asset', 'invalid_asset_kind');
      }

      const input = ctx.parse(scaleCalibrationInputSchema, req.body);
      const calibration = computeScaleCalibration(input);

      let svgAssetDto: AssetDto | null = null;
      let dxfAssetDto: AssetDto | null = null;

      if (input.generateArtifacts !== false) {
        const baseName = asset.filename.replace(/\.[^.]+$/, '');
        const svgString = generateTrueScaleSvg({
          projectName: project.name,
          calibration,
          materialLabel: input.materialLabel,
          finishLabel: input.finishLabel,
          ledLabel: input.ledLabel,
        });
        const svgId = randomUUID();
        const svgName = `${baseName}-true-scale-1to1.svg`;
        const svgKey = `org/${project.orgId}/projects/${project.id}/assets/${svgId}-${svgName}`;
        const svgBuf = Buffer.from(svgString, 'utf8');
        const svgMeta = await ctx.storage.putObject(svgKey, svgBuf, 'image/svg+xml');
        const [svgRow] = await ctx.db
          .insert(assets)
          .values({
            id: svgId,
            projectId: project.id,
            orgId: project.orgId,
            uploadedBy: req.auth!.user.id,
            kind: 'true_scale_svg',
            filename: svgName,
            mimeType: 'image/svg+xml',
            sizeBytes: svgMeta.sizeBytes,
            sha256: svgMeta.sha256,
            storageKey: svgKey,
            status: 'ready',
            metadata: { calibration, sourceAssetId: asset.id },
          })
          .returning();
        svgAssetDto = await toAssetDto(ctx, svgRow!);

        const dxfString = generateTrueScaleDxf({
          projectName: project.name,
          calibration,
          materialLabel: input.materialLabel,
          finishLabel: input.finishLabel,
          ledLabel: input.ledLabel,
        });
        const dxfId = randomUUID();
        const dxfName = `${baseName}-true-scale-1to1.dxf`;
        const dxfKey = `org/${project.orgId}/projects/${project.id}/assets/${dxfId}-${dxfName}`;
        const dxfBuf = Buffer.from(dxfString, 'utf8');
        const dxfMeta = await ctx.storage.putObject(dxfKey, dxfBuf, 'application/dxf');
        const [dxfRow] = await ctx.db
          .insert(assets)
          .values({
            id: dxfId,
            projectId: project.id,
            orgId: project.orgId,
            uploadedBy: req.auth!.user.id,
            kind: 'true_scale_dxf',
            filename: dxfName,
            mimeType: 'application/dxf',
            sizeBytes: dxfMeta.sizeBytes,
            sha256: dxfMeta.sha256,
            storageKey: dxfKey,
            status: 'ready',
            metadata: { calibration, sourceAssetId: asset.id },
          })
          .returning();
        dxfAssetDto = await toAssetDto(ctx, dxfRow!);
      }

      const nextMetadata: AssetMetadata = {
        ...(asset.metadata ?? {}),
        calibration,
        ...(svgAssetDto || dxfAssetDto
          ? {
              generatedArtifactIds: {
                svgAssetId: svgAssetDto?.id,
                dxfAssetId: dxfAssetDto?.id,
              },
            }
          : {}),
      };

      const [updated] = await ctx.db
        .update(assets)
        .set({
          widthPx: asset.widthPx ?? input.imageWidthPx,
          heightPx: asset.heightPx ?? input.imageHeightPx,
          metadata: nextMetadata,
        })
        .where(eq(assets.id, asset.id))
        .returning();

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'asset.calibrate',
        targetType: 'asset',
        targetId: asset.id,
        metadata: {
          pxPerMm: calibration.pxPerMm,
          knownLengthMm: calibration.knownLengthMm,
          targetArtifactMm: calibration.targetArtifactMm,
        },
      });

      return {
        asset: await toAssetDto(ctx, updated!),
        calibration,
        artifacts: {
          svgAsset: svgAssetDto,
          dxfAsset: dxfAssetDto,
        },
      };
    },
  );

  // Utility hash helper kept deterministic
  void createHash;
}
