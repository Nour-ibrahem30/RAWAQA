/**
 * lib/image-validation.ts — Content-based image type validation
 * MIME types and file names are attacker-controlled; the leading bytes are not.
 */
export const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

const startsWith = (b: Uint8Array, sig: number[], offset = 0): boolean =>
  b.length >= offset + sig.length && sig.every((v, i) => b[offset + i] === v);

/** Detects the real image type from magic bytes. Returns null for anything else. */
export const detectImageType = (b: Uint8Array): string | null => {
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (startsWith(b, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(b, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return 'image/gif';
  if (startsWith(b, [0x66, 0x74, 0x79, 0x70], 4) && (startsWith(b, [0x61, 0x76, 0x69, 0x66], 8) || startsWith(b, [0x61, 0x76, 0x69, 0x73], 8))) return 'image/avif';
  return null;
};

/** True when the content really is `declared` (image/jpg treated as image/jpeg). */
export const matchesDeclaredType = (b: Uint8Array, declared: string): boolean => {
  const normalized = declared.toLowerCase() === 'image/jpg' ? 'image/jpeg' : declared.toLowerCase();
  return detectImageType(b) === normalized;
};
