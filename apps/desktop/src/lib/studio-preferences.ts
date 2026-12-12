import { invoke, isTauri } from '@tauri-apps/api/core';
import { sheetSizeSchema } from '@spc/shared';

const choices = {
  cameraPreset: ['three_quarter', 'front', 'top', 'side', 'fit'],
  paperSize: sheetSizeSchema.options,
  panelLayout: ['drawings', 'renders'],
} as const;

export type StudioPreferences = {
  -readonly [K in keyof typeof choices]: (typeof choices)[K][number];
};
type PreferenceKey = keyof StudioPreferences;

const defaults: StudioPreferences = {
  cameraPreset: 'three_quarter',
  paperSize: 'A3',
  panelLayout: 'drawings',
};
const browserPrefix = 'spc.studio-preferences.';

function isPreference<K extends PreferenceKey>(
  key: K,
  value: unknown,
): value is StudioPreferences[K] {
  return (
    Object.hasOwn(choices, key) &&
    typeof value === 'string' &&
    (choices[key] as readonly string[]).includes(value)
  );
}

function browserPreference<K extends PreferenceKey>(key: K): StudioPreferences[K] {
  const value = window.localStorage.getItem(browserPrefix + key);
  return isPreference(key, value) ? value : defaults[key];
}

export async function getStudioPreferences(): Promise<StudioPreferences> {
  if (isTauri()) return invoke<StudioPreferences>('studio_get_preferences');
  return {
    cameraPreset: browserPreference('cameraPreset'),
    paperSize: browserPreference('paperSize'),
    panelLayout: browserPreference('panelLayout'),
  };
}

/** Update one allowlisted preference without replacing concurrently changed fields. */
export async function setStudioPreference<K extends PreferenceKey>(
  key: K,
  value: StudioPreferences[K],
): Promise<void> {
  if (!isPreference(key, value)) throw new Error('Invalid Studio preference.');
  if (isTauri()) {
    await invoke('studio_set_preference', { preference: { key, value } });
  } else {
    window.localStorage.setItem(browserPrefix + key, value);
  }
}
