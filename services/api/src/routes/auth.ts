import type { FastifyInstance } from 'fastify';
import {
  changePasswordSchema,
  loginRequestSchema,
  logoutRequestSchema,
  refreshRequestSchema,
} from '@spc/shared';
import type { AppContext } from '../app';
import { toPublicUser } from '../users';

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext) {
  // There is intentionally no public signup route: seats are issued by admins only.
  app.post('/auth/login', async (req) => ctx.auth.login(ctx.parse(loginRequestSchema, req.body)));

  app.post('/auth/refresh', async (req) =>
    ctx.auth.refresh(ctx.parse(refreshRequestSchema, req.body)),
  );

  app.post('/auth/logout', async (req, reply) => {
    await ctx.auth.logout(ctx.parse(logoutRequestSchema, req.body).refreshToken);
    return reply.status(204).send();
  });

  app.post(
    '/auth/change-password',
    { preHandler: ctx.requireAuth({ allowPasswordChange: true }) },
    async (req, reply) => {
      const body = ctx.parse(changePasswordSchema, req.body);
      await ctx.auth.changePassword(req.auth!, body.currentPassword, body.newPassword);
      return reply.status(204).send();
    },
  );

  app.get('/me', { preHandler: ctx.requireAuth({ allowPasswordChange: true }) }, async (req) => ({
    user: toPublicUser(req.auth!.user),
  }));
}
