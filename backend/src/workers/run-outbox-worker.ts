/**
 * Standalone Node runner for the outbox polling worker (F-27).
 * `npm run worker` previously executed outbox.worker.ts, which only exports the
 * worker and never starts it, so the command exited immediately.
 *
 * Production uses the Cloudflare jobs Worker (Queues + Cron); this runner is for
 * local development / Node hosting. It honours the same F-13 cutoff
 * (OUTBOX_DISPATCH_NOT_BEFORE) and stale-notification guard.
 */
import { outboxWorker } from './outbox.worker';
import { logInfo } from '../config/logger';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required to run the outbox worker');
  process.exit(1);
}

outboxWorker.start();

const shutdown = (signal: string) => {
  logInfo(`Outbox worker stopping (${signal})`);
  outboxWorker.stop();
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
