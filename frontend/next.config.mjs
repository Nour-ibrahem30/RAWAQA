import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/**
 * Image hosts the optimizer may fetch from (F-17):
 *  - Cloudinary, limited to this account's cloud when NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME is set;
 *  - the API origin, /uploads/** only (legacy local uploads);
 *  - NEXT_PUBLIC_IMAGE_HOSTS: extra comma-separated https hostnames (e.g. the R2
 *    public domain once images are migrated);
 *  - localhost, development only.
 */
export function imageRemotePatterns(env = process.env) {
  const patterns = [];
  const cloud = (env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME || '').trim();
  patterns.push({ protocol: 'https', hostname: 'res.cloudinary.com', pathname: cloud ? `/${cloud}/**` : '/**' });
  try {
    const api = new URL(env.NEXT_PUBLIC_API_URL || '');
    if (api.protocol === 'https:') patterns.push({ protocol: 'https', hostname: api.hostname, pathname: '/uploads/**' });
  } catch {
    /* no API URL configured */
  }
  for (const raw of (env.NEXT_PUBLIC_IMAGE_HOSTS || '').split(',')) {
    const host = raw.trim().toLowerCase();
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) patterns.push({ protocol: 'https', hostname: host, pathname: '/**' });
  }
  if (env.NODE_ENV !== 'production') {
    patterns.push({ protocol: 'http', hostname: 'localhost' });
    patterns.push({ protocol: 'http', hostname: '127.0.0.1' });
  }
  return patterns;
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  compress: true,

  // Don't fail production build on ESLint warnings/errors
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  images: {
    formats: ['image/avif', 'image/webp'],
    deviceSizes: [360, 420, 640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    minimumCacheTTL: 31536000, // 1 year for optimised images
    // F-17: explicit allowlist instead of `hostname: '**'` (which let anyone use
    // the optimizer as an image proxy / SSRF-to-arbitrary-host and run up cost).
    remotePatterns: imageRemotePatterns(),
  },
  // Cache static assets aggressively
  async headers() {
    return [
      {
        source: '/_next/static/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        source: '/fonts/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
    ];
  },
  experimental: {
    optimizePackageImports: ['next-intl'],
  },
  async redirects() {
    return [
      {
        source: '/admin/product',
        destination: '/admin/products',
        permanent: true,
      },
      {
        source: '/admin/order',
        destination: '/admin/orders',
        permanent: true,
      },
      {
        source: '/:locale(ar|en)/admin',
        destination: '/admin',
        permanent: false,
      },
      {
        source: '/:locale(ar|en)/admin/:path*',
        destination: '/admin/:path*',
        permanent: false,
      },
      {
        source: '/orders',
        destination: '/ar/account',
        permanent: false,
      },
      {
        source: '/:locale(ar|en)/orders',
        destination: '/:locale/account',
        permanent: false,
      },
      {
        source: '/account/orders',
        destination: '/ar/account',
        permanent: false,
      },
      {
        source: '/:locale(ar|en)/account/orders',
        destination: '/:locale/account',
        permanent: false,
      },
      {
        source: '/products',
        destination: '/ar/shop',
        permanent: false,
      },
      {
        source: '/:locale(ar|en)/products',
        destination: '/:locale/shop',
        permanent: false,
      },
      {
        source: '/product',
        destination: '/ar/shop',
        permanent: false,
      },
      {
        source: '/:locale(ar|en)/product',
        destination: '/:locale/shop',
        permanent: false,
      },
    ];
  },
};

export default withNextIntl(nextConfig);
