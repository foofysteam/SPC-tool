import sharp from 'sharp';
import type { AssetKind } from '@spc/shared';
import { AppError, badRequest } from './errors';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 32_000_000;
const MAX_IMAGE_SIDE = 32_000;
const RASTER_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function isRasterReferenceKind(kind: AssetKind): boolean {
  return ['site_photo', 'brand_logo', 'style_ref', 'geometry_guide'].includes(kind);
}

function normalizedMime(mimeType: string): string {
  return mimeType.trim().toLowerCase();
}

export function assertUploadKind(kind: AssetKind, mimeType: string) {
  const mime = normalizedMime(mimeType);
  if (kind === 'brand_pdf') {
    if (mime === 'application/pdf' || mime === 'application/octet-stream') return;
    throw badRequest('Choose a PDF for the brand book.', 'invalid_asset_type');
  }
  if (!isRasterReferenceKind(kind)) {
    throw badRequest(
      'This asset kind is created by Studio and cannot be uploaded.',
      'invalid_asset_kind',
    );
  }
  if (!RASTER_MIMES.has(mime) && mime !== 'application/octet-stream') {
    throw badRequest('Choose a JPEG, PNG, or WebP image.', 'invalid_asset_type');
  }
}

export function assertUploadSize(size: number, max = MAX_UPLOAD_BYTES) {
  if (size === 0) throw badRequest('Uploaded file is empty.', 'invalid_asset_file');
  if (size > max) {
    throw new AppError(413, 'payload_too_large', `The file exceeds the ${max}-byte upload limit.`);
  }
}

export function decodeUploadBase64(input: string): Buffer {
  const dataUrl = /^data:[^,]*;base64,/i.exec(input);
  const encoded = input.slice(dataUrl?.[0].length ?? 0).replace(/\s/g, '');
  const firstPadding = encoded.indexOf('=');
  const payload = firstPadding === -1 ? encoded : encoded.slice(0, firstPadding);
  const padding = firstPadding === -1 ? '' : encoded.slice(firstPadding);
  if (
    !payload ||
    /[^a-zA-Z0-9+/]/.test(payload) ||
    payload.length % 4 === 1 ||
    (padding && ((padding !== '=' && padding !== '==') || encoded.length % 4 !== 0))
  ) {
    throw badRequest('Upload must contain base64 file bytes.', 'invalid_asset_file');
  }
  assertUploadSize(Math.floor((payload.length * 3) / 4));
  return Buffer.from(encoded, 'base64');
}

type RasterFormat = 'jpeg' | 'png' | 'webp';

function rasterFormat(bytes: Buffer): RasterFormat | undefined {
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'webp';
  }
}

export async function inspectRaster(bytes: Buffer, declaredMime: string) {
  assertUploadSize(bytes.length);
  const format = rasterFormat(bytes);
  if (!format) {
    throw badRequest('The file is not a JPEG, PNG, or WebP image.', 'invalid_asset_file');
  }
  const mimeType = `image/${format}`;
  const declared = normalizedMime(declaredMime);
  if (declared !== mimeType && declared !== 'application/octet-stream') {
    throw badRequest('The file bytes do not match the declared image type.', 'invalid_asset_type');
  }
  try {
    // Magic bytes restrict Sharp to these local raster decoders; metadata alone does not decode pixels.
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: MAX_IMAGE_PIXELS });
    const meta = await image.metadata();
    const { width, height } = meta.autoOrient;
    if (
      meta.format !== format ||
      (meta.pages ?? 1) !== 1 ||
      !width ||
      !height ||
      width > MAX_IMAGE_SIDE ||
      height > MAX_IMAGE_SIDE
    ) {
      throw new Error('Unsupported raster dimensions or frames');
    }
    // Statistics force a full pixel decode without handing a second full-size image buffer to JS.
    await image.stats();
    return { mimeType, widthPx: width, heightPx: height };
  } catch {
    throw badRequest(
      'The image could not be decoded. Choose an intact, still JPEG, PNG, or WebP image within 32 megapixels.',
      'invalid_asset_file',
    );
  }
}

// Local, bounded envelope check only. Opening and extracting a document is a separate PDF worker action.
export function assertPdfEnvelope(bytes: Buffer) {
  assertUploadSize(bytes.length);
  const header = bytes.subarray(0, 16).toString('latin1');
  const tail = bytes.subarray(-4096).toString('latin1').replaceAll('\0', ' ');
  const end = /startxref[ \t\r\n]+(\d+)[ \t\r\n]+%%EOF[\t\n\f\r ]*$/.exec(tail);
  const xref = end ? Number(end[1]) : -1;
  const target =
    xref >= 9 && xref < bytes.length - 5 ? bytes.subarray(xref, xref + 64).toString('latin1') : '';
  if (
    !/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(header) ||
    !/^(?:xref\b|\d+\s+\d+\s+obj\b)/.test(target)
  ) {
    throw badRequest(
      'The file is not an intact PDF. Re-export it as a PDF and try again.',
      'invalid_asset_file',
    );
  }
}

export async function inspectReference(kind: AssetKind, mimeType: string, bytes: Buffer) {
  assertUploadKind(kind, mimeType);
  if (kind === 'brand_pdf') {
    assertPdfEnvelope(bytes);
    return { mimeType: 'application/pdf', widthPx: null, heightPx: null };
  }
  return inspectRaster(bytes, mimeType);
}
