import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  compileDeterministicGroundedPrompt,
  generateConceptRequestSchema,
  validateManufacturability,
  type ConceptDto,
  type ModelImageInput,
  type ModelImageRole,
  type ShopProcessId,
} from '@spc/shared';
import { requireProjectAccess } from '../access';
import type { AppContext } from '../app';
import { audit } from '../audit';
import { assets, concepts } from '../db/schema';
import { badRequest } from '../errors';
import { getActiveKb } from '../kb/service';
import { NoProviderAvailableError } from '../model-router';

async function toConceptDto(
  ctx: AppContext,
  row: typeof concepts.$inferSelect,
): Promise<ConceptDto> {
  let imageUrl: string | null = null;
  if (row.imageAssetId) {
    const [imgAsset] = await ctx.db
      .select()
      .from(assets)
      .where(eq(assets.id, row.imageAssetId))
      .limit(1);
    if (imgAsset && imgAsset.status === 'ready') {
      const signed = await ctx.storage.createSignedDownloadUrl(imgAsset.storageKey, {
        ttlSeconds: 600,
        filename: imgAsset.filename,
        contentType: imgAsset.mimeType,
      });
      imageUrl = signed.url;
    }
  }
  return {
    id: row.id,
    projectId: row.projectId,
    createdBy: row.createdBy,
    prompt: row.prompt,
    compiledPrompt: row.compiledPrompt,
    negativeConstraints: row.negativeConstraints,
    provider: row.provider,
    model: row.model,
    promptCompiler: row.promptCompiler,
    kbVersion: row.kbVersion,
    status: row.status,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    imageAssetId: row.imageAssetId,
    imageUrl,
    dfmReport: row.dfmReport,
    referenceSummary: row.referenceSummary,
    createdAt: row.createdAt.toISOString(),
  };
}

