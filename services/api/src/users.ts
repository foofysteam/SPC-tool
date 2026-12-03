import type { PublicUser } from '@spc/shared';
import type { users } from './db/schema';

export type UserRow = typeof users.$inferSelect;

export function toPublicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    orgId: u.orgId,
    disabled: u.disabled,
    mustChangePassword: u.mustChangePassword,
    expiresAt: u.expiresAt?.toISOString() ?? null,
    maxDevices: u.maxDevices,
    createdAt: u.createdAt.toISOString(),
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
  };
}

export function isSeatActive(u: Pick<UserRow, 'disabled' | 'expiresAt'>, now = new Date()) {
  return !u.disabled && (!u.expiresAt || u.expiresAt > now);
}
