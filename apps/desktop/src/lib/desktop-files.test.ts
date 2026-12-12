import { invoke, isTauri } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pickImportFile, revealLastSavedFile, saveBytes } from './desktop-files';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const ipc = vi.mocked(invoke);
const native = vi.mocked(isTauri);

function frame(name: string, bytes: number[]) {
  const nameBytes = new TextEncoder().encode(name);
  const payload = new Uint8Array(4 + nameBytes.length + bytes.length);
  new DataView(payload.buffer).setUint32(0, nameBytes.length, true);
  payload.set(nameBytes, 4);
  payload.set(bytes, 4 + nameBytes.length);
  return payload;
}

beforeEach(() => {
  vi.resetAllMocks();
  native.mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('desktop files', () => {
  it('creates a File with the original name, bytes, and reference MIME type', async () => {
    ipc.mockResolvedValueOnce(frame('référence.JPEG', [0, 127, 255]).buffer);
    const file = await pickImportFile('image');
    expect(ipc).toHaveBeenCalledWith('studio_pick_import_file', { kind: 'image' });
    expect(file).toMatchObject({ name: 'référence.JPEG', type: 'image/jpeg', size: 3 });
    const reader = new FileReader();
    const read = new Promise((resolve) => {
      reader.onload = () => resolve(reader.result);
    });
    reader.readAsArrayBuffer(file!);
    expect(new Uint8Array((await read) as ArrayBuffer)).toEqual(Uint8Array.of(0, 127, 255));
  });

  it('distinguishes cancel and browser picking from an invalid native response', async () => {
    ipc.mockResolvedValueOnce(new ArrayBuffer(0)).mockResolvedValueOnce(new ArrayBuffer(3));
    await expect(pickImportFile('step')).resolves.toBeNull();
    await expect(pickImportFile('step')).rejects.toThrow('Invalid file picker response');
    native.mockReturnValue(false);
    await expect(pickImportFile('step')).resolves.toBeNull();
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it('accepts the byte-array response used by Tauri fallback IPC', async () => {
    ipc.mockResolvedValueOnce([...frame('shop.pdf', [42])]);
    await expect(pickImportFile('pdf')).resolves.toMatchObject({
      name: 'shop.pdf',
      type: 'application/pdf',
      size: 1,
    });
  });

  it('passes only a suggested filename and the selected byte view to native Save As', async () => {
    ipc.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const bytes = Uint8Array.of(1, 2, 3, 4).subarray(1, 3);
    await expect(saveBytes('enseigne-α.dxf', bytes)).resolves.toBe(false);
    expect(ipc).toHaveBeenCalledWith('studio_save_bytes', frame('enseigne-α.dxf', [2, 3]).buffer);
    await expect(saveBytes('workshop.svg', bytes.buffer)).resolves.toBe(true);
  });

  it('downloads in a browser and revokes the temporary object URL', async () => {
    native.mockReturnValue(false);
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => 'blob:studio');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      expect(this.href).toBe('blob:studio');
      expect(this.download).toBe('shop.pdf');
    });
    await expect(saveBytes('shop.pdf', Uint8Array.of(42))).resolves.toBe(true);
    expect(click).toHaveBeenCalledOnce();
    expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ size: 1 }));
    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:studio');
    expect(ipc).not.toHaveBeenCalled();
  });

  it('reveals only the native export destination, without accepting a path', async () => {
    ipc.mockResolvedValueOnce(true);
    await expect(revealLastSavedFile()).resolves.toBe(true);
    expect(ipc).toHaveBeenCalledWith('studio_reveal_last_saved_file');
    native.mockReturnValue(false);
    await expect(revealLastSavedFile()).resolves.toBe(false);
    expect(ipc).toHaveBeenCalledOnce();
  });
});
