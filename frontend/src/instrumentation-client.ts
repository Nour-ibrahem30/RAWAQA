/**
 * Next.js client instrumentation hook (runs in the browser before hydration).
 * Initialises Sentry for the browser and reports App Router navigations.
 * In src/ for the same reason as src/instrumentation.ts (F-24).
 */
import * as Sentry from '@sentry/nextjs';
import '../sentry.client.config';

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
