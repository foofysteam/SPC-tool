export interface StoredObjectMeta {
  sizeBytes: number;
  sha256: string;
}

export interface SignedUrlResult {
  url: string;
  expiresAt: string;
  token?: string;
}

export interface SignedTokenPayload {
  action: 'download' | 'upload';
  key: string;
  contentType?: string;
  filename?: string;
  maxBytes?: number;
  exp: number;
}

export interface StorageDriver {
  readonly kind: 'local' | 's3';
  putObject(key: string, data: Buffer, contentType: string): Promise<StoredObjectMeta>;
  getObject(key: string, opts?: { maxBytes?: number }): Promise<Buffer | null>;
  headObject(key: string): Promise<StoredObjectMeta | null>;
  deleteObject(key: string): Promise<void>;
  createSignedDownloadUrl(
    key: string,
    opts?: { ttlSeconds?: number; filename?: string; contentType?: string },
  ): Promise<SignedUrlResult>;
  createSignedUploadUrl(
    key: string,
    opts: { ttlSeconds?: number; contentType: string; maxBytes?: number },
  ): Promise<SignedUrlResult>;
  verifySignedToken?(token: string, expectedAction: 'download' | 'upload'): SignedTokenPayload;
}
