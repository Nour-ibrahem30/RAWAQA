/**
 * auto-cancel.worker.ts — Node scheduler for order expiry
 * Runs jobs/order-expiry.job.ts every 30 minutes with node-cron on a Node host.
 * On Cloudflare the same job runs from the jobs Worker cron trigger instead
 * (src/jobs-worker.ts); run only one of the two schedulers per environment.
 */

import cron, { type ScheduledTask } from 'node-cron';
import { runOrderExpiry } from '../jobs/order-expiry.job';
import { logInfo, logError } from '../config/logger';

class AutoCancelWorker {
  private isRunning = false;
  private task: ScheduledTask | null = null;

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    if (this.task) {
      void Promise.resolve(this.task.start()).catch((err) => logError('Auto-cancel task restart failed', err));
    } else {
      this.task = cron.schedule('*/30 * * * *', () => { this.cancelExpiredOrders().catch((err) => logError('Auto-cancel run failed', err)); });
    }

    logInfo('Auto-cancel worker started (runs every 30 min)');
    this.cancelExpiredOrders().catch((err) => logError('Auto-cancel run failed', err)); // Run immediately on startup
  }

  stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    if (this.task) void Promise.resolve(this.task.stop()).catch((err) => logError('Auto-cancel task stop failed', err));
    logInfo('Auto-cancel worker stopped');
  }

  async cancelExpiredOrders(): Promise<void> {
    if (!this.isRunning) return;
    try {
      await runOrderExpiry();
    } catch (err) {
      logError('Auto-cancel worker error', err);
    }
  }
}

export const autoCancelWorker = new AutoCancelWorker();