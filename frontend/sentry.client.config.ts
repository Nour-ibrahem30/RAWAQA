/**
 * Sentry browser configuration. Loaded by instrumentation-client.ts (Next.js 15
 * client instrumentation hook). Disabled unless NEXT_PUBLIC_SENTRY_DSN is set
 * and the build is production.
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

  // Replay 10% of sessions, 100% of sessions with errors; mask all text and media
  integrations: [
    Sentry.replayIntegration({
      maskAllText: true,
      blockAllMedia: true,
    }),
  ],
  tracesSampleRate:   process.env.NODE_ENV === 'production' ? 0.1 : 1.0,
  replaysSessionSampleRate: 0.1,
  replaysOnErrorSampleRate: 1.0,

  enabled: process.env.NODE_ENV === 'production' && !!process.env.NEXT_PUBLIC_SENTRY_DSN,

  beforeSend(event) {
    // Strip tokens from captured URLs (query strings and Google redirect fragments)
    const scrub = (u?: string) =>
      u?.replace(/([?&#](?:token|id_token|access_token|code|nonce)=)[^&#]+/gi, '$1REDACTED');
    if (event.request?.url) event.request.url = scrub(event.request.url);
    if (event.request?.headers) {
      delete event.request.headers['authorization'];
      delete event.request.headers['cookie'];
    }
    return event;
  },
});