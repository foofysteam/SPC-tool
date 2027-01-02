import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { unauthorized } from '../errors';
import type { SignedTokenPayload, SignedUrlResult, StorageDriver, StoredObjectMeta } from './types';

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function safeResolveKey(rootDir: string, key: string): string {
  const clean = key.replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.includes('\0')) {
    throw new Error('Invalid storage key');
  }
  const target = path.resolve(rootDir, clean);
  const resolvedRoot = path.resolve(rootDir);
  if (!target.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error('Storage key escapes root directory');
  }
  return target;
}

export class LocalPrivateStorageDriver implements StorageDriver {
  readonly kind = 'local' as const;
  private readonly memoryStore = new Map<string, Buffer>();
  private readonly inMemory: boolean;

  constructor(
    private readonly rootDir: string,
    private readonly signingSecret: string,
    private readonly publicBaseUrl: string,
  ) {
    this.inMemory = rootDir === ':memory:';
  }

  async putObject(key: string, data: Buffer): Promise<StoredObjectMeta> {
    if (this.inMemory) {
      this.memoryStore.set(key, Buffer.from(data));
    } else {
      const target = safeResolveKey(this.rootDir, key);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, data);
    }
    return { sizeBytes: data.length, sha256: sha256Hex(data) };
  }

  async getObject(key: string): Promise<Buffer | null> {
    if (this.inMemory) {
      const buf = this.memoryStore.get(key);
      return buf ? Buffer.from(buf) : null;
    }
    const target = safeResolveKey(this.rootDir, key);
    try {
      return await readFile(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async headObject(key: string): Promise<StoredObjectMeta | null> {
    const buf = await this.getObject(key);
    if (!buf) return null;
    return { sizeBytes: buf.length, sha256: sha256Hex(buf) };
  }

  async deleteObject(key: string): Promise<void> {
    if (this.inMemory) {
      this.memoryStore.delete(key);
      return;
    }
    const target = safeResolveKey(this.rootDir, key);
    await rm(target, { force: true });
  }

  private signPayload(payload: SignedTokenPayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.signingSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifySignedToken(token: string, expectedAction: 'download' | 'upload'): SignedTokenPayload {
    const parts = token.split('.');
    if (parts.length !== 2) throw unauthorized('Malformed signed asset token');
    const [encoded, providedSig] = parts as [string, string];
    const expectedSig = createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');
    const a = Buffer.from(providedSig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw unauthorized('Invalid signed asset signature');
    }
    let payload: SignedTokenPayload;
    try {
      payload = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8'),
      ) as SignedTokenPayload;
    } catch {
      throw unauthorized('Invalid signed asset payload');
    }
    if (payload.action !== expectedAction) {
      throw unauthorized('Signed URL action mismatch');
    }
    if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(Date.now() / 1000)) {
      throw unauthorized('Signed asset URL has expired');
    }
    return payload;
  }

  async createSignedDownloadUrl(
    key: string,
    opts: { ttlSeconds?: number; filename?: string; contentType?: string } = {},
  ): Promise<SignedUrlResult> {
    const ttl = Math.max(10, Math.min(3600, opts.ttlSeconds ?? 300));
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const token = this.signPayload({
      action: 'download',
      key,
      filename: opts.filename,
      contentType: opts.contentType,
      exp,
    });
    return {
      url: `${this.publicBaseUrl}/v1/assets/signed/${token}`,
      expiresAt: new Date(exp * 1000).toISOString(),
      token,
    };
  }

  async createSignedUploadUrl(
    key: string,
    opts: { ttlSeconds?: number; contentType: string; maxBytes?: number },
  ): Promise<SignedUrlResult> {
    const ttl = Math.max(10, Math.min(3600, opts.ttlSeconds ?? 300));
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const token = this.signPayload({
      action: 'upload',
      key,
      contentType: opts.contentType,
      maxBytes: opts.maxBytes,
      exp,
    });
    return {
      url: `${this.publicBaseUrl}/v1/assets/signed-upload/${token}`,
      expiresAt: new Date(exp * 1000).toISOString(),
      token,
    };
  }
}
