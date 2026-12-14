import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  cadRevisionPreconditionSchema,
  partSpecsFor,
  persistedDrawingSchema,
  createSampleSessionSchema,
  renderJobRequestSchema,
  sheetExportRequestSchema,
  updateOpsSchema,
  uploadStepSessionSchema,
  type CadExportDto,
  type CadMetadata,
  type CadOp,
  type CadSessionDto,
  type RenderJobDto,
  type RenderPreset,
  type SheetExportRequest,
  type SheetSnapshot,
} from '@spc/shared';
import { canAccessProject } from '../access';
import type { AppContext } from '../app';
import { audit } from '../audit';
import { matchesSheetSnapshot } from '../compute-client';
import { cadExports, cadSessions, projects, renderJobs } from '../db/schema';
import { AppError, badRequest, notFound } from '../errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const updateRevisionOpsSchema = updateOpsSchema.extend(cadRevisionPreconditionSchema.shape);
const revisionSheetExportSchema = sheetExportRequestSchema.extend(
  cadRevisionPreconditionSchema.shape,
);
const revisionRenderJobSchema = renderJobRequestSchema.extend(cadRevisionPreconditionSchema.shape);

type CadSessionRow = typeof cadSessions.$inferSelect;

function revisionArtifactKeys(projectId: string, sessionId: string) {
  const prefix = `cad/${projectId}/${sessionId}/revisions/${randomUUID()}`;
  return { currentStepKey: `${prefix}/model.step`, currentGlbKey: `${prefix}/model.glb` };
}

function revisionIdFor(row: CadSessionRow): string {
  // Both immutable pointers are changed together. Legacy pointers also produce a stable token,
  // so existing sessions can be opened and rebuilt without rewriting their stored artifacts.
  return createHash('sha256')
    .update(JSON.stringify([row.id, row.currentStepKey, row.currentGlbKey]))
    .digest('hex');
}

function staleRevision(): AppError {
  return new AppError(
    409,
    'stale_cad_revision',
    'CAD revision changed. Reload the session and retry.',
  );
}

function requireRevision(row: CadSessionRow, expectedRevision: string): string {
  const id = revisionIdFor(row);
  if (id !== expectedRevision) throw staleRevision();
  return id;
}

function partsById(metadata: CadMetadata) {
  const parts = new Map(metadata.parts.map((part) => [part.partId, part]));
  if (!parts.size || parts.size !== metadata.parts.length || parts.size !== metadata.solidCount) {
    throw new AppError(502, 'compute_invalid_response', 'CAD part identities are ambiguous.');
  }
  return parts;
}

function scheduleFor(session: CadSessionRow): SheetSnapshot['partSchedule'] {
  const specs = partSpecsFor(session.ops);
  const parts = partsById(session.metadata);
  for (const id of specs.keys()) {
    if (!parts.has(id)) throw badRequest('A fabrication spec no longer matches a CAD part.');
  }
  const overrides = session.metadata.faceMaterialOverrides ?? {};
  return session.metadata.parts.map((part) => {
    const spec = specs.get(part.partId);
    const faces = part.faceIds ?? part.planarFaces.map((face) => face.faceId);
    const hasOverrides = faces.some((id) => Object.hasOwn(overrides, id));
    const finish =
      part.materialId.replaceAll('_', ' ') + (part.customHex ? ` ${part.customHex}` : '');
    return {
      partId: part.partId,
      name: part.name || part.partId,
      finish: hasOverrides ? `${finish} + face overrides` : finish,
      stock: spec?.stock ?? null,
      thicknessMm: spec?.thicknessMm ?? null,
      screws: spec?.screws ?? { mode: 'unspecified' },
    };
  });
}

// Worker rules see appearance tags, not stock, and cannot infer a sheet gauge
// from the bounding box. Never present those guesses as manufacturing checks.
const finishBasedRules = new Set([
  'tig_weld_min_thickness',
  'paint_before_acrylic_order',
  'led_cavity_depth',
]);

