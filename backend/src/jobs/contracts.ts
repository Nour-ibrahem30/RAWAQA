/**
 * jobs/contracts.ts — Versioned queue message contracts + minimal runtime types
 * =============================================================================
 * The queue never carries business data. A message only points at an
 * `outbox_events` row; the row (written in the same DB transaction as the
 * business change) is the source of truth. Consumers re-read it, so a stale or
 * duplicated message can never apply an outdated state.
 *
 * Version 1 is the only version. Unknown versions are rejected (dead-lettered as
 * poison) rather than guessed at.
 * =============================================================================
 */
import { z } from 'zod';

export const JOB_MESSAGE_VERSION = 1 as const;

export const outboxJobMessageSchema = z.object({
  v: z.literal(JOB_MESSAGE_VERSION),
  type: z.literal('outbox.event'),
  eventId: z.string().uuid(),
  eventType: z.string().min(1).max(100),
  aggregateId: z.string().min(1).max(100),
  correlationId: z.string().min(1).max(100),
  enqueuedAt: z.string().datetime(),
});

export type OutboxJobMessage = z.infer<typeof outboxJobMessageSchema>;

export const parseJobMessage = (
  body: unknown
): { ok: true; message: OutboxJobMessage } | { ok: false; error: string } => {
  const parsed = outboxJobMessageSchema.safeParse(body);
  if (parsed.success) return { ok: true, message: parsed.data };
  return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') };
};

export const buildOutboxJobMessage = (event: {
  id: string;
  eventType: string;
  aggregateId: string;
}): OutboxJobMessage => ({
  v: JOB_MESSAGE_VERSION,
  type: 'outbox.event',
  eventId: event.id,
  eventType: event.eventType,
  aggregateId: event.aggregateId,
  // The outbox row id doubles as the correlation id across dispatch, consume and logs.
  correlationId: event.id,
  enqueuedAt: new Date().toISOString(),
});

// ─── Minimal Cloudflare Queues shapes (avoid a global dependency on workers-types) ──

export interface QueueProducer {
  send(body: unknown, options?: { delaySeconds?: number }): Promise<void>;
  sendBatch(messages: Array<{ body: unknown; delaySeconds?: number }>): Promise<void>;
}

export interface QueueMessage {
  id: string;
  body: unknown;
  attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface QueueBatch {
  queue: string;
  messages: readonly QueueMessage[];
}

/** Exponential backoff for queue retries: 30 s, 60 s, 120 s, … capped at 15 min. */
export const retryDelaySeconds = (attempts: number): number =>
  Math.min(30 * 2 ** Math.max(0, attempts - 1), 900);
