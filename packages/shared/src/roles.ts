export const ROLES = ['admin', 'designer', 'client'] as const;
export type Role = (typeof ROLES)[number];

export const INTERNAL_ROLES: readonly Role[] = ['admin', 'designer'];

export function isInternalRole(role: Role): boolean {
  return INTERNAL_ROLES.includes(role);
}

export type Permission =
  | 'users:manage'
  | 'orgs:manage'
  | 'projects:create'
  | 'projects:read-all'
  | 'projects:read-assigned'
  | 'cad:read'
  | 'cad:write'
  | 'models:status'
  | 'audit:read';

const PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: [
    'users:manage',
    'orgs:manage',
    'projects:create',
    'projects:read-all',
    'projects:read-assigned',
    'cad:read',
    'cad:write',
    'models:status',
    'audit:read',
  ],
  designer: [
    'projects:read-all',
    'projects:read-assigned',
    'cad:read',
    'cad:write',
    'models:status',
  ],
  client: ['projects:read-assigned', 'cad:read'],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return PERMISSIONS[role].includes(permission);
}
