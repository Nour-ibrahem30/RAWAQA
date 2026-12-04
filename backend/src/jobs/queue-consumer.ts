/**
 * jobs/queue-consumer.ts — Cloudflare Queue consumer (jobs + dead-letter queue)
 * =============================================================================
 * Main queue (rawaqa-jobs):
 *   - invalid message (unknown version/shape) → ack + error log. It cannot succeed
 *     on retry, so it is not retried (poison message).
 *   - handler succeeds / duplicate / missing  → ack
 *   - handler throws                          → failure recorded on the outbox row,
 *     message retried with exponential backoff. After max_retries (wrangler config)
 *     Cloudflare moves it to the dead-letter queue.
 * Dead-letter queue (rawaqa-jobs-dlq):
 *   - marks the outbox row dead (never auto-dispatched again), logs, acks.
 *
 * Messages are acknowledged individually so one failure never retries the batch.
 * =============================================================================
 */
import { outboxRepository } from '../repositories/outbox.repository';
import { parseJobMessage, QueueBatch, retryDelaySeconds } from './contracts';
import { processOutboxEvent } from './outbox-processor';
import { SideEffectInProgressError } from './side-effects';
import { isOutboxDispatchEnabled } from './dispatch-policy';
import { jobInfo, jobWarn, jobError, errorMessage } from './job-log';

export interface BatchSummary {
  acked: number;
  retried: number;
  invalid: number;
}

export const handleJobsBatch = async (batch: QueueBatch): Promise<BatchSummary> => {
  const summary: BatchSummary = { acked: 0, retried: 0, invalid: 0 };

  for (const msg of batch.messages) {
    const parsed = parseJobMessage(msg.body);
    if (!parsed.ok) {
      summary.invalid++;
      jobError('Invalid job message dropped', { job: 'consume', messageId: msg.id, attempt: msg.attempts, error: parsed.error });
      msg.ack();
      continue;
    }

    const { eventId, eventType, correlationId } = parsed.message;
    const started = Date.now();
    try {
      const outcome = await processOutboxEvent(eventId);
      msg.ack();
      summary.acked++;
      jobInfo('Job processed', {
        job: 'consume', outcome, eventId, eventType, correlationId, messageId: msg.id,
        attempt: msg.attempts, durationMs: Date.now() - started,
      });
    } catch (err) {
      const error = errorMessage(err);
      if (err instanceof SideEffectInProgressError) {
        // Another delivery is executing one of this event's effects (F-11).
        // Retry later without counting it as a failure.
        msg.retry({ delaySeconds: 60 });
        summary.retried++;
        jobInfo('Job deferred: side effect in progress elsewhere', {
          job: 'consume', outcome: 'deferred', eventId, eventType, correlationId, messageId: msg.id, attempt: msg.attempts,
        });
        continue;
      }
      await outboxRepository.recordAttemptFailure(eventId, error).catch(() => undefined);
      const delaySeconds = retryDelaySeconds(msg.attempts);
      msg.retry({ delaySeconds });
      summary.retried++;
      jobWarn('Job failed; scheduled for retry', {
        job: 'consume', outcome: 'retry', eventId, eventType, correlationId, messageId: msg.id,
        attempt: msg.attempts, durationMs: Date.now() - started, delaySeconds, error,
      });
    }
  }
  return summary;
};

export const handleDeadLetterBatch = async (batch: QueueBatch): Promise<number> => {
  let dead = 0;
  for (const msg of batch.messages) {
    const parsed = parseJobMessage(msg.body);
    if (parsed.ok && !isOutboxDispatchEnabled()) {
      // FX-02: no outbox mutation while dispatch is disabled. The row keeps its
      // state; once re-enabled it is re-dispatched and can dead-letter again.
      jobWarn('Dead-letter message ignored: dispatch disabled', {
        job: 'dlq', outcome: 'dispatch_disabled', eventId: parsed.message.eventId, messageId: msg.id,
      });
      msg.ack();
      continue;
    }
    if (parsed.ok) {
      await outboxRepository.markDead(parsed.message.eventId, `retries exhausted after ${msg.attempts} attempt(s)`);
      dead++;
      jobError('Job dead-lettered', {
        job: 'dlq', eventId: parsed.message.eventId, eventType: parsed.message.eventType,
        correlationId: parsed.message.correlationId, messageId: msg.id, attempt: msg.attempts,
        error: 'retries exhausted',
      });
    } else {
      jobError('Invalid message in dead-letter queue dropped', { job: 'dlq', messageId: msg.id, error: parsed.error });
    }
    msg.ack();
  }
  return dead;
};
