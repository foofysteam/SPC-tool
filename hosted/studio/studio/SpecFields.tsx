import { useId } from 'react';
import { screwSpecSchema, stockThicknessSchema, type ScrewSpec } from './fabrication';
import './specs.css';

export type ScrewDraft = {
  mode: ScrewSpec['mode'];
  size: string;
  count: string;
  lengthMm: string;
};

export function draftScrews(saved?: ScrewSpec): ScrewDraft {
  return saved?.mode === 'specified'
    ? { ...saved, count: String(saved.count), lengthMm: String(saved.lengthMm) }
    : { mode: saved?.mode ?? 'unspecified', size: '', count: '', lengthMm: '' };
}

export function readScrews(draft: ScrewDraft) {
  return screwSpecSchema.safeParse(
    draft.mode === 'specified'
      ? { ...draft, count: Number(draft.count), lengthMm: Number(draft.lengthMm) }
      : { mode: draft.mode },
  );
}

export function GaugeField({
  gauges,
  value,
  onChange,
}: {
  gauges: number[];
  value: string;
  onChange: (next: string) => void;
}) {
  const id = useId();
  const valid = stockThicknessSchema.safeParse(Number(value)).success;
  return (
    <div className="spec-gauge">
      <label htmlFor={id}>Stock thickness (mm)</label>
      <div className="spec-gauge-row">
        <input
          id={id}
          type="number"
          min="0"
          max="1000"
          step="any"
          required
          value={value}
          placeholder="Enter mm"
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!valid}
          aria-describedby={!valid ? `${id}-error` : undefined}
        />
        {gauges.length > 0 && (
          <div className="spec-presets" role="group" aria-label="Thickness presets in mm">
            {gauges.map((t) => (
              <button
                type="button"
                key={t}
                aria-pressed={Number(value) === t}
                onClick={() => onChange(String(t))}
              >
                {t}
              </button>
            ))}
          </div>
        )}
      </div>
      {!valid && (
        <span id={`${id}-error`} className="spec-invalid">
          Enter a thickness above 0 and up to 1,000 mm.
        </span>
      )}
    </div>
  );
}

const sizes = ['M3', 'M4', 'M5', 'M6', 'M8', 'M10'];
const modes = [
  ['unspecified', 'Not specified'],
  ['none', 'No screws'],
  ['specified', 'Specify'],
] as const;

export function ScrewFields({
  draft,
  onChange,
}: {
  draft: ScrewDraft;
  onChange: (next: ScrewDraft) => void;
}) {
  const id = useId();
  const result = readScrews(draft);
  const invalid = (key: keyof ScrewDraft) =>
    !result.success && result.error.issues.some((issue) => issue.path[0] === key);
  return (
    <fieldset className="spec-screws">
      <legend>Screws</legend>
      <div className="spec-modes">
        {modes.map(([mode, label]) => (
          <label key={mode}>
            <input
              type="radio"
              name={id}
              checked={draft.mode === mode}
              onChange={() => onChange({ ...draft, mode })}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
      {draft.mode === 'specified' && (
        <>
          <div className="spec-dimensions">
            <label>
              Size / type
              <input
                list={`${id}-sizes`}
                type="text"
                maxLength={24}
                required
                value={draft.size}
                placeholder="M4 or custom"
                aria-invalid={invalid('size')}
                aria-describedby={`${id}-help`}
                onChange={(e) => onChange({ ...draft, size: e.target.value })}
              />
              <datalist id={`${id}-sizes`}>
                {sizes.map((size) => (
                  <option key={size} value={size} />
                ))}
              </datalist>
            </label>
            <label>
              Length (mm)
              <input
                type="number"
                min="0"
                max="1000"
                step="any"
                required
                value={draft.lengthMm}
                placeholder="e.g. 16"
                aria-invalid={invalid('lengthMm')}
                aria-describedby={`${id}-help`}
                onChange={(e) => onChange({ ...draft, lengthMm: e.target.value })}
              />
            </label>
            <label>
              Count
              <input
                type="number"
                min="1"
                max="9999"
                step="1"
                required
                value={draft.count}
                placeholder="Qty"
                aria-invalid={invalid('count')}
                aria-describedby={`${id}-help`}
                onChange={(e) => onChange({ ...draft, count: e.target.value })}
              />
            </label>
          </div>
          <span id={`${id}-help`} className={result.success ? 'small muted' : 'spec-invalid'}>
            {invalid('size')
              ? 'Enter a size or description starting with a letter or number (e.g. M4 pan head).'
              : invalid('lengthMm')
                ? 'Enter a length above 0 and up to 1,000 mm.'
                : invalid('count')
                  ? 'Enter a whole count from 1 to 9,999.'
                  : 'Confirm thread, grade and engagement with the shop.'}
          </span>
        </>
      )}
    </fieldset>
  );
}
