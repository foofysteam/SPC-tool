import { and, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  createOrgSchema,
  createProjectSchema,
  createUserSchema,
  updateUserSchema,
  type IssuedCredential,
  type OrgDto,
} from '@spc/shared';
import { audit } from '../audit';
import type { AppContext } from '../app';
import { auditLog, organizations, projectMembers, projects, sessions, users } from '../db/schema';
import { AppError, badRequest, notFound } from '../errors';
import { generateCredential, hashPassword } from '../security/password';
import { toPublicUser } from '../users';
import { toProjectDto } from './projects';

const toOrgDto = (o: typeof organizations.$inferSelect): OrgDto => ({
  id: o.id,
  name: o.name,
  kind: o.kind,
  createdAt: o.createdAt.toISOString(),
});

export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const manageUsers = { preHandler: ctx.requirePermission('users:manage') };
  const manageOrgs = { preHandler: ctx.requirePermission('orgs:manage') };

  async function getUser(id: string) {
    const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!user) throw notFound('User not found');
    return user;
  }

  async function assignMembers(projectIds: string[], user: typeof users.$inferSelect) {
    if (projectIds.length === 0) return;
    if (user.role !== 'client') {
      throw badRequest('Only client users are assigned to projects', 'invalid_assignment');
    }
    const found = await db.select().from(projects).where(inArray(projects.id, projectIds));
    if (found.length !== new Set(projectIds).size) throw notFound('Project not found');
    if (found.some((p) => p.orgId !== user.orgId)) {
      throw badRequest('Project belongs to a different organization', 'invalid_assignment');
    }
    await db
      .insert(projectMembers)
      .values(found.map((p) => ({ projectId: p.id, userId: user.id })))
      .onConflictDoNothing();
  }

  async function resolveOrg(
    role: 'admin' | 'designer' | 'client',
    orgId: string | null | undefined,
  ) {
    if (role === 'client') {
      if (!orgId) throw badRequest('Client users require an organization', 'org_required');
      const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
      if (!org || org.kind !== 'client')
        throw badRequest('Organization must be a client org', 'invalid_org');
      return org.id;
    }
    const [internal] = orgId
      ? await db.select().from(organizations).where(eq(organizations.id, orgId))
      : await db.select().from(organizations).where(eq(organizations.kind, 'internal')).limit(1);
    if (!internal || internal.kind !== 'internal') {
      throw badRequest('Internal users must belong to the internal organization', 'invalid_org');
    }
    return internal.id;
  }

  app.get('/admin/users', manageUsers, async () => ({
    users: (await db.select().from(users).orderBy(desc(users.createdAt))).map(toPublicUser),
  }));

  app.post('/admin/users', manageUsers, async (req, reply) => {
    const input = ctx.parse(createUserSchema, req.body);
    const email = input.email.trim().toLowerCase();
    const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing) throw new AppError(409, 'email_taken', 'A user with that email already exists');
    const orgId = await resolveOrg(input.role, input.orgId);
    const temporaryPassword = generateCredential();
    const [created] = await db
      .insert(users)
      .values({
        email,
        name: input.name,
        role: input.role,
        orgId,
        passwordHash: await hashPassword(temporaryPassword),
        mustChangePassword: true,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        maxDevices: input.maxDevices ?? 2,
      })
      .returning();
    await assignMembers(input.projectIds ?? [], created!);
    await audit(db, {
      actorId: req.auth!.user.id,
      action: 'user.create',
      targetType: 'user',
      targetId: created!.id,
      metadata: { role: input.role },
    });
    const body: { user: ReturnType<typeof toPublicUser> } & IssuedCredential = {
      user: toPublicUser(created!),
      temporaryPassword,
    };
    return reply.status(201).send(body);
  });

  app.patch<{ Params: { id: string } }>('/admin/users/:id', manageUsers, async (req) => {
    const patch = ctx.parse(updateUserSchema, req.body);
    const user = await getUser(req.params.id);
    const isSelf = user.id === req.auth!.user.id;
    if (isSelf && (patch.disabled === true || (patch.role && patch.role !== 'admin'))) {
      throw badRequest('You cannot disable or demote your own account', 'self_lockout');
    }
    const role = patch.role ?? user.role;
    const orgId =
      patch.role !== undefined || patch.orgId !== undefined
        ? await resolveOrg(
            role,
            patch.orgId !== undefined ? patch.orgId : patch.role !== undefined ? null : user.orgId,
          )
        : user.orgId;
    const [updated] = await db
      .update(users)
      .set({
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.disabled !== undefined && { disabled: patch.disabled }),
        ...(patch.maxDevices !== undefined && { maxDevices: patch.maxDevices }),
        ...(patch.expiresAt !== undefined && {
          expiresAt: patch.expiresAt ? new Date(patch.expiresAt) : null,
        }),
        role,
        orgId,
      })
      .where(eq(users.id, user.id))
      .returning();
    if (patch.disabled === true || patch.role !== undefined) {
      await ctx.auth.revokeAllForUser(user.id, patch.disabled ? 'user_disabled' : 'role_changed');
    }
    if (role !== 'client' || orgId !== user.orgId) {
      await db.delete(projectMembers).where(eq(projectMembers.userId, user.id));
    }
    await audit(db, {
      actorId: req.auth!.user.id,
      action: 'user.update',
      targetType: 'user',
      targetId: user.id,
      metadata: { fields: Object.keys(patch) },
    });
    return { user: toPublicUser(updated!) };
  });

  app.post<{ Params: { id: string } }>(
    '/admin/users/:id/reset-credentials',
    manageUsers,
    async (req) => {
      const user = await getUser(req.params.id);
      const temporaryPassword = generateCredential();
      await db
        .update(users)
        .set({
          passwordHash: await hashPassword(temporaryPassword),
          mustChangePassword: true,
          failedLogins: 0,
          lockedUntil: null,
        })
        .where(eq(users.id, user.id));
      await ctx.auth.revokeAllForUser(user.id, 'credentials_reset');
      await audit(db, {
        actorId: req.auth!.user.id,
        action: 'user.reset_credentials',
        targetType: 'user',
        targetId: user.id,
      });
      const body: IssuedCredential = { temporaryPassword };
      return body;
    },
  );

  app.post<{ Params: { id: string } }>(
    '/admin/users/:id/revoke-sessions',
    manageUsers,
    async (req, reply) => {
      const user = await getUser(req.params.id);
      await ctx.auth.revokeAllForUser(user.id, 'admin_revoked');
      await audit(db, {
        actorId: req.auth!.user.id,
        action: 'user.revoke_sessions',
        targetType: 'user',
        targetId: user.id,
      });
      return reply.status(204).send();
    },
  );

  app.get<{ Params: { id: string } }>('/admin/users/:id/sessions', manageUsers, async (req) => {
    const user = await getUser(req.params.id);
    const rows = await db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, user.id))
      .orderBy(desc(sessions.createdAt))
      .limit(50);
    return {
      sessions: rows.map((s) => ({
        id: s.id,
        deviceId: s.deviceId,
        deviceName: s.deviceName,
        createdAt: s.createdAt.toISOString(),
        lastUsedAt: s.lastUsedAt.toISOString(),
        revokedAt: s.revokedAt?.toISOString() ?? null,
        revokedReason: s.revokedReason,
      })),
    };
  });

  app.get('/admin/orgs', manageOrgs, async () => ({
    orgs: (await db.select().from(organizations).orderBy(organizations.name)).map(toOrgDto),
  }));

  app.post('/admin/orgs', manageOrgs, async (req, reply) => {
    const input = ctx.parse(createOrgSchema, req.body);
    const [org] = await db.insert(organizations).values(input).returning();
    await audit(db, {
      actorId: req.auth!.user.id,
      action: 'org.create',
      targetType: 'org',
      targetId: org!.id,
    });
    return reply.status(201).send({ org: toOrgDto(org!) });
  });

  app.post(
    '/admin/projects',
    { preHandler: ctx.requirePermission('projects:create') },
    async (req, reply) => {
      const input = ctx.parse(createProjectSchema, req.body);
      const [org] = await db.select().from(organizations).where(eq(organizations.id, input.orgId));
      if (!org) throw notFound('Organization not found');
      const [project] = await db.insert(projects).values(input).returning();
      await audit(db, {
        actorId: req.auth!.user.id,
        action: 'project.create',
        targetType: 'project',
        targetId: project!.id,
      });
      return reply.status(201).send({ project: toProjectDto(project!) });
    },
  );

  app.get<{ Params: { id: string } }>('/admin/projects/:id/members', manageUsers, async (req) => {
    const rows = await db
      .select({ user: users })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(eq(projectMembers.projectId, req.params.id));
    return { members: rows.map((r) => toPublicUser(r.user)) };
  });

  app.put<{ Params: { id: string; userId: string } }>(
    '/admin/projects/:id/members/:userId',
    manageUsers,
    async (req, reply) => {
      const user = await getUser(req.params.userId);
      await assignMembers([req.params.id], user);
      await audit(db, {
        actorId: req.auth!.user.id,
        action: 'project.member_add',
        targetType: 'project',
        targetId: req.params.id,
        metadata: { userId: user.id },
      });
      return reply.status(204).send();
    },
  );

  app.delete<{ Params: { id: string; userId: string } }>(
    '/admin/projects/:id/members/:userId',
    manageUsers,
    async (req, reply) => {
      await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, req.params.id),
            eq(projectMembers.userId, req.params.userId),
          ),
        );
      await audit(db, {
        actorId: req.auth!.user.id,
        action: 'project.member_remove',
        targetType: 'project',
        targetId: req.params.id,
        metadata: { userId: req.params.userId },
      });
      return reply.status(204).send();
    },
  );

  app.get('/admin/audit', { preHandler: ctx.requirePermission('audit:read') }, async () => ({
    entries: (await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(200)).map(
      (e) => ({
        ...e,
        createdAt: e.createdAt.toISOString(),
      }),
    ),
  }));
}
