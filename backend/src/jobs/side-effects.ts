/**
 * jobs/side-effects.ts — claimed, fenced side effects per outbox event (F-11)
 * =============================================================================
 * Queues deliver at least once and the dispatcher may re-send after a lease
 * expires, so the same outbox event can be handled more than once, even
 * concurrently. Every external side effect (email, SMS, Odoo) is claimed in
 * `outbox_side_effects` (unique eventId + effect) before it runs:
 *
 *   no claim                         -> insert 'started' with a random token, run
 *   'done' / 'skipped_stale'         -> skip (never resend)
 *   'failed'                         -> take over (CAS on the old token), run again
 *   'started', updated < lease ago   -> another delivery is running it: THROW
 *                                       SideEffectInProgressError so the event
 *                                       is NOT marked processed; the queue
 *                                       retries it later (the old code returned
 *                                       'skipped' here and the event was marked
 *                                       processed: a failure of the other
 *                                       delivery then lost the email for good)
 *   'started', older than the lease  -> the owner crashed: take over, run again
 *   effect throws                    -> claim -> 'failed' (+ lastError), rethrow
 *   effect succeeds                  -> claim -> 'done' (only if we still own it)
 *
 * Guarantee: an effect ends 'done', or keeps failing until the event exhausts
 * its queue retries and is dead-lettered (terminal, visible to operators).
 * Trade-off: a crash between "provider accepted" and "mark done" can resend
 * once after CLAIM_LEASE_MS (at-least-once), instead of silently losing it.
 * =============================================================================
 */
import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma';

export type SideEffectOutcome = 'executed' | 'skipped_done' | 'skipped_stale';

/** A delivery older than this is presumed crashed and its claim may be taken over. */
export const CLAIM_LEASE_MS = 10 * 60 * 1000;

export class SideEffectInProgressError extends Error {
  constructor(public readonly eventId: string, public readonly effect: string) {
    super(`Side effect ${effect} of event ${eventId} is being executed by another delivery`);
    this.name = 'SideEffectInProgressError';
  }
}

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';

const key = (eventId: string, effect: string) => ({ eventId_effect: { eventId, effect } });

/** Try to own the claim. Returns our token, or a terminal/in-progress outcome. */
async function acquireClaim(
  eventId: string,
  effect: string,
  now: () => number
): Promise<{ token: string } | { outcome: 'skipped_done' | 'skipped_stale' }> {
  const token = randomUUID();
  try {
    await prisma.outboxSideEffect.create({ data: { eventId, effect, status: 'started', claimToken: token, attempts: 1 } });
    return { token };
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  const existing = await prisma.outboxSideEffect.findUnique({ where: key(eventId, effect) });
  if (!existing) return acquireClaim(eventId, effect, now); // deleted meanwhile (legacy rows); retry once
  if (existing.status === 'done') return { outcome: 'skipped_done' };
  if (existing.status === 'skipped_stale') return { outcome: 'skipped_stale' };
  const stale = now() - existing.updatedAt.getTime() > CLAIM_LEASE_MS;
  if (existing.status === 'started' && !stale) throw new SideEffectInProgressError(eventId, effect);
  // 'failed', or a crashed 'started' claim: take over with compare-and-swap.
  const took = await prisma.outboxSideEffect.updateMany({
    where: { eventId, effect, status: existing.status, claimToken: existing.claimToken },
    data: { status: 'started', claimToken: token, attempts: { increment: 1 } },
  });
  if (took.count !== 1) throw new SideEffectInProgressError(eventId, effect);
  return { token };
}

export const runSideEffectOnce = async (
  eventId: string,
  effect: string,
  fn: () => Promise<void>,
  opts: { now?: () => number } = {}
): Promise<SideEffectOutcome> => {
  const claim = await acquireClaim(eventId, effect, opts.now ?? Date.now);
  if ('outcome' in claim) return claim.outcome;
  try {
    await fn();
  } catch (err) {
    await prisma.outboxSideEffect
      .updateMany({
        where: { eventId, effect, claimToken: claim.token },
        data: { status: 'failed', lastError: (err instanceof Error ? err.message : String(err)).slice(0, 1000) },
      })
      .catch(() => undefined);
    throw err;
  }
  await prisma.outboxSideEffect.updateMany({
    where: { eventId, effect, claimToken: claim.token },
    data: { status: 'done', lastError: null },
  });
  return 'executed';
};

/** Record that a customer notification was deliberately not sent (stale event, F-13). */
export const markSideEffectSkippedStale = async (eventId: string, effect: string, reason: string): Promise<void> => {
  try {
    await prisma.outboxSideEffect.create({ data: { eventId, effect, status: 'skipped_stale', attempts: 0, lastError: reason.slice(0, 1000) } });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err; // already claimed/sent: leave the existing record
  }
};

/**
 * Runs several independent effects for one event. A failure in one (e.g.
 * email) does not prevent the others (e.g. SMS) from running; the batch
 * throws at the end so the event is retried and only the unfinished effects
 * run again (finished ones are 'done').
 */
export const createEffectBatch = (eventId: string) => {
  const errors: unknown[] = [];
  return {
    async run(effect: string, fn: () => Promise<void>): Promise<void> {
      try {
        await runSideEffectOnce(eventId, effect, fn);
      } catch (err) {
        errors.push(err);
      }
    },
    finish(): void {
      if (errors.length === 0) return;
      // In-progress takes priority: it must not consume a retry as a failure.
      const inProgress = errors.find((e) => e instanceof SideEffectInProgressError);
      if (inProgress) throw inProgress;
      if (errors.length === 1) throw errors[0];
      throw new Error(`${errors.length} side effects failed: ${errors.map((e) => (e instanceof Error ? e.message : String(e))).join(' | ')}`);
    },
  };
};

/**
 * Email and SMS services report failures as `{ success: false }` instead of
 * throwing. Convert real delivery failures into exceptions so they are retried;
 * "not configured" is a permanent condition and is treated as a skip.
 */
export const requireDelivered = (result: { success: boolean; error?: string }, channel: string): void => {
  if (result.success) return;
  if (result.error && /not configured/i.test(result.error)) return;
  throw new Error(`${channel} delivery failed: ${result.error || 'unknown error'}`);
};
