import { createHash, createHmac } from 'node:crypto';
import type { S3StorageConfig } from '../config';
import { AppError } from '../errors';
import { readResponseBytes } from '../response-bytes';
import type { SignedUrlResult, StorageDriver, StoredObjectMeta } from './types';

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Path(key: string): string {
  return key
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

/**
 * AWS SigV4 S3 / Cloudflare R2 private bucket storage driver using native Node crypto + fetch.
 */
export class S3StorageDriver implements StorageDriver {
  readonly kind = 's3' as const;

  constructor(
    private readonly cfg: S3StorageConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private signingKey(dateStamp: string): Buffer {
    const kDate = hmacSha256(`AWS4${this.cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.cfg.region);
    const kService = hmacSha256(kRegion, 's3');
    return hmacSha256(kService, 'aws4_request');
  }

  private buildPresignedUrl(
    method: 'GET' | 'PUT',
    key: string,
    ttlSeconds: number,
    extraQuery: Record<string, string> = {},
  ): { url: string; expiresAt: string } {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const endpointUrl = new URL(this.cfg.endpoint);
    const basePath = endpointUrl.pathname.replace(/\/+$/, '');
    const canonicalUri = `${basePath}/${encodeRfc3986(this.cfg.bucket)}/${encodeS3Path(key)}`;
    const credentialScope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;

    const queryParams: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.cfg.accessKeyId}/${credentialScope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(ttlSeconds),
      'X-Amz-SignedHeaders': 'host',
      ...extraQuery,
    };

    const canonicalQuery = Object.keys(queryParams)
      .sort()
      .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(queryParams[k]!)}`)
      .join('&');

    const canonicalHeaders = `host:${endpointUrl.host}\n`;
    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const signature = hmacSha256(this.signingKey(dateStamp), stringToSign).toString('hex');
    const url = `${endpointUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
    return { url, expiresAt };
  }

  private signedHeadersRequest(
    method: 'GET' | 'PUT' | 'HEAD' | 'DELETE',
    key: string,
    payload: Buffer | null,
    contentType?: string,
  ): { url: string; headers: Record<string, string> } {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const endpointUrl = new URL(this.cfg.endpoint);
    const basePath = endpointUrl.pathname.replace(/\/+$/, '');
    const canonicalUri = `${basePath}/${encodeRfc3986(this.cfg.bucket)}/${encodeS3Path(key)}`;
    const payloadHash = sha256Hex(payload ?? Buffer.alloc(0));

    const headerMap: Record<string, string> = {
      host: endpointUrl.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) headerMap['content-type'] = contentType;

    const sortedKeys = Object.keys(headerMap).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [
      method,
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const signature = hmacSha256(this.signingKey(dateStamp), stringToSign).toString('hex');
    return {
      url: `${endpointUrl.origin}${canonicalUri}`,
      headers: {
        ...headerMap,
        Authorization: `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
    };
  }

  async putObject(key: string, data: Buffer, contentType: string): Promise<StoredObjectMeta> {
    const req = this.signedHeadersRequest('PUT', key, data, contentType);
    const res = await this.fetchFn(req.url, {
      method: 'PUT',
      headers: req.headers,
      body: new Uint8Array(data),
    });
    if (!res.ok) {
      throw new Error(`S3 putObject failed (${res.status}): ${await res.text().catch(() => '')}`);
    }
    return { sizeBytes: data.length, sha256: sha256Hex(data) };
  }

  async getObject(key: string, opts?: { maxBytes?: number }): Promise<Buffer | null> {
    const req = this.signedHeadersRequest('GET', key, null);
    const res = await this.fetchFn(req.url, { method: 'GET', headers: req.headers });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 getObject failed (${res.status})`);
    }
    if (opts?.maxBytes === undefined) return Buffer.from(await res.arrayBuffer());
    return readResponseBytes(
      res,
      opts.maxBytes,
      () =>
        new AppError(
          413,
          'payload_too_large',
          `The file exceeds the ${opts.maxBytes}-byte upload limit.`,
        ),
    );
  }

  async headObject(key: string): Promise<StoredObjectMeta | null> {
    const buf = await this.getObject(key);
    if (!buf) return null;
    return { sizeBytes: buf.length, sha256: sha256Hex(buf) };
  }

  async deleteObject(key: string): Promise<void> {
    const req = this.signedHeadersRequest('DELETE', key, null);
    const res = await this.fetchFn(req.url, { method: 'DELETE', headers: req.headers });
    if (!res.ok && res.status !== 404) {
      throw new Error(`S3 deleteObject failed (${res.status})`);
    }
  }

  async createSignedDownloadUrl(
    key: string,
    opts: { ttlSeconds?: number; filename?: string; contentType?: string } = {},
  ): Promise<SignedUrlResult> {
    const ttl = Math.max(10, Math.min(3600, opts.ttlSeconds ?? 300));
    const extra: Record<string, string> = {};
    if (opts.filename) {
      const disposition = opts.contentType === 'application/pdf' ? 'attachment' : 'inline';
      extra['response-content-disposition'] =
        `${disposition}; filename="${opts.filename.replaceAll('"', '')}"`;
    }
    if (opts.contentType) {
      extra['response-content-type'] = opts.contentType;
    }
    return this.buildPresignedUrl('GET', key, ttl, extra);
  }

  async createSignedUploadUrl(
    key: string,
    opts: { ttlSeconds?: number; contentType: string },
  ): Promise<SignedUrlResult> {
    const ttl = Math.max(10, Math.min(3600, opts.ttlSeconds ?? 300));
    return this.buildPresignedUrl('PUT', key, ttl);
  }
}
