import { describe, expect, it } from 'vitest';
import { hasPermission, isInternalRole } from './roles';

describe('roles', () => {
  it('treats admin and designer as internal, client as external', () => {
    expect(isInternalRole('admin')).toBe(true);
    expect(isInternalRole('designer')).toBe(true);
    expect(isInternalRole('client')).toBe(false);
  });

  it('only admins can manage users', () => {
    expect(hasPermission('admin', 'users:manage')).toBe(true);
    expect(hasPermission('designer', 'users:manage')).toBe(false);
    expect(hasPermission('client', 'users:manage')).toBe(false);
  });

  it('clients can only read assigned projects and cannot mutate CAD', () => {
    expect(hasPermission('client', 'projects:read-assigned')).toBe(true);
    expect(hasPermission('client', 'projects:read-all')).toBe(false);
    expect(hasPermission('client', 'cad:read')).toBe(true);
    expect(hasPermission('client', 'cad:write')).toBe(false);
    expect(hasPermission('designer', 'cad:write')).toBe(true);
  });
});
