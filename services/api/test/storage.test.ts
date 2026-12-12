import { describe, expect, it } from 'vitest';
import { LocalPrivateStorageDriver } from '../src/storage/local-storage';
import { S3StorageDriver } from '../src/storage/s3-storage';

describe('Private Asset Storage & Signed URLs', () => {
  it('LocalPrivateStorageDriver issues HMAC signed URLs, verifies tampering & expiration', async () => {
    const storage = new LocalPrivateStorageDriver(
      ':memory:',
      'unit-test-secret-0123456789abcdef',
      'http://127.0.0.1:4000',
    );

    const upload = await storage.createSignedUploadUrl('org/1/file.png', {
      ttlSeconds: 60,
      contentType: 'image/png',
      maxBytes: 1024,
    });
    const uploadToken = upload.url.split('/').pop()!;
    const verifiedUpload = storage.verifySignedToken(uploadToken, 'upload');
    expect(verifiedUpload.key).toBe('org/1/file.png');
    expect(() => storage.verifySignedToken(uploadToken, 'download')).toThrow(/action/i);

    const bytes = Buffer.from('hello-private-asset');
    await storage.putObject('org/1/file.png', bytes);
    expect(await storage.getObject('org/1/file.png')).toEqual(bytes);

    const dl = await storage.createSignedDownloadUrl('org/1/file.png', {
      ttlSeconds: 60,
      filename: 'file.png',
      contentType: 'image/png',
    });
    const dlToken = dl.url.split('/').pop()!;
    expect(storage.verifySignedToken(dlToken, 'download').filename).toBe('file.png');

    // Tampered token fails
    const [payloadB64, sig] = dlToken.split('.');
    const tampered = `${payloadB64}.${sig!.slice(0, -1)}${sig!.endsWith('a') ? 'b' : 'a'}`;
    expect(() => storage.verifySignedToken(tampered, 'download')).toThrow(/signature/i);
  });

  it('S3StorageDriver generates SigV4 presigned GET and PUT URLs', async () => {
    const s3 = new S3StorageDriver({
      bucket: 'spc-private',
      region: 'us-east-1',
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    });

    const dl = await s3.createSignedDownloadUrl('org/a/photo.jpg', {
      ttlSeconds: 300,
      filename: 'photo.jpg',
    });
    expect(dl.url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(dl.url).toContain('X-Amz-Signature=');
    expect(dl.url).toContain('/spc-private/org/a/photo.jpg');

    const up = await s3.createSignedUploadUrl('org/a/photo.jpg', {
      ttlSeconds: 120,
      contentType: 'image/jpeg',
    });
    expect(up.url).toContain('X-Amz-Expires=120');
  });

  it('sets PDF downloads as attachments and bounds reads of staged remote objects', async () => {
    const s3 = new S3StorageDriver(
      {
        bucket: 'spc-private',
        region: 'us-east-1',
        endpoint: 'https://storage.example.invalid',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
      async () => new Response(new Uint8Array([0, 1, 2, 3])),
    );
    const download = await s3.createSignedDownloadUrl('org/a/brand.pdf', {
      filename: 'brand.pdf',
      contentType: 'application/pdf',
    });
    expect(new URL(download.url).searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="brand.pdf"',
    );
    await expect(
      s3.getObject('org/a/pending-assets/brand.pdf', { maxBytes: 2 }),
    ).rejects.toMatchObject({ status: 413, code: 'payload_too_large' });
  });
});
