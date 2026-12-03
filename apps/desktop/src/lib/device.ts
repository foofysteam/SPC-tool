const KEY = 'spc.device-id';

/** Stable per-install identifier; refresh tokens are bound to it server-side. */
export function getDeviceId(): string {
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(KEY, id);
  }
  return id;
}

export function getDeviceName(): string {
  return typeof navigator !== 'undefined' ? navigator.platform || 'Desktop' : 'Desktop';
}
