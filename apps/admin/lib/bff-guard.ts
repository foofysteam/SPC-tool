/** Only these API paths are reachable through the browser-facing proxy. */
const ALLOWED = [
  /^v1\/admin\//,
  /^v1\/me$/,
  /^v1\/auth\/change-password$/,
  /^v1\/projects(\/|$)/,
  /^v1\/models\/status$/,
  /^v1\/kb(\/|$)/,
];

export function isAllowedPath(path: string): boolean {
  if (path.includes('..') || path.includes('//')) return false;
  return ALLOWED.some((re) => re.test(path));
}

/** CSRF defense in depth on top of SameSite=Strict cookies. */
export function isSameOrigin(headers: { get(name: string): string | null }): boolean {
  const origin = headers.get('origin');
  if (!origin) return true; // same-origin GETs and non-browser clients omit it
  const host = headers.get('x-forwarded-host') ?? headers.get('host');
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
