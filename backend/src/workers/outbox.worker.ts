/**
 * outbox.worker.ts — Node polling consumer for outbox events
 * =============================================================================
 * Used only on a Node host (server.ts with ENABLE_WORKERS=true, or
 * `npm run worker`). On Cloudflare the jobs Worker (src/jobs-worker.ts) does the
 * same work through Cloudflare Queues. Both use the same idempotent processor
 * (jobs/outbox-processor.ts → jobs/outbox-handlers.ts). Run only one consumer
 * per environment; if both run, side effects are still de-duplicated.
 *
 * Lease pattern: rows are locked for leaseTimeMs; a crashed worker's rows become
 * available again when the lease expires. Failures increment retryCount; rows
 * that reach maxRetries are no longer picked up (dead).
 * =============================================================================
 */

import { outboxRepository } from '../repositories/outbox.repository';
import { processOutboxEvent } from '../jobs/outbox-processor';
import { jobInfo, jobWarn, errorMessage } from '../jobs/job-log';
import { SideEffectInProgressError } from '../jobs/side-effects';
import { isNodeOutboxWorkerEnabled } from '../jobs/dispatch-policy';
import { env } from '../config/env';
import { logInfo, logError } from '../config/logger';

class OutboxWorker {
  private isRunning   = false;
  private workerId:   string;
  private intervalMs  = 5000;   // 5 seconds
  private leaseTimeMs = 30000;  // 30 seconds
  private batchSize   = 10;
  private intervalId: NodeJS.Timeout | null = null;

  constructor() {
    this.workerId = `worker-${process.pid}-${Date.now()}`;
  }

  start(): void {
    if (this.isRunning) { logInfo('Outbox worker already running'); return; }
    // FX-02: the Node poller needs JOBS_DISPATCH_ENABLED=true AND
    // OUTBOX_WORKER_ENABLED=true. Otherwise it never starts polling (and the
    // lease/processing boundaries refuse work anyway, see dispatch-policy.ts).
    if (!isNodeOutboxWorkerEnabled()) {
      logInfo('Outbox worker not started: dispatch disabled (requires JOBS_DISPATCH_ENABLED=true and OUTBOX_WORKER_ENABLED=true)');
      return;
    }
    this.isRunning = true;
    logInfo(`Starting outbox worker: ${this.workerId}`);
    // processEvents() catches its own errors; the .catch is a last-resort guard.
    this.processEvents().catch((err) => logError('Outbox worker run failed', err));
    this.intervalId = setInterval(() => {
      this.processEvents().catch((err) => logError('Outbox worker run failed', err));
    }, this.intervalMs);
  }

  stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    logInfo(`Stopping outbox worker: ${this.workerId}`);
    if (this.intervalId) { clearInterval(this.intervalId); this.intervalId = null; }
  }

  private async processEvents(): Promise<void> {
    if (!this.isRunning) return;
    // Re-checked every tick: turning the flag off at runtime stops claiming.
    if (!isNodeOutboxWorkerEnabled()) return;
    if (!process.env.DATABASE_URL) return; // Prisma not configured

    try {
      // F-13: same activation cutoff as the Cloudflare dispatcher.
      const notBefore = env.OUTBOX_DISPATCH_NOT_BEFORE ? new Date(env.OUTBOX_DISPATCH_NOT_BEFORE) : undefined;
      const events = await outboxRepository.acquireLease(this.workerId, this.batchSize, this.leaseTimeMs, { notBefore });
      for (const event of events) {
        const started = Date.now();
        try {
          const outcome = await processOutboxEvent(event.id);
          jobInfo('Job processed', {
            job: 'node-outbox', outcome, eventId: event.id, eventType: event.eventType,
            correlationId: event.id, attempt: event.retryCount + 1, durationMs: Date.now() - started,
          });
        } catch (error) {
          if (error instanceof SideEffectInProgressError) {
            // F-11: another delivery owns an effect; release the lease, no failure counted.
            await outboxRepository.releaseLeases([event.id], this.workerId);
            continue;
          }
          const message = errorMessage(error);
          await outboxRepository.recordFailure(event.id, message, event.retryCount, event.maxRetries);
          jobWarn('Job failed; will retry after lease release', {
            job: 'node-outbox', outcome: 'retry', eventId: event.id, eventType: event.eventType,
            attempt: event.retryCount + 1, durationMs: Date.now() - started, error: message,
          });
        }
      }
    } catch (error) {
      logError('Outbox worker error', error);
    }
  }
}

export const outboxWorker = new OutboxWorker();
