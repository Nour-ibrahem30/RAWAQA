/**
 * jobs/outbox-processor.ts — Process one outbox event idempotently.
 * Used by the Queue consumer and the Node polling worker.
 */
import { prisma } from '../lib/prisma';
import { outboxRepository } from '../repositories/outbox.repository';
import { handleOutboxEvent } from './outbox-handlers';
import { isOutboxDispatchEnabled } from './dispatch-policy';

export type ProcessOutcome = 'processed' | 'duplicate' | 'missing' | 'dead' | 'unknown_type' | 'dispatch_disabled';

/**
 * Loads the event from the database and runs its handler.
 *  - dispatch disabled → 'dispatch_disabled' (FX-02: returned BEFORE any
 *    database access or side effect; the row stays untouched)
 *  - already processed → 'duplicate' (duplicate delivery, no side effects)
 *  - missing row       → 'missing'   (nothing to do; never retried)
 *  - dead-lettered     → 'dead'      (an operator must requeue it)
 * Throws when the handler fails so the caller can retry.
 */
export const processOutboxEvent = async (eventId: string): Promise<ProcessOutcome> => {
  if (!isOutboxDispatchEnabled()) return 'dispatch_disabled';
  const event = await prisma.outboxEvent.findUnique({ where: { id: eventId } });
  if (!event) return 'missing';
  if (event.processed) return 'duplicate';
  if (event.retryCount >= event.maxRetries) return 'dead';

  const result = await handleOutboxEvent(event);
  await outboxRepository.markProcessed(event.id);
  return result === 'unknown_type' ? 'unknown_type' : 'processed';
};
