import cors from '@fastify/cors';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError, type ZodType } from 'zod';
import { hasPermission, type Permission } from '@spc/shared';
import { AuthService, type AuthContext } from './auth-service';
import { HttpComputeClient, type ComputeClient } from './compute-client';
import { DefaultPdfComputeClient, type PdfComputeClient } from './compute/pdf-client';
import type { Config } from './config';
import type { Db } from './db';
import { AppError, badRequest, forbidden, unauthorized } from './errors';
import { createDefaultProviders, ModelRouter } from './model-router';
import { registerAdminRoutes } from './routes/admin';
import { registerAssetRoutes } from './routes/assets';
import { registerAuthRoutes } from './routes/auth';
import { registerCadRoutes } from './routes/cad';
import { registerConceptRoutes } from './routes/concepts';
import { registerImageDesignRoutes } from './routes/image-design';
import { registerKbRoutes } from './routes/kb';
import { registerProjectRoutes } from './routes/projects';
import {
  createStorageDriver,
  withArtifactStorage,
  type StorageDriver,
  type StudioStorage,
} from './storage';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

export interface AppDeps {
  db: Db;
  config: Config;
  modelRouter?: ModelRouter;
  computeClient?: ComputeClient;
  storage?: StorageDriver;
  pdfCompute?: PdfComputeClient;
}

export interface AppContext {
  db: Db;
  config: Config;
  auth: AuthService;
  modelRouter: ModelRouter;
  compute: ComputeClient;
  storage: StudioStorage;
  pdfCompute: PdfComputeClient;
  /** Requires a valid session. Blocks accounts that still must change their password. */
  requireAuth: (opts?: { allowPasswordChange?: boolean }) => (req: FastifyRequest) => Promise<void>;
  requirePermission: (permission: Permission) => (req: FastifyRequest) => Promise<void>;
  parse: <T>(schema: ZodType<T>, data: unknown) => T;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { db, config } = deps;
  const app = Fastify({
    logger: config.env === 'development',
    bodyLimit: 256 * 1024,
    routerOptions: { maxParamLength: 2048 },
  });
  const auth = new AuthService(db, config);
  const modelRouter = deps.modelRouter ?? new ModelRouter(createDefaultProviders(config.modelKeys));
  const compute = deps.computeClient ?? new HttpComputeClient(config.computeUrl);
  const storage = withArtifactStorage(deps.storage ?? createStorageDriver(config));
  const pdfCompute = deps.pdfCompute ?? new DefaultPdfComputeClient(config);

  await app.register(cors, { origin: config.corsOrigins, credentials: false });
  app.decorateRequest('auth', undefined);

  app.setErrorHandler((err: unknown, _req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'validation_error',
          message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        },
      });
    }
    const fastifyErr = err as { statusCode?: number; message?: string };
    if (fastifyErr.statusCode && fastifyErr.statusCode < 500) {
      return reply
        .status(fastifyErr.statusCode)
        .send({ error: { code: 'bad_request', message: fastifyErr.message ?? 'Bad request' } });
    }
    app.log.error(err);
    return reply
      .status(500)
      .send({ error: { code: 'internal', message: 'Internal server error' } });
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: { code: 'not_found', message: 'Route not found' } }),
  );

  const requireAuth: AppContext['requireAuth'] = (opts) => async (req) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    const ctx = await auth.authenticate(header.slice('Bearer '.length));
    if (ctx.user.mustChangePassword && !opts?.allowPasswordChange) {
      throw new AppError(
        403,
        'password_change_required',
        'You must change your temporary password before continuing',
      );
    }
    req.auth = ctx;
  };

  const requirePermission: AppContext['requirePermission'] = (permission) => async (req) => {
    await requireAuth()(req);
    if (!hasPermission(req.auth!.user.role, permission)) throw forbidden();
  };

  const parse: AppContext['parse'] = (schema, data) => {
    const result = schema.safeParse(data);
    if (!result.success)
      throw badRequest(
        result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        'validation_error',
      );
    return result.data;
  };

  const ctx: AppContext = {
    db,
    config,
    auth,
    modelRouter,
    compute,
    storage,
    pdfCompute,
    requireAuth,
    requirePermission,
    parse,
  };

  app.get('/health', async () => ({ ok: true }));
  await app.register(
    async (v1) => {
      registerAuthRoutes(v1, ctx);
      registerProjectRoutes(v1, ctx);
      registerAdminRoutes(v1, ctx);
      registerKbRoutes(v1, ctx);
      registerAssetRoutes(v1, ctx);
      registerConceptRoutes(v1, ctx);
      registerImageDesignRoutes(v1, ctx);
      await v1.register(async (cad) => {
        cad.addHook('onRoute', (route) => {
          // Keep the CAD limits for STEP uploads and SVG-bearing operation batches.
          if (
            route.method === 'POST' &&
            (route.routePath === '/projects/:id/cad/sessions' ||
              route.routePath === '/projects/:id/cad/sessions/:sessionId/ops')
          ) {
            route.bodyLimit = 64 * 1024 * 1024;
          }
        });
        registerCadRoutes(cad, ctx);
      });
    },
    { prefix: '/v1' },
  );

  return app;
}
