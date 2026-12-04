/**
 * jobs/dispatcher.ts — Outbox → Cloudflare Queue dispatcher (runs on Cron)
 * =============================================================================
 * Transactional outbox: business code writes `outbox_events` in the same DB
 * transaction as the state change, so an event can never be lost between commit
 * and publication. The dispatcher later leases pending rows and publishes a
 * small pointer message per row.
 *
 * Lease: the row is locked for DISPATCH_LEASE_MS. If the message is lost or
 * never processed, the lease expires and the row is dispatched again. The
 * consumer is idempotent, so a duplicate dispatch is harmless.
 * =============================================================================
 */
import { randomUUID } from 'crypto';
import { outboxRepository } from '../repositories/outbox.repository';
import { env } from '../config/env';
import { isOutboxDispatchEnabled } from './dispatch-policy';
import { buildOutboxJobMessage, QueueProducer } from './contracts';
import { jobInfo, jobError, errorMessage } from './job-log';

/** Prefix of the per-run lease owner id (F-12: each run gets its own id). */
export const DISPATCHER_ID = 'queue-dispatcher';
export const newDispatchRunId = (): string => `${DISPATCHER_ID}:${randomUUID()}`;
export const DISPATCH_LEASE_MS = 30 * 60 * 1000; // longer than the full queue retry schedule
const BATCH_SIZE = 50;                              // Queues sendBatch limit is 100 messages
const MAX_BATCHES_PER_RUN = 4;

export interface DispatchResult {
  dispatched: number;
  failedBatches: number;
}

export const dispatchPendingOutbox = async (queue: QueueProducer): Promise<DispatchResult> => {
  const started = Date.now();
  let dispatched = 0;
  let failedBatches = 0;
  // F-13: nothing is dispatched until the backlog policy is approved and
  // JOBS_DISPATCH_ENABLED=true; events older than OUTBOX_DISPATCH_NOT_BEFORE are never leased.
  if (!isOutboxDispatchEnabled()) {
    jobInfo('Outbox dispatch disabled (JOBS_DISPATCH_ENABLED is not true)', { job: 'dispatch', outcome: 'disabled' });
    return { dispatched: 0, failedBatches: 0 };
  }
  const runId = newDispatchRunId();
  const notBefore = env.OUTBOX_DISPATCH_NOT_BEFORE ? new Date(env.OUTBOX_DISPATCH_NOT_BEFORE) : undefined;

  for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
    const events = await outboxRepository.acquireLease(runId, BATCH_SIZE, DISPATCH_LEASE_MS, { notBefore });
    if (events.length === 0) break;

    try {
      await queue.sendBatch(events.map((e) => ({ body: buildOutboxJobMessage(e) })));
      dispatched += events.length;
    } catch (err) {
      failedBatches++;
      await outboxRepository.releaseLeases(events.map((e) => e.id), runId);
      jobError('Queue sendBatch failed; leases released for the next run', {
        job: 'dispatch', count: events.length, error: errorMessage(err),
      });
      break;
    }
    if (events.length < BATCH_SIZE) break;
  }

  if (dispatched > 0 || failedBatches > 0) {
    jobInfo('Outbox dispatch finished', {
      job: 'dispatch', count: dispatched, failedBatches, durationMs: Date.now() - started,
      outcome: failedBatches ? 'partial' : 'ok',
    });
  }
  return { dispatched, failedBatches };
};
