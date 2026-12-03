import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ProjectDto } from '@spc/shared';
import { canAccessProject, listAccessibleProjects } from '../access';
import type { AppContext } from '../app';
import { projects } from '../db/schema';
import { notFound } from '../errors';

export const toProjectDto = (p: typeof projects.$inferSelect): ProjectDto => ({
  id: p.id,
  name: p.name,
  orgId: p.orgId,
  createdAt: p.createdAt.toISOString(),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerProjectRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/projects', { preHandler: ctx.requireAuth() }, async (req) => ({
    projects: (await listAccessibleProjects(ctx.db, req.auth!.user)).map(toProjectDto),
  }));

  app.get<{ Params: { id: string } }>(
    '/projects/:id',
    { preHandler: ctx.requireAuth() },
    async (req) => {
      if (!UUID.test(req.params.id)) throw notFound('Project not found');
      const [project] = await ctx.db
        .select()
        .from(projects)
        .where(eq(projects.id, req.params.id))
        .limit(1);
      // 404 (not 403) so clients cannot probe for other tenants' project ids.
      if (!project || !(await canAccessProject(ctx.db, req.auth!.user, project))) {
        throw notFound('Project not found');
      }
      return { project: toProjectDto(project) };
    },
  );

  app.get('/models/status', { preHandler: ctx.requirePermission('models:status') }, async () => ({
    providers: ctx.modelRouter.status(),
  }));
}
