import { invoke, isTauri } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getStudioPreferences, setStudioPreference } from './studio-preferences';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const ipc = vi.mocked(invoke);
const native = vi.mocked(isTauri);
const defaults = { cameraPreset: 'three_quarter', paperSize: 'A3', panelLayout: 'drawings' };

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

describe('Studio preferences', () => {
  it('uses the typed native preferences commands without writing browser storage', async () => {
    native.mockReturnValue(true);
    ipc.mockResolvedValueOnce({ ...defaults, paperSize: 'ANSI_D' });
    await expect(getStudioPreferences()).resolves.toEqual({ ...defaults, paperSize: 'ANSI_D' });
    await setStudioPreference('cameraPreset', 'side');
    expect(ipc).toHaveBeenNthCalledWith(1, 'studio_get_preferences');
    expect(ipc).toHaveBeenNthCalledWith(2, 'studio_set_preference', {
      preference: { key: 'cameraPreset', value: 'side' },
    });
    expect(localStorage.length).toBe(0);
  });

  it('uses defaults for absent or invalid browser preferences and changes only the named field', async () => {
    await expect(getStudioPreferences()).resolves.toEqual(defaults);
    localStorage.setItem('spc.studio-preferences.paperSize', 'invalid');
    await setStudioPreference('panelLayout', 'renders');
    await expect(getStudioPreferences()).resolves.toEqual({ ...defaults, panelLayout: 'renders' });
    await setStudioPreference('paperSize', 'A1');
    await expect(getStudioPreferences()).resolves.toEqual({
      ...defaults,
      panelLayout: 'renders',
      paperSize: 'A1',
    });
    expect(ipc).not.toHaveBeenCalled();
  });

  it('rejects unknown preference keys and arbitrary values before invoking or persisting', async () => {
    native.mockReturnValue(true);
    // @ts-expect-error Not a UI preference.
    await expect(setStudioPreference('refresh-token', 'secret')).rejects.toThrow();
    // @ts-expect-error Not a recognized paper size.
    await expect(setStudioPreference('paperSize', 'secret')).rejects.toThrow();
    expect(ipc).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });
});