function fabricationReview(metadata: CadMetadata, ops: CadOp[]): CadMetadata {
  const specs = partSpecsFor(ops);
  const dfmIssues = metadata.dfmIssues.filter((issue) => !finishBasedRules.has(issue.code));
  const unchecked = new Set(
    metadata.dfmCoverage?.notChecked ?? [
      'channel_bender_geometry',
      'weld_clearance',
      'paint_assembly_order',
      'actual_led_cavity_depth',
      'actual_cutout_edge_clearance',
    ],
  );
  unchecked.add('stock_weldability');
  unchecked.add('stock_thickness_vs_actual_geometry');
  unchecked.add('screw_fit_clearance_and_thread_engagement');
  unchecked.add('hardware_placement_and_load_capacity');
  dfmIssues.push({
    severity: 'info',
    code: 'fabrication_not_checked',
    message:
      'Stock and screws are schedule notes only. Actual wall thickness, screw fit, hole placement, thread engagement and load capacity were not checked.',
  });
  for (const part of metadata.parts) {
    const spec = specs.get(part.partId);
    if (!spec) continue;
    const { stock, thicknessMm, screws } = spec;
    if (stock === null || screws.mode === 'unspecified') {
      dfmIssues.push({
        severity: 'info',
        code: 'incomplete_part_spec',
        partId: part.partId,
        message: [
          stock === null ? 'Stock and thickness not specified.' : '',
          screws.mode === 'unspecified' ? 'Screws not specified.' : '',
        ]
          .join(' ')
          .trim(),
      });
    }
    if (screws.mode === 'specified' && thicknessMm !== null && screws.lengthMm <= thicknessMm) {
      dfmIssues.push({
        severity: 'warning',
        code: 'screw_length_vs_stock',
        partId: part.partId,
        message: `Screw length (${screws.lengthMm} mm) does not exceed scheduled stock thickness (${thicknessMm} mm). If fastening through this stock, review the joint and required engagement.`,
      });
    }
  }
  return {
    ...metadata,
    dfmIssues,
    dfmCoverage: {
      rulesVersion: `${metadata.dfmCoverage?.rulesVersion ?? 'unknown'} + schedule-v1`,
      notChecked: [...unchecked],
    },
  };
}

function buildAppliedMaterialsMap(metadata: CadMetadata): Record<string, Record<string, unknown>> {
  const existing = (
    metadata as unknown as { appliedMaterials?: Record<string, Record<string, unknown>> }
  ).appliedMaterials;
  if (existing && Object.keys(existing).length > 0) {
    return existing;
  }
  const map: Record<string, Record<string, unknown>> = {};
  for (const part of metadata.parts) {
    map[`part:${part.partId}`] = {
      materialId: part.materialId,
      ...(part.customHex ? { customHex: part.customHex } : {}),
    };
  }
  for (const [faceId, ov] of Object.entries(metadata.faceMaterialOverrides ?? {})) {
    map[`face:${faceId}`] = {
      materialId: ov.materialId,
      ...(ov.customHex ? { customHex: ov.customHex } : {}),
    };
  }
  return map;
}

