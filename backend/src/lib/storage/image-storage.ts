/**
 * lib/storage/image-storage.ts — Image storage facade (Cloudinary → R2 migration)
 * =============================================================================
 * STORAGE_PROVIDER selects where NEW uploads go:
 *   cloudinary (default) — current behaviour, unchanged
 *   r2                   — Cloudflare R2 via the S3 API (backend credentials only)
 * Existing URLs are never rewritten here; the migration script does that.
 *
 * References: R2 objects are recorded as publicId = "r2:<key>" (no schema change;
 * Cloudinary public ids never start with "r2:") and the public URL
 * `${R2_PUBLIC_BASE_URL}/<key>`.
 * =============================================================================
 */
import { randomUUID } from 'crypto';
import { env } from '../../config/env';
import { R2Client } from './r2-client';
import { IMAGE_EXTENSIONS, matchesDeclaredType } from '../image-validation';

export const R2_PUBLIC_ID_PREFIX = 'r2:';
export const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const UPLOAD_FOLDERS = ['products', 'categories', 'ads', 'content'] as const;
export type UploadFolder = (typeof UPLOAD_FOLDERS)[number];

export class ImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageValidationError';
  }
}

let client: R2Client | null = null;

/** Tests only. */
export const setR2ClientForTests = (c: R2Client | null): void => { client = c; };

export const isR2Configured = (): boolean =>
  !!(env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET && env.R2_PUBLIC_BASE_URL);

export const isR2UploadEnabled = (): boolean => env.STORAGE_PROVIDER === 'r2' && isR2Configured();

export const getR2Client = (): R2Client => {
  if (client) return client;
  if (!isR2Configured()) throw new Error('R2 is not configured');
  client = new R2Client({
    accountId: env.R2_ACCOUNT_ID!,
    accessKeyId: env.R2_ACCESS_KEY_ID!,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    bucket: env.R2_BUCKET!,
  });
  return client;
};

const publicBase = (): string => (env.R2_PUBLIC_BASE_URL || '').replace(/\/+$/, '');

export const publicUrlForKey = (key: string): string =>
  `${publicBase()}/${key.split('/').map(encodeURIComponent).join('/')}`;

/** R2 key for a URL served from R2_PUBLIC_BASE_URL, else null. */
export const keyFromPublicUrl = (url: string | null | undefined): string | null => {
  const base = publicBase();
  if (!url || !base || !url.startsWith(`${base}/`)) return null;
  const key = url.slice(base.length + 1).split('?')[0]!.split('/').map(decodeURIComponent).join('/');
  return key && !key.includes('..') ? key : null;
};

/** Collision-resistant key: <folder>/<yyyy>/<mm>/<uuid>.<ext> */
export const buildUploadKey = (folder: UploadFolder, mime: string, now = new Date()): string => {
  const ext = IMAGE_EXTENSIONS[mime];
  if (!ext) throw new ImageValidationError('Unsupported image type');
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${folder}/${y}/${m}/${randomUUID()}.${ext}`;
};

export const allowedUploadMimes = (): string[] =>
  (env.UPLOAD_ALLOWED_TYPES || 'image/jpeg,image/png,image/webp').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);

export const maxUploadBytes = (): number => env.UPLOAD_MAX_FILE_SIZE || 15 * 1024 * 1024;

export interface StoredImage {
  url: string;
  key: string;
  publicId: string;
  bytes: number;
  contentType: string;
}

/** Validates and stores an image in R2. Throws ImageValidationError for bad input. */
export const storeImageInR2 = async (
  body: Uint8Array,
  declaredType: string,
  folder: UploadFolder
): Promise<StoredImage> => {
  const contentType = (declaredType || '').split(';')[0]!.trim().toLowerCase().replace('image/jpg', 'image/jpeg');
  if (!UPLOAD_FOLDERS.includes(folder)) throw new ImageValidationError('Invalid upload folder');
  if (!allowedUploadMimes().includes(contentType)) {
    throw new ImageValidationError(`File type not allowed. Allowed: ${allowedUploadMimes().join(', ')}`);
  }
  if (body.byteLength === 0) throw new ImageValidationError('Empty file');
  if (body.byteLength > maxUploadBytes()) throw new ImageValidationError('File too large');
  if (!matchesDeclaredType(body, contentType)) {
    throw new ImageValidationError(`Invalid file content: file does not match declared type ${contentType}`);
  }

  const key = buildUploadKey(folder, contentType);
  await getR2Client().putObject(key, body, { contentType, cacheControl: IMAGE_CACHE_CONTROL });
  return { url: publicUrlForKey(key), key, publicId: `${R2_PUBLIC_ID_PREFIX}${key}`, bytes: body.byteLength, contentType };
};

/** R2 key referenced by a stored image, or null when it is not an R2 image. */
export const r2KeyForImage = (image: { url?: string | null; publicId?: string | null }): string | null => {
  if (image.publicId?.startsWith(R2_PUBLIC_ID_PREFIX)) return image.publicId.slice(R2_PUBLIC_ID_PREFIX.length) || null;
  return keyFromPublicUrl(image.url);
};

/**
 * Deletes an R2 image. Returns false when the reference is not an R2 image
 * (callers then keep their existing Cloudinary / local-disk logic).
 */
export const deleteR2Image = async (image: { url?: string | null; publicId?: string | null }): Promise<boolean> => {
  const key = r2KeyForImage(image);
  if (!key) return false;
  // Migrated objects (prefix "cloudinary/") are the copy of a rollback source; deleting the
  // R2 copy is fine because the Cloudinary original is never deleted by this code.
  await getR2Client().deleteObject(key);
  return true;
};