export function registerConceptRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Params: { id: string } }>(
    '/projects/:id/concepts',
    { preHandler: ctx.requireAuth() },
    async (req) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      const rows = await ctx.db
        .select()
        .from(concepts)
        .where(eq(concepts.projectId, project.id))
        .orderBy(desc(concepts.createdAt))
        .limit(50);
      return { concepts: await Promise.all(rows.map((r) => toConceptDto(ctx, r))) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/projects/:id/concepts/generate',
    { preHandler: ctx.requirePermission('concepts:generate'), bodyLimit: 4 * 1024 * 1024 },
    async (req, reply) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      const input = ctx.parse(generateConceptRequestSchema, req.body);
      const kb = await getActiveKb(ctx.db);

      const archetype = kb.catalog.archetypes.find((a) => a.id === input.archetypeId) ?? null;
      const material = kb.catalog.materials.find((m) => m.id === input.materialId) ?? null;
      const finish = kb.catalog.finishes.find((f) => f.id === input.finishId) ?? null;
      const ledModule = input.ledModuleId
        ? (kb.catalog.ledModules.find((l) => l.id === input.ledModuleId) ?? null)
        : null;

      const processIds: ShopProcessId[] = input.processIds ??
        archetype?.defaultProcesses ?? ['cnc_router', 'general_fab'];

      // Load and verify every referenced asset belongs strictly to this project
      const requestedIds = [
        input.sitePhotoAssetId,
        ...input.brandLogoAssetIds,
        ...input.styleRefAssetIds,
        input.brandPdfAssetId,
      ].filter((v): v is string => Boolean(v));

      const refRows =
        requestedIds.length > 0
          ? await ctx.db
              .select()
              .from(assets)
              .where(and(eq(assets.projectId, project.id), inArray(assets.id, requestedIds)))
          : [];

      const byId = new Map(refRows.map((r) => [r.id, r]));
      for (const id of requestedIds) {
        if (!byId.has(id)) {
          throw badRequest(
            `Referenced asset "${id}" was not found in this project`,
            'invalid_reference_asset',
          );
        }
      }

      const sitePhoto = input.sitePhotoAssetId ? byId.get(input.sitePhotoAssetId) : undefined;
      const brandPdf = input.brandPdfAssetId ? byId.get(input.brandPdfAssetId) : undefined;

      // Apply calibrated site dimensions when available
      const cal = sitePhoto?.metadata?.calibration;
      const effectiveDimensionsMm = cal?.targetArtifactMm
        ? {
            width: cal.targetArtifactMm.widthMm,
            height: cal.targetArtifactMm.heightMm,
            depth: input.dimensionsMm.depth,
          }
        : input.dimensionsMm;

      const calibrationSummary = cal
        ? `Calibrated ${cal.referenceLabel} (${cal.knownLengthMm} mm = ${cal.pixelDistance} px, ${cal.pxPerMm} px/mm); wall ${cal.photoRealWidthMm}×${cal.photoRealHeightMm} mm${
            cal.targetArtifactMm
              ? `; target placement ${cal.targetArtifactMm.widthMm}×${cal.targetArtifactMm.heightMm} mm`
              : ''
          }`
        : undefined;

      const dfmReport = validateManufacturability(kb.catalog, {
        archetypeId: input.archetypeId,
        environment: input.environment,
        dimensionsMm: effectiveDimensionsMm,
        materialId: input.materialId,
        thicknessMm: input.thicknessMm,
        finishId: input.finishId,
        processIds,
        ledModuleId: input.ledModuleId,
        allowSeamSplit: input.allowSeamSplit,
      });

      const pdfBrief = brandPdf?.metadata?.pdf?.brief;
      const brandColorsHex = pdfBrief?.colorsHex ?? [];
      const brandNotes = pdfBrief?.summary;

      // Collect multimodal image references from private storage
      const refImages: ModelImageInput[] = [];
      const loadRefImage = async (
        assetRow: typeof assets.$inferSelect,
        role: ModelImageRole,
        label: string,
      ) => {
        if (!assetRow.mimeType.startsWith('image/')) return;
        const buf = await ctx.storage.getObject(assetRow.storageKey);
        if (!buf) return;
        refImages.push({
          mimeType: assetRow.mimeType,
          base64: buf.toString('base64'),
          role,
          label,
        });
      };

      if (sitePhoto) await loadRefImage(sitePhoto, 'site_photo', sitePhoto.filename);
      if (input.siteMaskDataUrl) {
        const b64 = input.siteMaskDataUrl.includes(',')
          ? (input.siteMaskDataUrl.split(',').pop() ?? '')
          : input.siteMaskDataUrl;
        if (b64) {
          refImages.push({
            mimeType: 'image/png',
            base64: b64,
            role: 'site_mask',
            label: 'Inpainting placement mask',
          });
        }
      }
      for (const logoId of input.brandLogoAssetIds) {
        const row = byId.get(logoId);
        if (row) await loadRefImage(row, 'brand_logo', row.filename);
      }
      for (const styleId of input.styleRefAssetIds) {
        const row = byId.get(styleId);
        if (row) await loadRefImage(row, 'style_ref', row.filename);
      }
      if (brandPdf?.metadata?.pdf) {
        const pageSet = new Set(
          input.selectedPdfPages.length > 0
            ? input.selectedPdfPages
            : brandPdf.metadata.pdf.selectedPages,
        );
        const matchingThumbs = brandPdf.metadata.pdf.pages
          .filter((p) => pageSet.has(p.pageNumber) && p.thumbnailAssetId)
          .slice(0, 3);
        if (matchingThumbs.length > 0) {
          const thumbIds = matchingThumbs.map((t) => t.thumbnailAssetId!);
          const thumbRows = await ctx.db
            .select()
            .from(assets)
            .where(and(eq(assets.projectId, project.id), inArray(assets.id, thumbIds)));
          for (const tr of thumbRows) {
            await loadRefImage(tr, 'pdf_page', tr.filename);
          }
        }
      }

      // 1. Material-grounded prompt compilation (Claude Opus 5.5 -> GPT-6.2 Astra -> deterministic fallback)
      const fallbackCompiled = compileDeterministicGroundedPrompt({
        userPrompt: input.prompt,
        archetype,
        material,
        finish,
        ledModule,
        environment: input.environment,
        dimensionsMm: effectiveDimensionsMm,
        thicknessMm: input.thicknessMm,
        brandColorsHex,
        brandNotes,
        calibrationSummary,
        dfmSummary: dfmReport.compiledConstraintsSummary,
      });

      let compiledPrompt = fallbackCompiled.compiledPrompt;
      const negativeConstraints = fallbackCompiled.negativeConstraints;
      let promptCompiler = 'deterministic-kb';

      try {
        const compilerRes = await ctx.modelRouter.generate({
          task: 'prompt-compilation',
          orgId: project.orgId,
          system:
            'You are SpaceCrafter Senior Architectural Signage Director. Compile a single crisp, physically grounded image-generation prompt integrating exact substrate thicknesses, finishes, LED color temperature, brand colors, and real site-photo scale. Reply with the prompt text only.',
          prompt: `User prompt: ${input.prompt}\nPhysical spec: ${dfmReport.compiledConstraintsSummary}\nCalibration: ${calibrationSummary ?? 'None'}\nBrand colors: ${brandColorsHex.join(', ') || 'None'}\nBrand brief: ${brandNotes ?? 'None'}\nDFM status: ${dfmReport.status} (${dfmReport.violations.length} notes)`,
          images: refImages.slice(0, 3),
          maxTokens: 450,
        });
        compiledPrompt = compilerRes.text;
        promptCompiler = `${compilerRes.provider}:${compilerRes.model}`;
      } catch {
        // Graceful fallback to deterministic KB prompt compiler when text LLM keys are missing
        promptCompiler = 'deterministic-kb-fallback';
      }

      const refSummary: ConceptDto['referenceSummary'] = {
        sitePhotoAssetId: input.sitePhotoAssetId ?? null,
        brandLogoAssetIds: input.brandLogoAssetIds,
        styleRefAssetIds: input.styleRefAssetIds,
        brandPdfAssetId: input.brandPdfAssetId ?? null,
        selectedPdfPages: input.selectedPdfPages,
        processIds,
      };

      if (input.compileOnly) {
        const [saved] = await ctx.db
          .insert(concepts)
          .values({
            projectId: project.id,
            orgId: project.orgId,
            createdBy: req.auth!.user.id,
            prompt: input.prompt,
            compiledPrompt,
            negativeConstraints,
            provider: null,
            model: null,
            promptCompiler,
            kbVersion: kb.version,
            status: 'compiled_only',
            dfmReport,
            referenceSummary: refSummary,
          })
          .returning();
        return reply.status(201).send({ concept: await toConceptDto(ctx, saved!) });
      }

      // 2. Route real image generation (Gemini Image / OpenAI Image)
      try {
        const imgRes = await ctx.modelRouter.generateImage({
          prompt: compiledPrompt,
          negativePrompt: negativeConstraints,
          aspectRatio: input.aspectRatio,
          references: refImages,
          preferredProvider: input.preferredProvider,
          orgId: project.orgId,
        });

        const imgBytes = Buffer.from(imgRes.imageBase64, 'base64');
        const assetId = randomUUID();
        const ext = imgRes.mimeType.includes('jpeg') ? 'jpg' : 'png';
        const filename = `concept-${assetId.slice(0, 8)}.${ext}`;
        const storageKey = `org/${project.orgId}/projects/${project.id}/concepts/${assetId}-${filename}`;
        const stored = await ctx.storage.putObject(storageKey, imgBytes, imgRes.mimeType);

        const [imgAsset] = await ctx.db
          .insert(assets)
          .values({
            id: assetId,
            projectId: project.id,
            orgId: project.orgId,
            uploadedBy: req.auth!.user.id,
            kind: 'generated_concept',
            filename,
            mimeType: imgRes.mimeType,
            sizeBytes: stored.sizeBytes,
            sha256: stored.sha256,
            storageKey,
            status: 'ready',
            metadata: { notes: `Generated by ${imgRes.provider}:${imgRes.model}` },
          })
          .returning();

        const [saved] = await ctx.db
          .insert(concepts)
          .values({
            projectId: project.id,
            orgId: project.orgId,
            createdBy: req.auth!.user.id,
            prompt: input.prompt,
            compiledPrompt,
            negativeConstraints,
            provider: imgRes.provider,
            model: imgRes.model,
            promptCompiler,
            kbVersion: kb.version,
            status: 'completed',
            imageAssetId: imgAsset!.id,
            dfmReport,
            referenceSummary: refSummary,
          })
          .returning();

        await audit(ctx.db, {
          actorId: req.auth!.user.id,
          action: 'concept.generate',
          targetType: 'concept',
          targetId: saved!.id,
          metadata: {
            projectId: project.id,
            provider: imgRes.provider,
            model: imgRes.model,
            dfmStatus: dfmReport.status,
          },
        });

        return reply.status(201).send({ concept: await toConceptDto(ctx, saved!) });
      } catch (err) {
        const isMissingKey =
          err instanceof NoProviderAvailableError && err.code === 'model_not_configured';
        const errorCode = isMissingKey
          ? 'model_not_configured'
          : err instanceof NoProviderAvailableError
            ? err.code
            : 'generation_failed';
        const errorMessage = err instanceof Error ? err.message : 'Image generation failed';
        const missingKeys = err instanceof NoProviderAvailableError ? err.missingKeys : [];

        const [failedConcept] = await ctx.db
          .insert(concepts)
          .values({
            projectId: project.id,
            orgId: project.orgId,
            createdBy: req.auth!.user.id,
            prompt: input.prompt,
            compiledPrompt,
            negativeConstraints,
            provider: null,
            model: null,
            promptCompiler,
            kbVersion: kb.version,
            status: 'failed',
            errorCode,
            errorMessage,
            dfmReport,
            referenceSummary: refSummary,
          })
          .returning();

        const status = isMissingKey ? 503 : 502;
        return reply.status(status).send({
          error: {
            code: errorCode,
            message: errorMessage,
            missingKeys,
          },
          concept: await toConceptDto(ctx, failedConcept!),
        });
      }
    },
  );
}