function toCadSessionDto(row: CadSessionRow): CadSessionDto {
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

function toCadExportDto(row: typeof cadExports.$inferSelect, revision?: string): CadExportDto {
  const query = revision ? `?revision=${revision}` : '';
  return {
    id: row.id,
    sessionId: row.sessionId,
    projectId: row.projectId,
    revisionId: row.revisionId,
    drawing: row.drawing,
    format: row.format,
    filename: row.filename,
    projection: row.projection,
    sheetSize: row.sheetSize,
    purpose: row.purpose,
    downloadUrl: `/v1/projects/${row.projectId}/cad/sessions/${row.sessionId}/sheets/${row.id}${query}`,
    createdAt: row.createdAt.toISOString(),
  };
}

function toRenderJobDto(row: typeof renderJobs.$inferSelect): RenderJobDto {
  const imageUrl =
    row.status === 'completed' && row.imageKey
      ? `/v1/projects/${row.projectId}/cad/sessions/${row.sessionId}/renders/${row.id}/image`
      : null;
  return {
    id: row.id,
    sessionId: row.sessionId,
    projectId: row.projectId,
    revisionId: row.revisionId,
    preset: row.preset as RenderPreset,
    width: row.width,
    height: row.height,
    samples: row.samples,
    status: row.status,
    progressPct: row.progressPct,
    stage: row.stage,
    cacheHit: row.cacheHit,
    error: row.error,
    imageUrl,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export function registerCadRoutes(app: FastifyInstance, ctx: AppContext) {
  async function discardUnpublishedArtifacts(keys: string[]) {
    const results = await Promise.allSettled(keys.map((key) => ctx.storage.deleteObject(key)));
    for (const result of results) {
      if (result.status === 'rejected') {
        app.log.warn({ err: result.reason }, 'Could not discard unpublished CAD artifact');
      }
    }
  }

  async function writeUnpublishedArtifacts(artifacts: Array<[key: string, bytes: Buffer]>) {
    try {
      for (const [key, bytes] of artifacts) await ctx.storage.put(key, bytes);
    } catch (error) {
      await discardUnpublishedArtifacts(artifacts.map(([key]) => key));
      throw error;
    }
  }

  function verifyArtifactRevision(row: CadSessionRow, requested: unknown) {
    // Keep unversioned download URLs working for existing consumers.
    if (requested === undefined) return;
    requireRevision(
      row,
      ctx.parse(cadRevisionPreconditionSchema.shape.expectedRevision, requested),
    );
  }

  async function requireProject(
    projectId: string,
    reqUser: NonNullable<Parameters<typeof canAccessProject>[1]>,
  ) {
    if (!UUID.test(projectId)) throw notFound('Project not found');
    const [project] = await ctx.db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project || !(await canAccessProject(ctx.db, reqUser, project))) {
      throw notFound('Project not found');
    }
    return project;
  }

  async function requireSession(projectId: string, sessionId: string) {
    if (!UUID.test(sessionId)) throw notFound('CAD session not found');
    const [session] = await ctx.db
      .select()
      .from(cadSessions)
      .where(and(eq(cadSessions.id, sessionId), eq(cadSessions.projectId, projectId)))
      .limit(1);
    if (!session) throw notFound('CAD session not found');
    return session;
  }

  async function syncRenderJob(
    row: typeof renderJobs.$inferSelect,
  ): Promise<typeof renderJobs.$inferSelect> {
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') {
      return row;
    }
    const remote = await ctx.compute.getRenderJob(row.computeJobId);
    let imageKey = row.imageKey;
    if (remote.status === 'completed' && !imageKey) {
      const png = await ctx.compute.getRenderResult(row.computeJobId);
      imageKey = `renders/${row.projectId}/${row.sessionId}/${row.id}.png`;
      await ctx.storage.put(imageKey, png);
    }
    const isTerminal =
      remote.status === 'completed' || remote.status === 'failed' || remote.status === 'cancelled';
    const [updated] = await ctx.db
      .update(renderJobs)
      .set({
        status: remote.status,
        progressPct: Math.round(remote.progressPct),
        stage: remote.stage,
        cacheHit: remote.cached,
        error: remote.error,
        imageKey,
        startedAt: row.startedAt ?? new Date(),
        finishedAt: isTerminal ? new Date() : null,
      })
      .where(eq(renderJobs.id, row.id))
      .returning();
    return updated ?? row;
  }

  app.get('/cad/materials', { preHandler: ctx.requirePermission('cad:read') }, async () => ({
    materials: await ctx.compute.getMaterials(),
  }));

  app.get('/cad/samples', { preHandler: ctx.requirePermission('cad:read') }, async () => ({
    samples: await ctx.compute.getSamples(),
  }));

  app.get<{ Params: { id: string } }>(
    '/projects/:id/cad/sessions',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const rows = await ctx.db
        .select()
        .from(cadSessions)
        .where(eq(cadSessions.projectId, project.id))
        .orderBy(desc(cadSessions.updatedAt));
      return { sessions: rows.map(toCadSessionDto) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/projects/:id/cad/sessions',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const input = ctx.parse(uploadStepSessionSchema, req.body);

      const lower = input.filename.toLowerCase();
      if (!lower.endsWith('.step') && !lower.endsWith('.stp')) {
        throw badRequest('Only .step and .stp files are supported', 'invalid_file_type');
      }
      const stepBuf = Buffer.from(input.stepBase64, 'base64');
      if (stepBuf.length === 0) {
        throw badRequest('Uploaded STEP file is empty', 'empty_file');
      }

      const ingested = await ctx.compute.ingestStep(input.filename, stepBuf);
      const sessionId = randomUUID();
      const sourceStepKey = `cad/${project.id}/${sessionId}/source.step`;
      const keys = revisionArtifactKeys(project.id, sessionId);

      await writeUnpublishedArtifacts([
        [sourceStepKey, stepBuf],
        [keys.currentStepKey, stepBuf],
        [keys.currentGlbKey, ingested.glb],
      ]);

      const [created] = await ctx.db
        .insert(cadSessions)
        .values({
          id: sessionId,
          projectId: project.id,
          name: input.name,
          sourceFilename: input.filename,
          sourceSha256: ingested.sourceSha256,
          sourceStepKey,
          ...keys,
          ops: [],
          metadata: ingested.metadata,
          createdBy: req.auth!.user.id,
        })
        .returning();
      if (!created) throw new Error('Failed to insert CAD session');

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'cad.session.create',
        targetType: 'cad_session',
        targetId: created.id,
        metadata: { projectId: project.id, filename: input.filename },
      });

      return reply.status(201).send({ session: toCadSessionDto(created) });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/projects/:id/cad/sessions/sample',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const input = ctx.parse(createSampleSessionSchema, req.body);

      const sample = await ctx.compute.generateSample(input.sampleId);
      const sessionId = randomUUID();
      const sourceStepKey = `cad/${project.id}/${sessionId}/source.step`;
      const keys = revisionArtifactKeys(project.id, sessionId);

      await writeUnpublishedArtifacts([
        [sourceStepKey, sample.step],
        [keys.currentStepKey, sample.step],
        [keys.currentGlbKey, sample.glb],
      ]);

      const [created] = await ctx.db
        .insert(cadSessions)
        .values({
          id: sessionId,
          projectId: project.id,
          name: input.name ?? sample.filename.replace(/\.step$/i, ''),
          sourceFilename: sample.filename,
          sourceSha256: sample.sourceSha256,
          sourceStepKey,
          ...keys,
          ops: [],
          metadata: sample.metadata,
          createdBy: req.auth!.user.id,
        })
        .returning();
      if (!created) throw new Error('Failed to insert CAD session');

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'cad.session.sample',
        targetType: 'cad_session',
        targetId: created.id,
        metadata: { projectId: project.id, sampleId: input.sampleId },
      });

      return reply.status(201).send({ session: toCadSessionDto(created) });
    },
  );

  app.get<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      return { session: toCadSessionDto(session) };
    },
  );

  app.get<{ Params: { id: string; sessionId: string }; Querystring: { revision?: string } }>(
    '/projects/:id/cad/sessions/:sessionId/glb',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      verifyArtifactRevision(session, req.query.revision);
      const buf = await ctx.storage.get(session.currentGlbKey);
      return reply
        .header('content-type', 'model/gltf-binary')
        .header('cache-control', 'no-store')
        .send(buf);
    },
  );

  app.get<{ Params: { id: string; sessionId: string }; Querystring: { revision?: string } }>(
    '/projects/:id/cad/sessions/:sessionId/step',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      verifyArtifactRevision(session, req.query.revision);
      const buf = await ctx.storage.get(session.currentStepKey);
      const safeName = session.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      return reply
        .header('content-type', 'application/step')
        .header('content-disposition', `attachment; filename="${safeName}-modified.step"`)
        .header('cache-control', 'no-store')
        .send(buf);
    },
  );

  app.get<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/source-step',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const buf = await ctx.storage.get(session.sourceStepKey);
      return reply
        .header('content-type', 'application/step')
        .header('content-disposition', `attachment; filename="${session.sourceFilename}"`)
        .send(buf);
    },
  );

  app.post<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/ops',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const input = ctx.parse(updateRevisionOpsSchema, req.body);
      requireRevision(session, input.expectedRevision);

      const opsWithIds = input.ops.map((op, i) => ({
        ...op,
        id: op.id ?? `op_${i + 1}_${randomUUID().slice(0, 6)}`,
      }));
      // Face IDs describe the geometry immediately before an operation. Altering an
      // earlier operation could point a retained face ID at an unrelated surface.
      if (
        opsWithIds.some((op) => 'faceId' in op && !!op.faceId) ||
        session.ops.some((op) => 'faceId' in op && !!op.faceId)
      ) {
        const shared = Math.min(opsWithIds.length, session.ops.length);
        const unchanged = session.ops
          .slice(0, shared)
          .every((op, i) => isDeepStrictEqual(op, opsWithIds[i]));
        if (!unchanged || Math.abs(opsWithIds.length - session.ops.length) > 1) {
          throw badRequest(
            'Face-based edits must be added one at a time. Undo the latest edit before changing earlier geometry.',
          );
        }
      }

      const specs = partSpecsFor(opsWithIds);
      const previous = partsById(session.metadata);
      for (const id of specs.keys()) {
        if (!previous.has(id)) {
          throw badRequest('Select a part in the current CAD revision.', 'invalid_part_target');
        }
      }
      // Allocate IDs in the authored history, not in the filtered worker stack.
      const workerOps = opsWithIds.filter((op) => op.type !== 'part_spec');
      const sourceStep = await ctx.storage.get(session.sourceStepKey);
      const rebuilt = await ctx.compute.rebuildCad(sourceStep, workerOps);
      if (
        rebuilt.sourceSha256 !== session.sourceSha256 ||
        rebuilt.metadata.appliedOpsCount !== workerOps.length
      ) {
        throw new AppError(
          502,
          'compute_invalid_response',
          'CAD replay did not match the source and edits.',
        );
      }
      const current = partsById(rebuilt.metadata);
      for (const id of specs.keys()) {
        if (current.get(id)?.name !== previous.get(id)?.name) {
          throw badRequest('The fabrication target changed during replay.', 'invalid_part_target');
        }
      }
      const metadata = { ...rebuilt.metadata, appliedOpsCount: opsWithIds.length };

      const keys = revisionArtifactKeys(project.id, session.id);
      await writeUnpublishedArtifacts([
        [keys.currentStepKey, rebuilt.step],
        [keys.currentGlbKey, rebuilt.glb],
      ]);

      // On an unknown commit outcome, keep the artifacts: the database may have published them.
      const updated = await ctx.db.transaction(async (tx) => {
        const [published] = await tx
          .update(cadSessions)
          .set({ ...keys, ops: opsWithIds, metadata, updatedAt: new Date() })
          .where(
            and(
              eq(cadSessions.id, session.id),
              eq(cadSessions.projectId, project.id),
              eq(cadSessions.currentStepKey, session.currentStepKey),
              eq(cadSessions.currentGlbKey, session.currentGlbKey),
            ),
          )
          .returning();
        if (!published) return undefined;
        await audit(tx, {
          actorId: req.auth!.user.id,
          action: 'cad.session.rebuild',
          targetType: 'cad_session',
          targetId: session.id,
          metadata: {
            projectId: project.id,
            opsCount: opsWithIds.length,
            revisionId: revisionIdFor(published),
          },
        });
        return published;
      });
      if (!updated) {
        await discardUnpublishedArtifacts(Object.values(keys));
        throw staleRevision();
      }

      return { session: toCadSessionDto(updated) };
    },
  );

  app.get<{ Params: { id: string; sessionId: string }; Querystring: { revision?: string } }>(
    '/projects/:id/cad/sessions/:sessionId/sheets',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const revision = req.query.revision;
      verifyArtifactRevision(session, revision);
      const rows = await ctx.db
        .select()
        .from(cadExports)
        .where(
          and(
            eq(cadExports.sessionId, session.id),
            revision ? eq(cadExports.revisionId, revision) : undefined,
          ),
        )
        .orderBy(desc(cadExports.createdAt));
      // Keep legacy drawings in the full history, not in a verified revision view.
      const snapshot = revision && { modelRevision: revision, partSchedule: scheduleFor(session) };
      return {
        exports: rows
          .filter((row) => !snapshot || matchesSheetSnapshot(row.drawing, snapshot))
          .map((row) => toCadExportDto(row, revision)),
      };
    },
  );

  app.post<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/sheets',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const { expectedRevision, ...input } = ctx.parse(revisionSheetExportSchema, req.body ?? {});
      const revisionId = requireRevision(session, expectedRevision);

      const currentStep = await ctx.storage.get(session.currentStepKey);
      const appliedMaterials = buildAppliedMaterialsMap(session.metadata);
      const options: SheetExportRequest & SheetSnapshot = {
        ...input,
        modelRevision: revisionId,
        partSchedule: scheduleFor(session),
        title: input.title ?? session.name,
        projectName: input.projectName ?? project.name,
        author: input.author ?? req.auth!.user.name,
      };

      const exported = await ctx.compute.exportSheet(currentStep, appliedMaterials, options);
      const drawing = persistedDrawingSchema.safeParse(exported.meta);
      if (
        !drawing.success ||
        !matchesSheetSnapshot(exported.meta, options) ||
        drawing.data.revision !== options.revision ||
        exported.format !== options.format ||
        drawing.data.format !== options.format
      ) {
        throw new AppError(
          502,
          'compute_invalid_response',
          'Compute did not return valid drawing metadata.',
        );
      }
      const exportId = randomUUID();
      const safeName = session.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      const layoutLabel = exported.format === 'dxf' ? 'model-space' : options.sheetSize;
      const filename = `${safeName}-${revisionId.slice(0, 12)}-${options.purpose}-${layoutLabel}.${exported.format}`;
      const fileKey = `sheets/${project.id}/${session.id}/${exportId}.${exported.format}`;
      await ctx.storage.put(fileKey, exported.file);

      // Lock only for publication. A revision change during compute/storage
      // invalidates this result even when both revisions have identical geometry.
      const created = await ctx.db.transaction(async (tx) => {
        const [current] = await tx
          .select({ id: cadSessions.id })
          .from(cadSessions)
          .where(
            and(
              eq(cadSessions.id, session.id),
              eq(cadSessions.currentStepKey, session.currentStepKey),
              eq(cadSessions.currentGlbKey, session.currentGlbKey),
            ),
          )
          .for('update');
        if (!current) return undefined;
        const [row] = await tx
          .insert(cadExports)
          .values({
            id: exportId,
            sessionId: session.id,
            projectId: project.id,
            format: exported.format,
            filename,
            projection: options.projection,
            sheetSize: options.sheetSize,
            purpose: options.purpose,
            fileKey,
            revisionId,
            drawing: drawing.data,
            createdBy: req.auth!.user.id,
          })
          .returning();
        if (!row) throw new Error('Failed to insert CAD export');
        await audit(tx, {
          actorId: req.auth!.user.id,
          action: 'cad.sheet.export',
          targetType: 'cad_export',
          targetId: row.id,
          metadata: {
            projectId: project.id,
            sessionId: session.id,
            format: exported.format,
            revisionId,
          },
        });
        return row;
      });
      if (!created) {
        await discardUnpublishedArtifacts([fileKey]);
        throw staleRevision();
      }

      return reply
        .status(201)
        .send({ export: toCadExportDto(created, revisionId), meta: exported.meta });
    },
  );

  app.get<{
    Params: { id: string; sessionId: string; exportId: string };
    Querystring: { revision?: string };
  }>(
    '/projects/:id/cad/sessions/:sessionId/sheets/:exportId',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      if (!UUID.test(req.params.exportId)) throw notFound('Sheet export not found');
      const [row] = await ctx.db
        .select()
        .from(cadExports)
        .where(and(eq(cadExports.id, req.params.exportId), eq(cadExports.sessionId, session.id)))
        .limit(1);
      if (!row) throw notFound('Sheet export not found');
      if (req.query.revision !== undefined) {
        verifyArtifactRevision(session, req.query.revision);
        const snapshot = { modelRevision: req.query.revision, partSchedule: scheduleFor(session) };
        if (
          row.revisionId !== snapshot.modelRevision ||
          !matchesSheetSnapshot(row.drawing, snapshot)
        ) {
          throw staleRevision();
        }
      }

      const buf = await ctx.storage.get(row.fileKey);
      const mime =
        row.format === 'pdf'
          ? 'application/pdf'
          : row.format === 'svg'
            ? 'image/svg+xml; charset=utf-8'
            : 'application/dxf';
      return reply
        .header('content-type', mime)
        .header('content-disposition', `attachment; filename="${row.filename}"`)
        .header('cache-control', 'no-store')
        .send(buf);
    },
  );

  app.get<{ Params: { id: string; sessionId: string }; Querystring: { revision?: string } }>(
    '/projects/:id/cad/sessions/:sessionId/renders',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      if (req.query.revision) verifyArtifactRevision(session, req.query.revision);
      const rows = await ctx.db
        .select()
        .from(renderJobs)
        .where(
          and(
            eq(renderJobs.sessionId, session.id),
            req.query.revision ? eq(renderJobs.revisionId, req.query.revision) : undefined,
          ),
        )
        .orderBy(desc(renderJobs.createdAt));
      const synced = await Promise.all(rows.map((r) => syncRenderJob(r)));
      return { renders: synced.map(toRenderJobDto) };
    },
  );

  app.post<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/renders',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const input = ctx.parse(revisionRenderJobSchema, req.body ?? {});
      const revisionId = requireRevision(session, input.expectedRevision);

      const glbBuf = await ctx.storage.get(session.currentGlbKey);
      const appliedMaterials = buildAppliedMaterialsMap(session.metadata);
      const submitted = await ctx.compute.submitRender({
        glb: glbBuf,
        appliedMaterials,
        preset: input.preset,
        width: input.width,
        height: input.height,
        samples: input.samples,
      });

      const jobRowId = randomUUID();
      let imageKey: string | null = null;
      if (submitted.status === 'completed') {
        const png = await ctx.compute.getRenderResult(submitted.jobId);
        imageKey = `renders/${project.id}/${session.id}/${jobRowId}.png`;
        await ctx.storage.put(imageKey, png);
      }

      const [created] = await ctx.db
        .insert(renderJobs)
        .values({
          id: jobRowId,
          sessionId: session.id,
          projectId: project.id,
          computeJobId: submitted.jobId,
          preset: input.preset,
          width: input.width,
          height: input.height,
          samples: input.samples,
          status: submitted.status,
          progressPct: Math.round(submitted.progressPct),
          stage: submitted.stage,
          cacheHit: submitted.cached,
          error: submitted.error,
          imageKey,
          revisionId,
          createdBy: req.auth!.user.id,
          startedAt: submitted.status === 'queued' ? null : new Date(),
          finishedAt: submitted.status === 'completed' ? new Date() : null,
        })
        .returning();
      if (!created) throw new Error('Failed to insert render job');

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'cad.render.submit',
        targetType: 'render_job',
        targetId: created.id,
        metadata: { projectId: project.id, sessionId: session.id, preset: input.preset },
      });

      return reply.status(201).send({ render: toRenderJobDto(created) });
    },
  );

  app.get<{ Params: { id: string; sessionId: string; jobId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/renders/:jobId',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      if (!UUID.test(req.params.jobId)) throw notFound('Render job not found');
      const [row] = await ctx.db
        .select()
        .from(renderJobs)
        .where(and(eq(renderJobs.id, req.params.jobId), eq(renderJobs.sessionId, session.id)))
        .limit(1);
      if (!row) throw notFound('Render job not found');
      const synced = await syncRenderJob(row);
      return { render: toRenderJobDto(synced) };
    },
  );

  app.post<{ Params: { id: string; sessionId: string; jobId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/renders/:jobId/cancel',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      if (!UUID.test(req.params.jobId)) throw notFound('Render job not found');
      const [row] = await ctx.db
        .select()
        .from(renderJobs)
        .where(and(eq(renderJobs.id, req.params.jobId), eq(renderJobs.sessionId, session.id)))
        .limit(1);
      if (!row) throw notFound('Render job not found');

      if (row.status === 'queued' || row.status === 'running') {
        const cancelled = await ctx.compute.cancelRenderJob(row.computeJobId);
        const [updated] = await ctx.db
          .update(renderJobs)
          .set({
            status: cancelled.status,
            stage: cancelled.stage,
            finishedAt: new Date(),
          })
          .where(eq(renderJobs.id, row.id))
          .returning();
        return { render: toRenderJobDto(updated ?? row) };
      }
      return { render: toRenderJobDto(row) };
    },
  );

  app.get<{ Params: { id: string; sessionId: string; jobId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/renders/:jobId/image',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      if (!UUID.test(req.params.jobId)) throw notFound('Render job not found');
      const [row] = await ctx.db
        .select()
        .from(renderJobs)
        .where(and(eq(renderJobs.id, req.params.jobId), eq(renderJobs.sessionId, session.id)))
        .limit(1);
      if (!row) throw notFound('Render job not found');
      const synced = await syncRenderJob(row);
      if (synced.status !== 'completed' || !synced.imageKey) {
        throw badRequest(`Render image is not ready (${synced.status})`, 'render_not_ready');
      }
      const png = await ctx.storage.get(synced.imageKey);
      return reply
        .header('content-type', 'image/png')
        .header('content-disposition', `inline; filename="render-${synced.id}.png"`)
        .send(png);
    },
  );
}
