import { useCallback, useEffect, useState } from 'react';
import type { AssetDto } from '@spc/shared';

const limits = { style_ref: 4, brand_logo: 4, site_photo: 1, brand_pdf: 1 };
type Choice = { kind: keyof typeof limits; id: string };
type Draft = { choices: Choice[]; warning?: string };

function readDraft(key: string): Draft {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(saved)) throw new Error();
    const choices: Choice[] = [];
    for (const entry of saved) {
      if (
        !entry ||
        typeof entry.id !== 'string' ||
        typeof entry.kind !== 'string' ||
        !Object.hasOwn(limits, entry.kind) ||
        choices.some(({ id }) => id === entry.id)
      ) {
        throw new Error();
      }
      const { id, kind } = entry as Choice;
      if (choices.filter((c) => c.kind === kind).length >= limits[kind]) throw new Error();
      choices.push({ id, kind });
    }
    return { choices };
  } catch {
    return { choices: [], warning: 'Could not restore references. Review your Include choices.' };
  }
}

// The owner remounts on a scope change. Never infer selections from upload order or old concepts.
export function useIncludedReferences(key: string, eligible: AssetDto[] | null) {
  const [draft, setDraft] = useState(() => readDraft(key));
  const included = draft.choices.filter(({ id, kind }) =>
    eligible?.some((a) => a.id === id && a.kind === kind),
  );

  const save = useCallback(
    (choices: Choice[], warning?: string) => {
      try {
        // Write on the event, before the user can close the project or the app.
        localStorage.setItem(key, JSON.stringify(choices));
      } catch {
        try {
          localStorage.removeItem(key); // Avoid restoring an older choice after an exclusion.
        } catch {
          // The webview may have disabled storage entirely.
        }
        warning = 'Could not save references on this device. Recheck Include when reopening.';
      }
      setDraft({ choices, warning });
    },
    [key],
  );

  useEffect(() => {
    // A failed or pending list request is not evidence that any file was deleted.
    if (eligible && included.length !== draft.choices.length) {
      save(
        included,
        'Some included references are no longer available. Review the remaining selection.',
      );
    }
  }, [draft, eligible, included, save]);

  function ids(kind: Choice['kind']) {
    return included.filter((c) => c.kind === kind).map((c) => c.id);
  }

  function control(id: string, kind: Choice['kind']) {
    const group = ids(kind);
    const checked = group.includes(id);
    const limit = limits[kind];
    const full = !checked && limit > 1 && group.length >= limit;
    return {
      checked,
      full,
      setChecked(value: boolean) {
        if (value === checked || full) return;
        const next = included.filter((c) => c.id !== id && (limit !== 1 || c.kind !== kind));
        if (value) next.push({ id, kind });
        save(next);
      },
    };
  }

  return { ids, control, warning: draft.warning };
}
