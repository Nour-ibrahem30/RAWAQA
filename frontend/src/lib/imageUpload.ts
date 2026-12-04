/**
 * lib/imageUpload.ts — Admin image upload (Cloudinary → R2 migration switch)
 *
 * NEXT_PUBLIC_IMAGE_STORAGE selects where NEW uploads go:
 *   'cloudinary' (default) — unsigned preset, browser → Cloudinary (previous behaviour)
 *   'r2'                   — browser → RAWAQA API (POST /upload/image) → Cloudflare R2.
 *                            R2 credentials stay on the server; the API validates
 *                            type, size and file content.
 * Switching back to 'cloudinary' is the rollback for new uploads.
 */
import { getApiBase, tryRefreshToken } from './api';
import { getAccessToken } from './auth-token';

export type UploadFolder = 'products' | 'categories' | 'ads' | 'content';

export const imageStorageProvider = (): 'cloudinary' | 'r2' =>
  process.env.NEXT_PUBLIC_IMAGE_STORAGE === 'r2' ? 'r2' : 'cloudinary';

async function uploadToCloudinary(file: File, folder: UploadFolder): Promise<string> {
  const cloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
  const preset    = process.env.NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET;
  if (!cloudName || !preset) throw new Error('Cloudinary env vars missing');

  const fd = new FormData();
  fd.append('file', file);
  fd.append('upload_preset', preset);
  fd.append('folder', `rawaqa/${folder}`);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, { method: 'POST', body: fd });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || 'Cloudinary upload failed');
  }
  const data = await res.json();
  return data.secure_url as string;
}

async function uploadToR2(file: File, folder: UploadFolder): Promise<string> {
  const send = () => {
    const token = typeof window !== 'undefined' ? getAccessToken() : null;
    return fetch(`${getApiBase()}/upload/image?folder=${encodeURIComponent(folder)}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: file,
    });
  };
  let res = await send();
  if (res.status === 401 && (await tryRefreshToken())) res = await send();
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Image upload failed');
  }
  const data = await res.json();
  return data.data.url as string;
}

/** Uploads files in order and returns their public URLs in the same order. */
export async function uploadImages(files: File[], folder: UploadFolder): Promise<string[]> {
  const upload = imageStorageProvider() === 'r2' ? uploadToR2 : uploadToCloudinary;
  return Promise.all(files.map((f) => upload(f, folder)));
}

export async function uploadImage(file: File, folder: UploadFolder): Promise<string> {
  const [url] = await uploadImages([file], folder);
  return url!;
}