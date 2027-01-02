import { and, eq } from 'drizzle-orm';
import { hasPermission } from '@spc/shared';
import type { Db } from './db';
import { projectMembers, projects } from './db/schema';
import { notFound } from './errors';
import type { UserRow } from './users';

export type ProjectRow = typeof projects.$inferSelect;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Internal roles with `projects:read-all` see every project. Clients need an explicit
 * membership AND the project must belong to their own organization (defense in depth).
 */
export async function canAccessProject(
  db: Db,
  user: UserRow,
  project: ProjectRow,
): Promise<boolean> {
  if (hasPermission(user.role, 'projects:read-all')) return true;
  if (!hasPermission(user.role, 'projects:read-assigned')) return false;
  if (!user.orgId || user.orgId !== project.orgId) return false;
  const [member] = await db
    .select()
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, user.id)))
    .limit(1);
  return !!member;
}

export async function requireProjectAccess(
  db: Db,
  user: UserRow,
  projectId: string,
): Promise<ProjectRow> {
  if (!UUID.test(projectId)) throw notFound('Project not found');
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project || !(await canAccessProject(db, user, project))) {
    throw notFound('Project not found');
  }
  return project;
}

export async function listAccessibleProjects(db: Db, user: UserRow): Promise<ProjectRow[]> {
  if (hasPermission(user.role, 'projects:read-all')) return db.select().from(projects);
  if (!hasPermission(user.role, 'projects:read-assigned') || !user.orgId) return [];
  const rows = await db
    .select({ project: projects })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(and(eq(projectMembers.userId, user.id), eq(projects.orgId, user.orgId)));
  return rows.map((r) => r.project);
}
