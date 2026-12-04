/**
 * Sentry server-side (Node.js / Next.js API routes & SSR) configuration.
 */
import * as Sentry from '@sentry/nextjs';

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || process.env.NODE_ENV,
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
  // @sentry v11 collects request bodies, cookies and stack-frame variables by default.
  // Turn them off: bodies/variables can contain passwords, OTPs, ID tokens or card data.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpBodies: [],
    stackFrameVariables: false,
    httpHeaders: { request: { deny: ['authorization', 'cookie', 'x-kashier-signature', 'x-google-binding'] }, response: false },
    urlQueryParams: { deny: ['token', 'id_token', 'access_token', 'code', 'nonce', 'phone'] },
  },
  tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0,

  enabled: process.env.NODE_ENV === 'production',

  beforeSend(event) {
    if (event.request?.headers) {
      delete event.request.headers['authorization'];
      delete event.request.headers['cookie'];
    }
    return event;
  },
});
