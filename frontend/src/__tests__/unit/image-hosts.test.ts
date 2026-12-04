/** F-17: next/image remotePatterns is an explicit allowlist. */
import { describe, it, expect } from 'vitest';
// @ts-expect-error -- plain ESM config module without type declarations
import { imageRemotePatterns } from '../../../next.config.mjs';

type P = { protocol: string; hostname: string; pathname?: string };

/** Minimal matcher with the same semantics Next applies (exact host, path glob). */
const allowed = (patterns: P[], url: string): boolean => {
  const u = new URL(url);
  return patterns.some((p) => {
    if (u.protocol !== `${p.protocol}:` || u.hostname !== p.hostname) return false;
    if (!p.pathname || p.pathname === '/**') return true;
    const prefix = p.pathname.replace(/\*\*$/, '');
    return u.pathname.startsWith(prefix);
  });
};

describe('imageRemotePatterns (F-17)', () => {
  const prod = imageRemotePatterns({
    NODE_ENV: 'production',
    NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME: 'rawaqa',
    NEXT_PUBLIC_API_URL: 'https://api.example-worker.dev/api',
    NEXT_PUBLIC_IMAGE_HOSTS: 'images.rawaqa.com, bad host!',
  }) as P[];

  it('never contains a wildcard host', () => {
    expect(prod.some((p) => p.hostname.includes('*'))).toBe(false);
  });

  it.each([
    ['https://res.cloudinary.com/rawaqa/image/upload/v1/x.jpg', true],
    ['https://res.cloudinary.com/someone-else/image/upload/v1/x.jpg', false],
    ['https://api.example-worker.dev/uploads/products/a.jpg', true],
    ['https://api.example-worker.dev/api/admin/export', false],
    ['https://images.rawaqa.com/p/1.webp', true],
    ['https://evil.example/a.jpg', false],
    ['http://localhost/a.jpg', false],
    ['http://169.254.169.254/latest/meta-data', false],
  ])('production: %s -> %s', (url, ok) => {
    expect(allowed(prod, url)).toBe(ok);
  });

  it('ignores malformed extra hosts', () => {
    expect(prod.some((p) => p.hostname === 'bad host!')).toBe(false);
  });

  it('allows localhost only outside production', () => {
    const dev = imageRemotePatterns({ NODE_ENV: 'development' }) as P[];
    expect(allowed(dev, 'http://localhost/a.jpg')).toBe(true);
  });
});
