import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  IMAGE_DESIGN_NOTICE,
  artworkPlacementFromRegion,
  buildImageDesignSchema,
  createScratchDesignSchema,
  isSignProduct,
  productTypeLabel,
  proposeImageDesignSchema,
  sampleIdForProduct,
  type CadMetadata,
  type CadOp,
  type CadSessionDto,
  type ConfirmImageDesignPart,
  type ImageDesignProductType,
  type ImageDesignProposalDto,
  type ScratchStartingSolid,
} from '@spc/shared';
import { canAccessProject } from '../access';
import type { AppContext } from '../app';
import { audit } from '../audit';
import { fabricationReview } from '../cad-fabrication-review';
import { assets, cadSessions, projects } from '../db/schema';
import { AppError, badRequest, notFound } from '../errors';
import { analyzeDesignImage } from '../image-design-analyze';
import { decodeUploadBase64 } from '../reference-validation';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type WorkerOp = Exclude<CadOp, { type: 'part_spec' }>;

function revisionIdFor(row: typeof cadSessions.$inferSelect): string {
  return createHash('sha256')
    .update(JSON.stringify([row.id, row.currentStepKey, row.currentGlbKey]))
    .digest('hex');
}

function toCadSessionDto(row: typeof cadSessions.$inferSelect): CadSessionDto {
  const base = `/v1/projects/${row.projectId}/cad/sessions/${row.id}`;
  const revisionId = revisionIdFor(row);
  return {
    id: row.id,
    projectId: row.projectId,
    revisionId,
    name: row.name,
    sourceFilename: row.sourceFilename,
    sourceSha256: row.sourceSha256,
    ops: row.ops,
    metadata: fabricationReview(row.metadata, row.ops),
    glbUrl: `${base}/glb?revision=${revisionId}`,
    stepUrl: `${base}/step?revision=${revisionId}`,
    sourceStepUrl: `${base}/source-step`,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function frontFace(metadata: CadMetadata) {
  const faces = metadata.parts.flatMap((part) => part.planarFaces.map((face) => ({ part, face })));
  return faces.sort((a, b) => {
    const aFront = Math.abs(a.face.normal[1]);
    const bFront = Math.abs(b.face.normal[1]);
    if (bFront !== aFront) return bFront - aFront;
    // These templates face -Y. Prefer the front-most plane so a smaller diffuser
    // wins over the larger cabinet face behind it.
    if (a.face.origin[1] !== b.face.origin[1]) return a.face.origin[1] - b.face.origin[1];
    return b.face.areaMm2 - a.face.areaMm2;
  })[0];
}

function sourceFilenameFor(productType: ImageDesignProductType) {
  switch (productType) {
    case 'flat_sign':
      return 'flat-sign-from-image.step';
    case 'dimensional_sign':
      return 'dimensional-sign-from-image.step';
    case 'flat_object':
      return 'flat-object-from-image.step';
    case 'dimensional_object':
      return 'dimensional-object-from-image.step';
  }
}

export function registerImageDesignRoutes(app: FastifyInstance, ctx: AppContext) {
  async function requireProject(
    projectId: string,
    user: NonNullable<Parameters<typeof canAccessProject>[1]>,
  ) {
    if (!UUID.test(projectId)) throw notFound('Project not found');
    const [project] = await ctx.db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project || !(await canAccessProject(ctx.db, user, project))) {
      throw notFound('Project not found');
    }
    return project;
  }

  async function writeArtifacts(artifacts: Array<[key: string, bytes: Buffer]>) {
    try {
      for (const [key, bytes] of artifacts) await ctx.storage.put(key, bytes);
    } catch (error) {
      await Promise.allSettled(artifacts.map(([key]) => ctx.storage.deleteObject(key)));
      throw error;
    }
  }

  async function confirmParts(parts: ConfirmImageDesignPart[], expectedCount: number) {
    const materials = await ctx.compute.getMaterials();
    const materialIds = new Set(materials.map((material) => material.id));
    if (parts.length !== expectedCount) {
      throw badRequest('Confirm materials, thickness and hardware for every CAD part.');
    }
    for (const part of parts) {
      if (!materialIds.has(part.materialId)) {
        throw badRequest('Choose a material from the studio catalog.');
      }
      if (part.spec.stock === null || part.spec.thicknessMm === null) {
        throw badRequest('Confirm stock and thickness for every part.');
      }
      if (part.spec.screws.mode === 'unspecified') {
        throw badRequest(
          'Confirm hardware for every part, including an explicit no-screws choice.',
        );
      }
    }
  }

  async function buildStartingSession(input: {
    project: typeof projects.$inferSelect;
    userId: string;
    sampleId: string;
    name: string;
    sourceFilename: string;
    widthMm: number;
    heightMm: number;
    depthMm: number;
    parts: ConfirmImageDesignPart[];
    artworkRegions?: ImageDesignProposalDto['inferred']['artworkRegions'];
    artworkText?: string;
    auditAction: string;
    auditMetadata: Record<string, unknown>;
  }) {
    const sample = await ctx.compute.generateSample(input.sampleId);
    await confirmParts(input.parts, sample.metadata.parts.length);

    const sessionId = randomUUID();
    const sourceStepKey = `cad/${input.project.id}/${sessionId}/source.step`;

    const geometryOps: WorkerOp[] = [
      {
        id: `scale_${randomUUID().slice(0, 8)}`,
        type: 'scale',
        mode: 'target_dims',
        targetX: input.widthMm,
        targetY: input.depthMm,
        targetZ: input.heightMm,
      },
      ...sample.metadata.parts.map((part, index) => ({
        id: `mat_${randomUUID().slice(0, 8)}`,
        type: 'material_swap' as const,
        partId: part.partId,
        materialId: input.parts[index]!.materialId,
      })),
    ];

    const rebuilt = await ctx.compute.rebuildCad(sample.step, geometryOps);
    if (rebuilt.sourceSha256 !== sample.sourceSha256) {
      throw new AppError(502, 'compute_invalid_response', 'CAD replay did not match the source.');
    }

    let metadata = rebuilt.metadata;
    const artworkOps: WorkerOp[] = [];
    const target = frontFace(metadata);
    const inferredRegions = input.artworkRegions ?? [];
    if (target && inferredRegions.length > 0) {
      const faceWidth = Math.max(1, target.face.bounds2d.uMax - target.face.bounds2d.uMin);
      const faceHeight = Math.max(1, target.face.bounds2d.vMax - target.face.bounds2d.vMin);
      for (const region of inferredRegions) {
        const placed = artworkPlacementFromRegion(region, faceWidth, faceHeight);
        artworkOps.push({
          id: `art_${randomUUID().slice(0, 8)}`,
          type: 'artwork',
          partId: target.part.partId,
          faceId: target.face.faceId,
          source: 'svg',
          mode: 'emboss',
          svgContent: placed.svgContent,
          widthMm: placed.widthMm,
          fontSizeMm: 40,
          xMm: placed.xMm,
          yMm: placed.yMm,
          depthMm: 1.2,
        });
      }
    }
    if (input.artworkText && target) {
      artworkOps.push({
        id: `art_${randomUUID().slice(0, 8)}`,
        type: 'artwork',
        partId: target.part.partId,
        faceId: target.face.faceId,
        source: 'text',
        mode: 'emboss',
        text: input.artworkText,
        fontSizeMm: Math.max(12, Math.min(80, input.heightMm * 0.18)),
        xMm: 0,
        yMm: 0,
        depthMm: 1,
      });
    }

    let step = rebuilt.step;
    let glb = rebuilt.glb;
    if (artworkOps.length > 0) {
      const withArt = await ctx.compute.rebuildCad(sample.step, [...geometryOps, ...artworkOps]);
      if (withArt.sourceSha256 !== sample.sourceSha256) {
        throw new AppError(502, 'compute_invalid_response', 'CAD replay did not match the source.');
      }
      metadata = withArt.metadata;
      step = withArt.step;
      glb = withArt.glb;
    }

    // Bake the starting model into the source STEP. SVG artwork cannot stay in
    // the replay stack because later CAD edits reject unverified SVG operations.
    const ingested = await ctx.compute.ingestStep(input.sourceFilename, step);
    metadata = ingested.metadata;
    glb = ingested.glb;

    const ops: CadOp[] = metadata.parts.flatMap((part, index) => {
      const spec = input.parts[index]?.spec;
      if (!spec) return [];
      return [
        {
          id: `spec_${randomUUID().slice(0, 8)}`,
          type: 'part_spec' as const,
          partId: part.partId,
          spec,
        },
      ];
    });

    const keys = {
      currentStepKey: `cad/${input.project.id}/${sessionId}/revisions/${randomUUID()}/model.step`,
      currentGlbKey: `cad/${input.project.id}/${sessionId}/revisions/${randomUUID()}/model.glb`,
    };
    await writeArtifacts([
      [sourceStepKey, step],
      [keys.currentStepKey, step],
      [keys.currentGlbKey, glb],
    ]);

    let created: typeof cadSessions.$inferSelect | undefined;
    try {
      created = await ctx.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(cadSessions)
          .values({
            id: sessionId,
            projectId: input.project.id,
            name: input.name,
            sourceFilename: input.sourceFilename,
            sourceSha256: ingested.sourceSha256,
            sourceStepKey,
            ...keys,
            ops,
            metadata: { ...metadata, appliedOpsCount: ops.length },
            createdBy: input.userId,
          })
          .returning();
        if (!row) throw new Error('Failed to insert CAD session');
        await audit(tx, {
          actorId: input.userId,
          action: input.auditAction,
          targetType: 'cad_session',
          targetId: row.id,
          metadata: {
            projectId: input.project.id,
            manufacturingConfirmed: true,
            ...input.auditMetadata,
          },
        });
        return row;
      });
    } catch (error) {
      await Promise.allSettled(
        [sourceStepKey, keys.currentStepKey, keys.currentGlbKey].map((key) =>
          ctx.storage.deleteObject(key),
        ),
      );
      throw error;
    }

    return created;
  }

  app.post<{ Params: { id: string } }>(
    '/projects/:id/image-designs/propose',
    { preHandler: ctx.requirePermission('cad:write'), bodyLimit: 36 * 1024 * 1024 },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const input = ctx.parse(proposeImageDesignSchema, req.body);
      const bytes = decodeUploadBase64(input.dataBase64);
      const analysis = await analyzeDesignImage(bytes, input.mimeType, input.filename);

      const id = randomUUID();
      const safeName =
        input.filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'design.png';
      const storageKey = `org/${project.orgId}/projects/${project.id}/assets/${id}-${safeName}`;
      const stored = await ctx.storage.putObject(storageKey, bytes, analysis.mimeType);
      let created: typeof assets.$inferSelect | undefined;
      try {
        [created] = await ctx.db
          .insert(assets)
          .values({
            id,
            projectId: project.id,
            orgId: project.orgId,
            uploadedBy: req.auth!.user.id,
            kind: 'style_ref',
            filename: input.filename,
            mimeType: analysis.mimeType,
            sizeBytes: stored.sizeBytes,
            sha256: stored.sha256,
            storageKey,
            widthPx: analysis.widthPx,
            heightPx: analysis.heightPx,
            status: 'ready',
            metadata: {
              notes: IMAGE_DESIGN_NOTICE,
              imageDesign: {
                analyzer: analysis.analyzer,
                liveAi: false,
                inferred: analysis.inferred,
              },
            },
          })
          .returning();
        if (!created) throw new Error('Failed to store design image');
      } catch (error) {
        await ctx.storage.deleteObject(storageKey).catch(() => undefined);
        throw error;
      }

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'image_design.propose',
        targetType: 'asset',
        targetId: created.id,
        metadata: { projectId: project.id, analyzer: analysis.analyzer, liveAi: false },
      });

      const proposal: ImageDesignProposalDto = {
        assetId: created.id,
        filename: created.filename,
        mimeType: created.mimeType,
        widthPx: analysis.widthPx,
        heightPx: analysis.heightPx,
        analyzer: analysis.analyzer,
        liveAi: false,
        notice: analysis.notice,
        inferred: analysis.inferred,
      };
      return reply.status(201).send({ proposal });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/projects/:id/image-designs/build',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const input = ctx.parse(buildImageDesignSchema, req.body);
      const [asset] = await ctx.db
        .select()
        .from(assets)
        .where(and(eq(assets.id, input.assetId), eq(assets.projectId, project.id)))
        .limit(1);
      if (!asset || asset.status !== 'ready' || !asset.metadata?.imageDesign) {
        throw notFound('Design image not found');
      }

      const created = await buildStartingSession({
        project,
        userId: req.auth!.user.id,
        sampleId: sampleIdForProduct(input.productType),
        name: `${productTypeLabel(input.productType)} from ${asset.filename}`,
        sourceFilename: sourceFilenameFor(input.productType),
        widthMm: input.widthMm,
        heightMm: input.heightMm,
        depthMm: input.depthMm,
        parts: input.parts,
        artworkRegions: asset.metadata.imageDesign.inferred.artworkRegions ?? [],
        artworkText: input.artworkText,
        auditAction: 'image_design.build',
        auditMetadata: {
          assetId: asset.id,
          productType: input.productType,
          signFlow: isSignProduct(input.productType),
        },
      });

      return reply.status(201).send({
        session: toCadSessionDto(created),
        notice: IMAGE_DESIGN_NOTICE,
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/projects/:id/designs/scratch',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const input = ctx.parse(createScratchDesignSchema, req.body);
      const startingSolid: ScratchStartingSolid = input.startingSolid;
      const created = await buildStartingSession({
        project,
        userId: req.auth!.user.id,
        sampleId: startingSolid,
        name:
          input.name ??
          (startingSolid === 'blank_box'
            ? 'From scratch · blank box'
            : 'From scratch · blank plate'),
        sourceFilename: `${startingSolid}-from-scratch.step`,
        widthMm: input.widthMm,
        heightMm: input.heightMm,
        depthMm: input.depthMm,
        parts: input.parts,
        auditAction: 'design.scratch',
        auditMetadata: { startingSolid },
      });

      return reply.status(201).send({
        session: toCadSessionDto(created),
        notice:
          'From-scratch models start from a simple solid. Confirmed size, material, thickness and hardware become the CAD envelope and fabrication notes.',
      });
    },
  );
}
