import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface ArtifactStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
}

export class LocalArtifactStorage implements ArtifactStorage {
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
    mkdirSync(this.root, { recursive: true });
  }

  private resolveKey(key: string): string {
    const normalized = key.replace(/^\/+/, '');
    const target = path.resolve(this.root, normalized);
    if (!target.startsWith(this.root + path.sep) && target !== this.root) {
      throw new Error(`Invalid storage key: ${key}`);
    }
    return target;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const target = this.resolveKey(key);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, data);
  }

  async get(key: string): Promise<Buffer> {
    const target = this.resolveKey(key);
    return readFileSync(target);
  }

  async exists(key: string): Promise<boolean> {
    return existsSync(this.resolveKey(key));
  }

  async delete(key: string): Promise<void> {
    const target = this.resolveKey(key);
    if (existsSync(target)) {
      rmSync(target, { force: true });
    }
  }
}

export class MemoryArtifactStorage implements ArtifactStorage {
  private readonly store = new Map<string, Buffer>();

  async put(key: string, data: Buffer): Promise<void> {
    this.store.set(key, Buffer.from(data));
  }

  async get(key: string): Promise<Buffer> {
    const buf = this.store.get(key);
    if (!buf) throw new Error(`Artifact not found: ${key}`);
    return buf;
  }

  async exists(key: string): Promise<boolean> {
    return this.store.has(key);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}
