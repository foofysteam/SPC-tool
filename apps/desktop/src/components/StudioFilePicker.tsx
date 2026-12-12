import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { isNativeDesktop, pickImportFile, type StudioImportKind } from '../lib/desktop-files';

type Props = {
  label: string;
  hint?: string;
  kind: StudioImportKind;
  accept: string;
  disabled?: boolean;
  onFile: (file: File) => void | Promise<void>;
  ref?: Ref<{ focus: () => void }>;
};

/** Use the native dialog in Tauri and keep an ordinary accessible browser input. */
export function StudioFilePicker({ label, hint, kind, accept, disabled, onFile, ref }: Props) {
  const control = useRef<HTMLInputElement | HTMLButtonElement | null>(null);
  const mounted = useRef(false);
  const busy = useRef(false);
  const [choosing, setChoosing] = useState(false);
  const [issue, setIssue] = useState('');
  const native = isNativeDesktop();
  useImperativeHandle(ref, () => ({ focus: () => control.current?.focus() }));
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function acceptFile(file: File) {
    if (busy.current || disabled) return;
    busy.current = true;
    setIssue('');
    try {
      await onFile(file);
    } catch {
      if (mounted.current) setIssue('Couldn’t import that file. Try again.');
    } finally {
      busy.current = false;
    }
  }

  return (
    <div
      className="sc-file-picker"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        if (disabled || busy.current) return;
        const [file] = e.dataTransfer.files;
        if (file && e.dataTransfer.files.length === 1) void acceptFile(file);
        else setIssue('Drop one file at a time.');
      }}
    >
      {native ? (
        <button
          ref={(el) => {
            control.current = el;
          }}
          type="button"
          className="btn ghost"
          disabled={disabled || choosing}
          onClick={async () => {
            if (busy.current) return;
            busy.current = true;
            setChoosing(true);
            setIssue('');
            let file: File | null = null;
            try {
              file = await pickImportFile(kind);
            } catch {
              if (mounted.current) setIssue('Couldn’t open that file. Try another local file.');
            } finally {
              busy.current = false;
              if (mounted.current) setChoosing(false);
            }
            if (file && mounted.current) await acceptFile(file);
          }}
        >
          {label}
        </button>
      ) : (
        <label className="sc-file-picker-input">
          {label}
          <input
            ref={(el) => {
              control.current = el;
            }}
            type="file"
            accept={accept}
            disabled={disabled}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void acceptFile(file);
            }}
          />
        </label>
      )}
      {hint && <p className="small muted">{hint}</p>}
      {native && <p className="small muted">Or drop a file here.</p>}
      {choosing && <p role="status">Waiting for file selection…</p>}
      {issue && (
        <p role="alert" className="error">
          {issue}
        </p>
      )}
    </div>
  );
}
