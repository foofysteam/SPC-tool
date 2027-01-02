import { invoke, isTauri } from '@tauri-apps/api/core';

export type StudioImportKind = 'step' | 'pdf' | 'image' | 'svg';

const mimeTypes: Readonly<Record<string, string>> = {
  step: 'model/step',
  stp: 'model/step',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

export const isNativeDesktop = () => isTauri();

/** In the browser, keep the page's ordinary file input or drop target. */
export async function pickImportFile(kind: StudioImportKind): Promise<File | null> {
  if (!isNativeDesktop()) return null;
  const response = await invoke<ArrayBuffer | number[]>('studio_pick_import_file', { kind });
  // The Tauri postMessage fallback uses a JSON byte array instead of an ArrayBuffer.
  const result = Array.isArray(response) ? Uint8Array.from(response).buffer : response;
  if (result.byteLength === 0) return null;
  if (result.byteLength < 4) throw new Error('Invalid file picker response.');
  // Both IPC directions use a little-endian name length, UTF-8 name, and raw file bytes.
  const nameLength = new DataView(result).getUint32(0, true);
  const contentStart = 4 + nameLength;
  if (!nameLength || contentStart > result.byteLength) {
    throw new Error('Invalid file picker response.');
  }
  const name = new TextDecoder().decode(new Uint8Array(result, 4, nameLength));
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  return new File([new Uint8Array(result, contentStart)], name, {
    type: Object.hasOwn(mimeTypes, extension) ? mimeTypes[extension] : '',
  });
}

/** Saves through the native dialog or triggers a browser download; false means cancelled. */
export async function saveBytes(
  filename: string,
  bytes: ArrayBuffer | Uint8Array,
): Promise<boolean> {
  if (isNativeDesktop()) {
    const data = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
    const name = new TextEncoder().encode(filename);
    const payload = new Uint8Array(4 + name.byteLength + data.byteLength);
    new DataView(payload.buffer).setUint32(0, name.byteLength, true);
    payload.set(name, 4);
    payload.set(data, 4 + name.byteLength);
    return invoke<boolean>('studio_save_bytes', payload.buffer);
  }

  const blob = new Blob([bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes)]);
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return true;
}

/** Reveals the last successful native Save As destination; never accepts a path or URL. */
export async function revealLastSavedFile(): Promise<boolean> {
  return isNativeDesktop() ? invoke<boolean>('studio_reveal_last_saved_file') : false;
}
