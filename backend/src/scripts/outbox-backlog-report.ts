/**
 * outbox-backlog-report.ts — READ-ONLY inventory of unprocessed outbox events
 * (F-13). Run before the first jobs-Worker deployment to decide the cutoff:
 *
 *   DATABASE_URL=<neon branch or prod read-only role> \
 *   OUTBOX_DISPATCH_NOT_BEFORE=2026-12-10T00:00:00Z \
 *   npx ts-node src/scripts/outbox-backlog-report.ts
 *
 * Only SELECT statements are executed. Nothing is updated, deleted, marked
 * processed or sent. Output: counts per event type, oldest/newest createdAt,
 * how many would be dispatched vs held back by the cutoff, and how many are
 * already dead-lettered. No payload or personal data is printed.
 */
import { prisma } from '../lib/prisma';

interface Row {
  eventType: string;
  total: bigint | number;
  oldest: Date | null;
  newest: Date | null;
  dead: bigint | number;
  before_cutoff: bigint | number;
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const cutoffRaw = process.env.OUTBOX_DISPATCH_NOT_BEFORE;
  const cutoff = cutoffRaw ? new Date(cutoffRaw) : null;
  if (cutoffRaw && Number.isNaN(cutoff!.getTime())) throw new Error('OUTBOX_DISPATCH_NOT_BEFORE is not a valid ISO timestamp');

  const rows = await prisma.$queryRaw<Row[]>`
    SELECT "eventType",
           COUNT(*)                                                   AS total,
           MIN("createdAt")                                           AS oldest,
           MAX("createdAt")                                           AS newest,
           COUNT(*) FILTER (WHERE "retryCount" >= "maxRetries")       AS dead,
           COUNT(*) FILTER (WHERE ${cutoff}::timestamp IS NOT NULL AND "createdAt" < ${cutoff}::timestamp) AS before_cutoff
    FROM outbox_events
    WHERE processed = false
    GROUP BY "eventType"
    ORDER BY total DESC
  `;

  const n = (v: bigint | number) => Number(v);
  const report = rows.map((r) => ({
    eventType: r.eventType,
    unprocessed: n(r.total),
    deadLettered: n(r.dead),
    heldBackByCutoff: n(r.before_cutoff),
    wouldDispatch: n(r.total) - n(r.dead) - n(r.before_cutoff),
    oldest: r.oldest?.toISOString() ?? null,
    newest: r.newest?.toISOString() ?? null,
  }));
  const totals = report.reduce(
    (a, r) => ({ unprocessed: a.unprocessed + r.unprocessed, wouldDispatch: a.wouldDispatch + r.wouldDispatch, heldBack: a.heldBack + r.heldBackByCutoff }),
    { unprocessed: 0, wouldDispatch: 0, heldBack: 0 }
  );
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ cutoff: cutoff?.toISOString() ?? null, totals, byEventType: report }, null, 2));
}

main()
  .catch((err) => {
    console.error('outbox backlog report failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
