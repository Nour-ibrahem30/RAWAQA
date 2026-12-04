/**
 * Sentry initialization for the backend (Node.js / Express).
 * Must be imported BEFORE any other modules in server.ts so
 * Sentry can instrument them correctly.
 *
 * Runtime scope: Node only (server.ts, which also hosts the Node outbox
 * worker). The Cloudflare Workers entry points (worker.ts, jobs-worker.ts) do
 * NOT initialize Sentry.
 *
 * Data protection (FX-01), two layers:
 *  1. `dataCollection` (SDK option, @sentry/node >= 10.57, defaults always apply
 *     in v11): stops collection at the source.
 *  2. lib/sentry-scrub.ts in beforeSend (errors/messages), beforeSendSpan
 *     (streamed spans, the v11 default), beforeSendTransaction (static
 *     lifecycle only), beforeSendLog (Sentry Logs) and beforeBreadcrumb:
 *     scrubs anything attached manually
 *     (contexts, extra, tags, span attributes, messages) before it leaves the process.
 */
import { env } from './env';
import { logInfo, logWarn } from './logger';
import { scrubSentryEvent, scrubBreadcrumb, scrubStreamedSpan, scrubSentryLog, SAFE_REQUEST_HEADERS } from '../lib/sentry-scrub';

let Sentry: any = null;

/** Collection policy: nothing that can hold credentials or personal data. */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpBodies: [] as string[],
  httpHeaders: { request: { allow: SAFE_REQUEST_HEADERS }, response: false },
  // Names kept, values of sensitive ones replaced; extends the SDK denylist.
  urlQueryParams: { deny: ['code', 'nonce', 'otp', 'phone', 'email', 'signature', 'binding', 'id_token', 'access_token'] },
  stackFrameVariables: false,
  databaseQueryData: false,
  queues: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
} as const;

/**
 * Options shared by every backend Sentry.init call. Exported so tests can run
 * the real SDK pipeline with exactly this configuration (and a local transport).
 */
export function buildSentryOptions(): Record<string, unknown> {
  return {
    dsn:         env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT,
    release:     process.env.SENTRY_RELEASE || undefined,
    enabled:     !!env.SENTRY_DSN,
    dataCollection: SENTRY_DATA_COLLECTION,
    // Capture 10% of transactions in production, 100% in dev/staging
    tracesSampleRate: env.NODE_ENV === 'production' ? 0.1 : 1.0,
    beforeSend: (event: any) => scrubSentryEvent(event),
    // v11 streams spans by default (traceLifecycle 'stream'): spans are sent as
    // separate items and only beforeSendSpan sees them.
    beforeSendSpan: (span: any) => scrubStreamedSpan(span),
    // Only used if traceLifecycle is switched to 'static'; kept so that mode is covered too.
    beforeSendTransaction: (event: any) => scrubSentryEvent(event),
    beforeBreadcrumb: (breadcrumb: any) => scrubBreadcrumb(breadcrumb),
    // Sentry Logs are a separate item type in v11 (not seen by beforeSend).
    beforeSendLog: (log: any) => scrubSentryLog(log),
  };
}

export function initSentry(): void {
  if (!env.SENTRY_DSN) {
    // Sentry DSN not configured — avoid loading heavy OpenTelemetry dependencies
    return;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional Node-only SDK, loaded lazily
    Sentry = require('@sentry/node');
  } catch (err) {
    logWarn('Sentry not installed — error monitoring disabled');
    return;
  }

  Sentry.init(buildSentryOptions());

  logInfo(`Sentry initialized (env: ${env.SENTRY_ENVIRONMENT})`);
}

/** Express request handler — attach before routes */
export const sentryRequestHandler = (): any => {
  if (!Sentry) return (_req: any, _res: any, next: any) => next();
  // @sentry/node v8+ instruments Express automatically after init(); v7 used Handlers.
  return Sentry.Handlers?.requestHandler?.() || ((_req: any, _res: any, next: any) => next());
};

/** Express error handler — attach after all routes, before your own error handler */
export const sentryErrorHandler = (): any => {
  if (!Sentry) return (_err: any, _req: any, _res: any, next: any) => next(_err);
  // @sentry/node v11 exposes expressErrorHandler(); Handlers was removed in v8.
  if (typeof Sentry.expressErrorHandler === 'function') return Sentry.expressErrorHandler();
  return Sentry.Handlers?.errorHandler?.() || ((_err: any, _req: any, _res: any, next: any) => next(_err));
};

/** Manually capture an exception */
export const captureException = (err: unknown, context?: Record<string, unknown>) => {
  if (!Sentry || !env.SENTRY_DSN) return;
  Sentry.withScope((scope: any) => {
    if (context) scope.setContext('extra', context);
    Sentry.captureException(err);
  });
};

/**
 * Set the authenticated user on the current Sentry scope.
 * FX-01: only the opaque id is sent. The `email` parameter is kept for call-site
 * compatibility and deliberately ignored (data set with setUser is always sent).
 */
export const setSentryUser = (userId: string, _email?: string) => {
  if (!Sentry || !env.SENTRY_DSN) return;
  Sentry.setUser({ id: userId });
};

/** Clear user from scope (on logout) */
export const clearSentryUser = () => {
  if (!Sentry || !env.SENTRY_DSN) return;
  Sentry.setUser(null);
};
