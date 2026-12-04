/**
 * jobs/scheduled.ts — Cron trigger routing for the jobs Worker.
 * The cron strings must match `[triggers] crons` in backend/wrangler.jobs.toml.
 * Cron is used only for genuinely periodic work; events go through the queue.
 */
import { env } from '../config/env';
import { QueueProducer } from './contracts';
import { dispatchPendingOutbox } from './dispatcher';
import { runOrderExpiry } from './order-expiry.job';
import { runMaintenance, checkOutboxHealth } from './maintenance.job';
import { inventoryReconciliationWorker } from '../workers/inventory-reconciliation.worker';
import { jobInfo, jobError, errorMessage } from './job-log';

export const CRONS = {
  DISPATCH: '* * * * *',          // outbox → queue, every minute
  ORDER_EXPIRY: '*/30 * * * *',   // expire unpaid / abandoned Kashier orders + outbox health check
  RECONCILIATION: '0 2 * * *',    // Odoo inventory pull (only when enabled)
  MAINTENANCE: '30 3 * * *',      // delete long-expired challenges and OTP tokens
} as const;

export interface ScheduledDeps {
  queue?: QueueProducer;
}

export type ScheduledOutcome = 'dispatched' | 'order_expiry' | 'reconciliation' | 'reconciliation_disabled' | 'maintenance' | 'unknown_cron';

export const runScheduled = async (cron: string, deps: ScheduledDeps): Promise<ScheduledOutcome> => {
  const started = Date.now();
  try {
    switch (cron) {
      case CRONS.DISPATCH: {
        if (!deps.queue) throw new Error('JOBS_QUEUE binding is not configured');
        await dispatchPendingOutbox(deps.queue);
        return 'dispatched';
      }
      case CRONS.ORDER_EXPIRY:
        await runOrderExpiry();
        await checkOutboxHealth();
        return 'order_expiry';
      case CRONS.RECONCILIATION:
        if (!env.RECONCILIATION_ENABLED || !env.ODOO_SYNC_ENABLED) {
          jobInfo('Reconciliation skipped (disabled)', { job: 'reconciliation', outcome: 'disabled' });
          return 'reconciliation_disabled';
        }
        await inventoryReconciliationWorker.triggerReconciliation();
        return 'reconciliation';
      case CRONS.MAINTENANCE:
        await runMaintenance();
        return 'maintenance';
      default:
        jobError('Unknown cron expression', { job: 'cron', error: `no handler for "${cron}"` });
        return 'unknown_cron';
    }
  } catch (err) {
    jobError('Scheduled job failed', { job: 'cron', cron, durationMs: Date.now() - started, error: errorMessage(err) });
    throw err;
  }
};
