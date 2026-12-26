import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  IMAGE_DESIGN_NOTICE,
  buildImageDesignSchema,
  proposeImageDesignSchema,
  sampleIdForProduct,
  type CadMetadata,
  type CadOp,
  type CadSessionDto,
  type ImageDesignProposalDto,
} from '@spc/shared';
import { canAccessProject } from '../access';
import type { AppContext } from '../app';
import { audit } from '../audit';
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
    metadata: row.metadata,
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
    return b.face.areaMm2 - a.face.areaMm2;
  })[0];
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
      const [created] = await ctx.db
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

      const materials = await ctx.compute.getMaterials();
      const materialIds = new Set(materials.map((material) => material.id));
      for (const part of input.parts) {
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

      const sampleId = sampleIdForProduct(input.productType);
      const sample = await ctx.compute.generateSample(sampleId);
      if (input.parts.length !== sample.metadata.parts.length) {
        throw badRequest('Confirm materials, thickness and hardware for every CAD part.');
      }

      const sessionId = randomUUID();
      const sourceStepKey = `cad/${project.id}/${sessionId}/source.step`;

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
      let step = rebuilt.step;
      let glb = rebuilt.glb;
      const ops: CadOp[] = [...geometryOps];

      if (input.artworkText) {
        const target = frontFace(metadata);
        if (target) {
          const artwork: WorkerOp = {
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
          };
          const withArt = await ctx.compute.rebuildCad(sample.step, [...geometryOps, artwork]);
          metadata = withArt.metadata;
          step = withArt.step;
          glb = withArt.glb;
          ops.push(artwork);
        }
      }

      for (const [index, part] of metadata.parts.entries()) {
        ops.push({
          id: `spec_${randomUUID().slice(0, 8)}`,
          type: 'part_spec',
          partId: part.partId,
          spec: input.parts[index]!.spec,
        });
      }

      const keys = {
        currentStepKey: `cad/${project.id}/${sessionId}/revisions/${randomUUID()}/model.step`,
        currentGlbKey: `cad/${project.id}/${sessionId}/revisions/${randomUUID()}/model.glb`,
      };
      await writeArtifacts([
        [sourceStepKey, sample.step],
        [keys.currentStepKey, step],
        [keys.currentGlbKey, glb],
      ]);

      const [created] = await ctx.db
        .insert(cadSessions)
        .values({
          id: sessionId,
          projectId: project.id,
          name: `${input.productType === 'flat_sign' ? 'Flat sign' : 'Dimensional sign'} from ${asset.filename}`,
          sourceFilename: sample.filename,
          sourceSha256: sample.sourceSha256,
          sourceStepKey,
          ...keys,
          ops,
          metadata: { ...metadata, appliedOpsCount: ops.length },
          createdBy: req.auth!.user.id,
        })
        .returning();
      if (!created) throw new Error('Failed to insert CAD session');

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'image_design.build',
        targetType: 'cad_session',
        targetId: created.id,
        metadata: {
          projectId: project.id,
          assetId: asset.id,
          productType: input.productType,
          manufacturingConfirmed: true,
        },
      });

      return reply.status(201).send({
        session: toCadSessionDto(created),
        notice: IMAGE_DESIGN_NOTICE,
      });
    },
  );
}
