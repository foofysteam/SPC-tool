import { useEffect, useRef, useState } from 'react';
import {
  getStudioPreferences,
  setStudioPreference,
  type StudioPreferences,
} from './studio-preferences';

export function useStudioPreference<K extends keyof StudioPreferences>(
  key: K,
  fallback: StudioPreferences[K],
) {
  const [value, setValue] = useState(fallback);
  const touched = useRef(false);
  useEffect(() => {
    let active = true;
    void getStudioPreferences()
      .then((preferences) => {
        if (active && !touched.current) setValue(preferences[key]);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [key]);

  function update(next: StudioPreferences[K]) {
    touched.current = true;
    setValue(next);
    void setStudioPreference(key, next).catch(() => undefined);
  }
  return [value, update] as const;
}
