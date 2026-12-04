/**
 * migration/cloudinary-url.ts — Parse Cloudinary delivery URLs
 * Turns any stored delivery URL (with or without transformations) into the URL
 * of the stored asset itself, so the migration copies the original bytes, never
 * a resized or re-encoded derivative.
 *
 *   https://res.cloudinary.com/<cloud>/image/upload/[<transformations>/…][v<version>/]<public_id>.<ext>
 */
export interface CloudinaryAsset {
  cloudName: string;
  resourceType: 'image';
  deliveryType: 'upload';
  version: string | null;
  publicId: string;
  extension: string | null;
  /** URL of the stored asset without any transformation. */
  originalUrl: string;
  /** Deterministic R2 key, so re-runs never create duplicates. */
  r2Key: string;
}

const TRANSFORM_SEGMENT = /^(?:[a-z]{1,3}_[^/]*|t_[^/]+)$/;

export const isCloudinaryUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\/res\.cloudinary\.com\//i.test(value);

/** Returns null for non-Cloudinary URLs and for resource/delivery types the migration does not handle. */
export const parseCloudinaryUrl = (value: string): CloudinaryAsset | null => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hostname.toLowerCase() !== 'res.cloudinary.com') return null;
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const [cloudName, resourceType, deliveryType, ...rest] = parts;
  if (!cloudName || resourceType !== 'image' || deliveryType !== 'upload' || rest.length === 0) return null;

  let i = 0;
  let version: string | null = null;
  const vIndex = rest.findIndex((s) => /^v\d+$/.test(s));
  if (vIndex >= 0) {
    version = rest[vIndex]!.slice(1);
    i = vIndex + 1;
  } else {
    while (i < rest.length - 1 && (TRANSFORM_SEGMENT.test(rest[i]!) || rest[i]!.includes(','))) i++;
  }
  const idPath = rest.slice(i).join('/');
  if (!idPath) return null;

  const lastSlash = idPath.lastIndexOf('/');
  const lastDot = idPath.lastIndexOf('.');
  const hasExt = lastDot > lastSlash + 0 && lastDot > -1 && lastDot < idPath.length - 1;
  const publicId = hasExt ? idPath.slice(0, lastDot) : idPath;
  const extension = hasExt ? idPath.slice(lastDot + 1).toLowerCase() : null;
  if (!publicId || publicId.includes('..')) return null;

  const encodedPath = (version ? `v${version}/` : '') + idPath.split('/').map(encodeURIComponent).join('/');
  const originalUrl = `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/image/upload/${encodedPath}`;
  const r2Key = `cloudinary/${version ? `v${version}/` : ''}${publicId}${extension ? `.${extension}` : ''}`;

  return { cloudName, resourceType: 'image', deliveryType: 'upload', version, publicId, extension, originalUrl, r2Key };
};
