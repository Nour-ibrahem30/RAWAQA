import { OutboxEvent, ReconciliationReport, ReconciliationDiscrepancy, Prisma } from '../generated/prisma/client';
import { prisma } from '../lib/prisma';
import { isOutboxDispatchEnabled } from '../jobs/dispatch-policy';

export class OutboxRepository {
  // ─── Outbox Events ─────────────────────────────────────────────

  async createEvent(
    data: {
      aggregateType: string;
      aggregateId: string;
      eventType: string;
      payload: any;
    },
    tx?: Prisma.TransactionClient
  ): Promise<OutboxEvent> {
    const client = tx ?? prisma;
    return client.outboxEvent.create({ data });
  }


  /**
   * Concurrency-safe lease acquisition (F-12).
   *
   * One SQL statement: the inner SELECT locks candidate rows FOR UPDATE SKIP
   * LOCKED, the outer UPDATE stamps them with this run's lease and RETURNING
   * hands back exactly the rows this statement claimed. Two overlapping runs
   * (fully or partially) can never claim the same row, and each run must use
   * a unique workerId so leases are attributable and releasable per run.
   *
   * Excludes processed rows, exhausted retries (dead-letter) and, when given,
   * rows created before `notBefore` (F-13 activation cutoff).
   */
  async acquireLease(
    workerId: string,
    limit: number = 10,
    leaseDurationMs: number = 30000,
    opts: { notBefore?: Date } = {}
  ): Promise<OutboxEvent[]> {
    // FX-02: claim boundary. No runtime may lease rows while dispatch is
    // disabled, whoever the caller is (Node poller, dispatcher, direct call).
    if (!isOutboxDispatchEnabled()) return [];
    const now = new Date();
    const leaseExpiry = new Date(now.getTime() + leaseDurationMs);
    const notBefore = opts.notBefore ?? new Date(0);
    return prisma.$queryRaw<OutboxEvent[]>`
      UPDATE outbox_events
      SET "lockedBy" = ${workerId}, "lockedUntil" = ${leaseExpiry}, "updatedAt" = ${now}
      WHERE id IN (
        SELECT id FROM outbox_events
        WHERE processed = false
          AND "retryCount" < "maxRetries"
          AND ("lockedBy" IS NULL OR "lockedUntil" < ${now})
          AND "createdAt" >= ${notBefore}
        ORDER BY "createdAt" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *
    `;
  }

  async markProcessed(id: string): Promise<void> {
    await prisma.outboxEvent.update({
      where: { id },
      data: {
        processed: true,
        processedAt: new Date(),
        lockedBy: null,
        lockedUntil: null,
      },
    });
  }

  async recordFailure(
    id: string,
    error: string,
    retryCount: number,
    maxRetries: number = 5
  ): Promise<void> {
    await prisma.outboxEvent.update({
      where: { id },
      data: {
        retryCount: retryCount + 1,
        maxRetries,
        lastError: error,
        lockedBy: null,
        lockedUntil: null, // release lease so it can be retried
      },
    });
  }

  // ─── Queue dispatch support (Cloudflare Queues) ──────────────────

  /** Release dispatcher leases so the events can be dispatched again (send failed). */
  async releaseLeases(ids: string[], workerId: string): Promise<void> {
    if (ids.length === 0) return;
    await prisma.outboxEvent.updateMany({
      where: { id: { in: ids }, lockedBy: workerId, processed: false },
      data: { lockedBy: null, lockedUntil: null },
    });
  }

  /**
   * Record a failed queue attempt. The dispatcher lease is kept so the event is
   * not re-dispatched while the queue is still retrying it.
   */
  async recordAttemptFailure(id: string, error: string): Promise<void> {
    await prisma.outboxEvent.updateMany({
      where: { id, processed: false },
      data: { retryCount: { increment: 1 }, lastError: error.slice(0, 1000) },
    });
  }

  /** Dead-letter an event: it will never be dispatched again automatically. */
  async markDead(id: string, reason: string): Promise<void> {
    const event = await prisma.outboxEvent.findUnique({ where: { id }, select: { maxRetries: true, processed: true } });
    if (!event || event.processed) return;
    await prisma.outboxEvent.update({
      where: { id },
      data: {
        retryCount: event.maxRetries,
        lastError: `dead-lettered: ${reason}`.slice(0, 1000),
        lockedBy: null,
        lockedUntil: null,
      },
    });
  }

  /** Counts for monitoring: dead-lettered, and pending events older than the threshold. */
  async getHealthCounts(staleAfterMs: number): Promise<{ dead: number; stale: number; pending: number }> {
    const threshold = new Date(Date.now() - staleAfterMs);
    const [pending, stale, deadRows] = await Promise.all([
      prisma.outboxEvent.count({ where: { processed: false } }),
      prisma.outboxEvent.count({ where: { processed: false, createdAt: { lt: threshold } } }),
      prisma.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT COUNT(*)::bigint AS count FROM outbox_events
        WHERE processed = false AND "retryCount" >= "maxRetries"`,
    ]);
    return { pending, stale, dead: Number(deadRows[0]?.count ?? 0) };
  }

  // ─── Reconciliation Reports ────────────────────────────────────

  async createReconciliationReport(data: {
    totalProducts: number;
    syncedCount: number;
    errorCount: number;
    durationMs?: number;
    discrepancies: Array<{
      sku: string;
      name: string;
      oldQuantity: number;
      newQuantity: number;
      difference: number;
    }>;
  }): Promise<ReconciliationReport> {
    const { discrepancies, ...reportData } = data;
    return prisma.reconciliationReport.create({
      data: {
        ...reportData,
        discrepancies: {
          create: discrepancies,
        },
      },
      include: {
        discrepancies: true,
      },
    });
  }

  async findRecentReports(limit: number = 20): Promise<Array<ReconciliationReport & { discrepancies: ReconciliationDiscrepancy[] }>> {
    return prisma.reconciliationReport.findMany({
      orderBy: { timestamp: 'desc' },
      take: limit,
      include: { discrepancies: true },
    });
  }

  async deleteOldReports(olderThanDays: number = 90): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
    const res = await prisma.reconciliationReport.deleteMany({
      where: { timestamp: { lt: cutoff } },
    });
    return res.count;
  }
}

export const outboxRepository = new OutboxRepository();

