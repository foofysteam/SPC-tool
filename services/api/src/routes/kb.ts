import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dfmCheckInputSchema, updateKbRequestSchema, validateManufacturability } from '@spc/shared';
import { requireProjectAccess } from '../access';
import type { AppContext } from '../app';
import { audit } from '../audit';
import { getActiveKb, listKbHistory, saveKbVersion } from '../kb/service';

const dfmRouteSchema = dfmCheckInputSchema.extend({
  includeAiRemediation: z.boolean().optional().default(false),
});

export function registerKbRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/kb', { preHandler: ctx.requirePermission('kb:read') }, async () => ({
    kb: await getActiveKb(ctx.db),
  }));

  app.get('/kb/history', { preHandler: ctx.requirePermission('kb:manage') }, async () => ({
    versions: await listKbHistory(ctx.db),
  }));

  app.put('/kb', { preHandler: ctx.requirePermission('kb:manage') }, async (req) => {
    const body = ctx.parse(updateKbRequestSchema, req.body);
    const updated = await saveKbVersion(ctx.db, body.catalog, req.auth!.user.id, body.notes);
    await audit(ctx.db, {
      actorId: req.auth!.user.id,
      action: 'kb.update',
      targetType: 'kb_snapshot',
      targetId: String(updated.version),
      metadata: { notes: updated.notes },
    });
    return { kb: updated };
  });

  app.post<{ Params: { id: string } }>(
    '/projects/:id/dfm/validate',
    { preHandler: ctx.requirePermission('dfm:validate') },
    async (req) => {
      const project = await requireProjectAccess(ctx.db, req.auth!.user, req.params.id);
      const input = ctx.parse(dfmRouteSchema, req.body);
      const kb = await getActiveKb(ctx.db);
      const report = validateManufacturability(kb.catalog, input);

      if (input.includeAiRemediation && report.violations.length > 0) {
        try {
          const llm = await ctx.modelRouter.generate({
            task: 'dfm-remediation',
            orgId: project.orgId,
            system:
              'You are SpaceCrafter manufacturing lead. Give concise, actionable shop-floor fixes for each DFM violation across CNC, laser, channel bender, welding, paint shop, and LED rules.',
            prompt: `Design spec: ${report.compiledConstraintsSummary}\nViolations:\n${report.violations
              .map((v) => `- [${v.severity.toUpperCase()}] ${v.code} (${v.process}): ${v.message}`)
              .join('\n')}\nProvide concrete remediation steps.`,
            maxTokens: 600,
          });
          report.remediation = {
            provider: llm.provider,
            model: llm.model,
            summary: llm.text,
          };
        } catch (err) {
          report.remediation = {
            unavailableReason:
              err instanceof Error ? err.message : 'AI remediation unavailable without API keys.',
          };
        }
      }

      return { kbVersion: kb.version, report };
    },
  );
}
