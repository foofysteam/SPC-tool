import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  createSampleSessionSchema,
  renderJobRequestSchema,
  sheetExportRequestSchema,
  updateOpsSchema,
  uploadStepSessionSchema,
  type CadExportDto,
  type CadMetadata,
  type CadSessionDto,
  type RenderJobDto,
  type RenderPreset,
  type SheetExportRequest,
} from '@spc/shared';
import { canAccessProject } from '../access';
import type { AppContext } from '../app';
import { audit } from '../audit';
import { cadExports, cadSessions, projects, renderJobs } from '../db/schema';
import { badRequest, notFound } from '../errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function toCadSessionDto(row: typeof cadSessions.$inferSelect): CadSessionDto {
  const base = `/v1/projects/${row.projectId}/cad/sessions/${row.id}`;
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    sourceFilename: row.sourceFilename,
    sourceSha256: row.sourceSha256,
    ops: row.ops,
    metadata: row.metadata,
    glbUrl: `${base}/glb`,
    stepUrl: `${base}/step`,
    sourceStepUrl: `${base}/source-step`,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toCadExportDto(row: typeof cadExports.$inferSelect): CadExportDto {
  return {
    id: row.id,
    sessionId: row.sessionId,
    projectId: row.projectId,
    format: row.format,
    filename: row.filename,
    projection: row.projection,
    sheetSize: row.sheetSize,
    purpose: row.purpose,
    downloadUrl: `/v1/projects/${row.projectId}/cad/sessions/${row.sessionId}/sheets/${row.id}`,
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
      const currentStepKey = `cad/${project.id}/${sessionId}/current.step`;
      const currentGlbKey = `cad/${project.id}/${sessionId}/current.glb`;

      await ctx.storage.put(sourceStepKey, stepBuf);
      await ctx.storage.put(currentStepKey, stepBuf);
      await ctx.storage.put(currentGlbKey, ingested.glb);

      const [created] = await ctx.db
        .insert(cadSessions)
        .values({
          id: sessionId,
          projectId: project.id,
          name: input.name,
          sourceFilename: input.filename,
          sourceSha256: ingested.sourceSha256,
          sourceStepKey,
          currentStepKey,
          currentGlbKey,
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
      const currentStepKey = `cad/${project.id}/${sessionId}/current.step`;
      const currentGlbKey = `cad/${project.id}/${sessionId}/current.glb`;

      await ctx.storage.put(sourceStepKey, sample.step);
      await ctx.storage.put(currentStepKey, sample.step);
      await ctx.storage.put(currentGlbKey, sample.glb);

      const [created] = await ctx.db
        .insert(cadSessions)
        .values({
          id: sessionId,
          projectId: project.id,
          name: input.name ?? sample.filename.replace(/\.step$/i, ''),
          sourceFilename: sample.filename,
          sourceSha256: sample.sourceSha256,
          sourceStepKey,
          currentStepKey,
          currentGlbKey,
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

  app.get<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/glb',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const buf = await ctx.storage.get(session.currentGlbKey);
      return reply
        .header('content-type', 'model/gltf-binary')
        .header('cache-control', 'no-store')
        .send(buf);
    },
  );

  app.get<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/step',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const buf = await ctx.storage.get(session.currentStepKey);
      const safeName = session.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      return reply
        .header('content-type', 'application/step')
        .header('content-disposition', `attachment; filename="${safeName}-modified.step"`)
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
      const input = ctx.parse(updateOpsSchema, req.body);

      const opsWithIds = input.ops.map((op, i) => ({
        ...op,
        id: op.id ?? `op_${i + 1}_${randomUUID().slice(0, 6)}`,
      }));

      const sourceStep = await ctx.storage.get(session.sourceStepKey);
      const rebuilt = await ctx.compute.rebuildCad(sourceStep, opsWithIds);

      await ctx.storage.put(session.currentStepKey, rebuilt.step);
      await ctx.storage.put(session.currentGlbKey, rebuilt.glb);

      const [updated] = await ctx.db
        .update(cadSessions)
        .set({
          ops: opsWithIds,
          metadata: rebuilt.metadata,
          updatedAt: new Date(),
        })
        .where(eq(cadSessions.id, session.id))
        .returning();

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'cad.session.rebuild',
        targetType: 'cad_session',
        targetId: session.id,
        metadata: { projectId: project.id, opsCount: opsWithIds.length },
      });

      return { session: toCadSessionDto(updated ?? session) };
    },
  );

  app.get<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/sheets',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const rows = await ctx.db
        .select()
        .from(cadExports)
        .where(eq(cadExports.sessionId, session.id))
        .orderBy(desc(cadExports.createdAt));
      return { exports: rows.map(toCadExportDto) };
    },
  );

  app.post<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/sheets',
    { preHandler: ctx.requirePermission('cad:write') },
    async (req, reply) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const input = ctx.parse(sheetExportRequestSchema, req.body ?? {});

      const currentStep = await ctx.storage.get(session.currentStepKey);
      const appliedMaterials = buildAppliedMaterialsMap(session.metadata);
      const options: SheetExportRequest = {
        ...input,
        title: input.title ?? session.name,
        projectName: input.projectName ?? project.name,
        author: input.author ?? req.auth!.user.name,
      };

      const exported = await ctx.compute.exportSheet(currentStep, appliedMaterials, options);
      const exportId = randomUUID();
      const safeName = session.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `${safeName}-${options.purpose}-${options.sheetSize}.${exported.format}`;
      const fileKey = `sheets/${project.id}/${session.id}/${exportId}.${exported.format}`;
      await ctx.storage.put(fileKey, exported.file);

      const [created] = await ctx.db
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
          createdBy: req.auth!.user.id,
        })
        .returning();
      if (!created) throw new Error('Failed to insert CAD export');

      await audit(ctx.db, {
        actorId: req.auth!.user.id,
        action: 'cad.sheet.export',
        targetType: 'cad_export',
        targetId: created.id,
        metadata: { projectId: project.id, sessionId: session.id, format: exported.format },
      });

      return reply.status(201).send({ export: toCadExportDto(created), meta: exported.meta });
    },
  );

  app.get<{ Params: { id: string; sessionId: string; exportId: string } }>(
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
        .send(buf);
    },
  );

  app.get<{ Params: { id: string; sessionId: string } }>(
    '/projects/:id/cad/sessions/:sessionId/renders',
    { preHandler: ctx.requirePermission('cad:read') },
    async (req) => {
      const project = await requireProject(req.params.id, req.auth!.user);
      const session = await requireSession(project.id, req.params.sessionId);
      const rows = await ctx.db
        .select()
        .from(renderJobs)
        .where(eq(renderJobs.sessionId, session.id))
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
      const input = ctx.parse(renderJobRequestSchema, req.body ?? {});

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
