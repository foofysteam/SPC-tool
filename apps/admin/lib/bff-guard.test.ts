import { describe, expect, it } from 'vitest';
import { isAllowedPath, isSameOrigin } from './bff-guard';

const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });

describe('bff guard', () => {
  it('allows only admin/project/me paths', () => {
    expect(isAllowedPath('v1/admin/users')).toBe(true);
    expect(isAllowedPath('v1/kb')).toBe(true);
    expect(isAllowedPath('v1/kb/history')).toBe(true);
    expect(isAllowedPath('v1/me')).toBe(true);
    expect(isAllowedPath('v1/auth/login')).toBe(false);
    expect(isAllowedPath('v1/auth/change-password')).toBe(true);
    expect(isAllowedPath('v1/admin/../auth/login')).toBe(false);
    expect(isAllowedPath('health')).toBe(false);
  });

  it('rejects cross-origin requests', () => {
    expect(isSameOrigin(h({ origin: 'http://localhost:3100', host: 'localhost:3100' }))).toBe(true);
    expect(isSameOrigin(h({ origin: 'https://evil.test', host: 'localhost:3100' }))).toBe(false);
    expect(isSameOrigin(h({ host: 'localhost:3100' }))).toBe(true);
  });
});
