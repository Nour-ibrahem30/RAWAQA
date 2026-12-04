/**
 * Next.js server instrumentation hook (F-24).
 * Lives in src/ because the app uses the src/ directory: Next.js only loads
 * instrumentation from the project root when there is NO src/ folder
 * (nextjs.org/docs/app/api-reference/file-conventions/instrumentation). The
 * previous root-level copy was never registered, so no server error reached Sentry.
 */
import * as Sentry from '@sentry/nextjs';

export async function register() {
  // Only initialize Sentry if DSN is configured
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('../sentry.server.config');
  }
  if (process.env.NEXT_RUNTIME === 'edge') {
    await import('../sentry.edge.config');
  }
}

// Reports errors thrown in Server Components, route handlers and middleware.
export const onRequestError = Sentry.captureRequestError;
