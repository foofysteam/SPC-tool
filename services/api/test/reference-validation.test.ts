import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { inspectRaster } from '../src/reference-validation';
import { pngFixture } from './reference-fixtures';

describe('reference raster verification', () => {
  it('uses the displayed dimensions of EXIF-oriented JPEGs', async () => {
    const bytes = await sharp(pngFixture(12, 8)).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    await expect(inspectRaster(bytes, 'image/jpeg')).resolves.toEqual({
      mimeType: 'image/jpeg',
      widthPx: 8,
      heightPx: 12,
    });
    await expect(inspectRaster(bytes.subarray(0, -2), 'image/jpeg')).rejects.toMatchObject({
      code: 'invalid_asset_file',
    });
  });

  it('decodes WebP bytes to determine the true format and size', async () => {
    const bytes = await sharp(pngFixture(16, 8)).webp().toBuffer();
    await expect(inspectRaster(bytes, 'application/octet-stream')).resolves.toEqual({
      mimeType: 'image/webp',
      widthPx: 16,
      heightPx: 8,
    });
    await expect(inspectRaster(bytes.subarray(0, -3), 'image/webp')).rejects.toMatchObject({
      code: 'invalid_asset_file',
    });
  });
});
