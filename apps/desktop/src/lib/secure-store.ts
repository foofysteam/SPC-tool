/**
 * Refresh-token storage. Inside the Tauri shell this is the OS keychain (macOS Keychain /
 * Windows Credential Manager) via the Rust `keychain_*` commands. In a plain browser (dev
 * only) it falls back to localStorage, which is NOT secure and must never ship.
 */
export interface SecureStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

const isTauri = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in (window as unknown as object);

export const supportsStudioSignIn = () => isTauri() || import.meta.env.DEV;

const tauriStore: SecureStore = {
  async get(key) {
    const { invoke } = await import('@tauri-apps/api/core');
    return (await invoke<string | null>('keychain_get', { key })) ?? null;
  },
  async set(key, value) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('keychain_set', { key, value });
  },
  async remove(key) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('keychain_delete', { key });
  },
};

const PREFIX = 'spc.dev-insecure.';
const browserStore: SecureStore = {
  async get(key) {
    return localStorage.getItem(PREFIX + key);
  },
  async set(key, value) {
    localStorage.setItem(PREFIX + key, value);
  },
  async remove(key) {
    localStorage.removeItem(PREFIX + key);
  },
};

export const secureStore: SecureStore = {
  async get(key) {
    if (isTauri()) return tauriStore.get(key);
    return import.meta.env.DEV ? browserStore.get(key) : null;
  },
  async set(key, value) {
    if (isTauri()) return tauriStore.set(key, value);
    if (import.meta.env.DEV) return browserStore.set(key, value);
    throw new Error('Open the installed SpaceCrafter desktop app to sign in.');
  },
  async remove(key) {
    if (isTauri()) return tauriStore.remove(key);
    if (import.meta.env.DEV) return browserStore.remove(key);
  },
};

export const REFRESH_TOKEN_KEY = 'refresh-token';
