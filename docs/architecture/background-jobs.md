# Background Jobs (Cloudflare Queues + Cron Triggers)

**Status: IMPLEMENTED — EXTERNAL VERIFICATION PENDING.** Code, configuration and unit tests exist (`jobs.test.ts`, 32 tests). `wrangler deploy --dry-run` accepts `wrangler.jobs.toml` and lists the `JOBS_QUEUE` binding. The queues have not been created in a Cloudflare account, the Worker has not been deployed, and no cron or queue invocation has been observed.

## 1. Why

The HTTP API runs on a Cloudflare Worker, which cannot run `setInterval` / `node-cron` loops. Before this change the outbox worker, order expiry and Odoo reconciliation only ran on a Node host that nobody had shown to exist, so order emails/SMS, Odoo pushes and the expiry of abandoned Kashier orders did not happen in the Worker deployment. `OrderPaid` events were written but no consumer handled them.

No Redis, BullMQ, VPS or new dependency was added. PostgreSQL stays the source of truth.

## 2. Components

| Piece | File | Role |
|---|---|---|
| Transactional outbox | `outbox_events` table (existing), written by checkout, cancel, delivery, status change and the Kashier webhook **inside the same transaction** | Events can never be lost between commit and publication |
| Dispatcher (cron, every minute) | `backend/src/jobs/dispatcher.ts` | Leases pending rows (30 min lease) and publishes one pointer message per row with `sendBatch` (50 per batch, 4 batches per run). If the queue rejects the batch, the leases are released for the next run |
| Message contract | `backend/src/jobs/contracts.ts` | Versioned (`v: 1`) Zod schema; carries only `eventId`, `eventType`, `aggregateId`, `correlationId`, `enqueuedAt`. No customer data |
| Consumer | `backend/src/jobs/queue-consumer.ts` → `outbox-processor.ts` → `outbox-handlers.ts` | Re-reads the outbox row, runs the handler, marks it processed. Per-message `ack`/`retry` |
| Idempotent side effects | `backend/src/jobs/side-effects.ts` + new table `outbox_side_effects` (unique `eventId + effect`) | Each email / SMS / Odoo call is claimed before it runs; a redelivered event skips effects already done |
| Dead-letter handling | `handleDeadLetterBatch` | Marks the outbox row dead (`retryCount = maxRetries`, `lastError = dead-lettered: …`) so it is never dispatched again |
| Cron router | `backend/src/jobs/scheduled.ts` | Maps cron strings to jobs |
| Jobs Worker entry | `backend/src/jobs-worker.ts` | `queue()` and `scheduled()` handlers; fresh Prisma client per invocation; no HTTP API |
| Configuration | `backend/wrangler.jobs.toml` | Queues, DLQ, crons, staging environment |
| Node fallback | `backend/src/workers/outbox.worker.ts`, `auto-cancel.worker.ts` | Same processor and handlers on a Node host (`server.ts`, `ENABLE_WORKERS=true`) |

Run **one** scheduler per environment (the jobs Worker or a Node host). If both run, side effects are still de-duplicated, but order expiry would run twice (harmless: it re-checks state in a transaction).

## 3. Flow

```
API Worker request ──► prisma.$transaction { business change + INSERT outbox_events }
                                   │ (committed)
Cron "* * * * *" ──► dispatcher: lease rows ──► JOBS_QUEUE.sendBatch([{v:1, eventId,…}])
                                                         │
                     rawaqa-jobs consumer ◄──────────────┘
                       ├─ invalid message ............ ack + error log (poison, no retry)
                       ├─ row missing / already done . ack
                       ├─ handler ok ................. mark processed, ack
                       └─ handler throws ............. retryCount+1, retry(delay = 30 s·2^(n-1), max 900 s)
                                                         after 5 attempts → rawaqa-jobs-dlq
                     rawaqa-jobs-dlq consumer ──► mark row dead, ack
```

At-least-once delivery is assumed everywhere. A message can arrive twice, late, or after its row was processed; the consumer always re-reads the database.

## 4. Event types handled

| Event | Written by | Handler effects |
|---|---|---|
| `OrderCreated` | checkout | Odoo `createOrder` (only if `ODOO_SYNC_ENABLED`), confirmation SMS, confirmation email |
| `OrderStatusChanged` | admin status change | Shipped / delivered / cancelled SMS, shipped email, Odoo status (if enabled) |
| `OrderCancelled` | cancel, expiry, failed payment | Cancellation SMS |
| `OrderDelivered` | confirm delivery | Delivered SMS |
| `OrderPaid` | verified Kashier webhook transaction | **New.** Payment-received email and SMS, Odoo status (if enabled). Re-reads the order and skips notifications unless `paymentStatus` is `paid` in the database |
| `PaymentStatusChanged`, `PaymentRefunded`, `PaymentVoided` | payment service | Acknowledged and logged (no external effect yet) |
| anything else | — | Marked processed with a warning |

Handlers never change order or payment state. Payment state is written only by the signed webhook inside its own transaction.

## 5. Idempotency rules

1. Outbox row: `processed = true` → duplicate delivery is a no-op.
2. Side effects: `outbox_side_effects (eventId, effect)` unique. States: claim inserted → effect runs → `done`. A failed effect deletes its claim so the retry can send it. A claim stuck at `started` (crash mid-send) is skipped, which may lose that one notification rather than send it twice.
3. Email/SMS services return `{ success: false }` instead of throwing. `requireDelivered()` turns real delivery failures into exceptions (retried); "not configured" is treated as a permanent skip.

## 6. Cron schedule

| Cron | Job | Notes |
|---|---|---|
| `* * * * *` | Dispatch outbox to the queue | Needs `JOBS_QUEUE` binding |
| `*/30 * * * *` | Order expiry (`jobs/order-expiry.job.ts`, logic unchanged from `auto-cancel.worker.ts`) + outbox health check | Cancels unpaid non-COD orders older than `ORDER_AUTO_CANCEL_UNPAID_HOURS`; expires Kashier `pending_payment` orders older than `KASHIER_SESSION_TIMEOUT_MINUTES` unless a paid payment exists |
| `0 2 * * *` | Odoo inventory reconciliation | Skipped unless `RECONCILIATION_ENABLED` and `ODOO_SYNC_ENABLED` |
| `30 3 * * *` | Maintenance | Deletes Google sign-in challenges and OTP tokens that expired more than a day ago |

The cron strings in `wrangler.jobs.toml` must equal `CRONS` in `scheduled.ts`; a unit test checks this.

## 7. Observability

All job logs go through `jobs/job-log.ts` with `[job]` prefix and fields: `job`, `outcome`, `eventId`, `eventType`, `correlationId` (= outbox row id), `messageId`, `attempt`, `durationMs`, `count`, `error`. Payloads, contact details, tokens and credentials are never logged. `observability.enabled = true` sends them to Cloudflare Workers Logs.

Health: the 30-minute cron logs `Outbox needs attention` (warning) when rows are dead-lettered or pending for more than 15 minutes, with `dead`, `stale` and `pending` counts. To list dead rows:

```sql
SELECT id, "eventType", "aggregateId", "retryCount", "lastError", "createdAt"
FROM outbox_events WHERE processed = false AND "retryCount" >= "maxRetries" ORDER BY "createdAt";
```

To requeue a dead row after fixing the cause: `UPDATE outbox_events SET "retryCount" = 0, "lockedBy" = NULL, "lockedUntil" = NULL WHERE id = '<id>';`

## 8. Deployment

```bash
cd backend
npx wrangler queues create rawaqa-jobs
npx wrangler queues create rawaqa-jobs-dlq
# secrets for the jobs Worker (same values as the API Worker)
npx wrangler secret put DATABASE_URL --config wrangler.jobs.toml
npx wrangler secret put JWT_ACCESS_SECRET --config wrangler.jobs.toml
npx wrangler secret put JWT_REFRESH_SECRET --config wrangler.jobs.toml
# SMTP_*, and VONAGE_* / ODOO_* only if enabled
npm run db:migrate:deploy          # adds outbox_side_effects and auth_challenges (additive)
npm run cf:jobs:check              # offline validation (dry run)
npm run cf:jobs:deploy             # needs approval
```

Staging uses separate queues (`rawaqa-jobs-staging`, `rawaqa-jobs-dlq-staging`) via `--env staging`. Verify after deploy: `npx wrangler tail rawaqa-jobs` shows `[job] Outbox dispatch finished` within a minute of an order; `npx wrangler queues info rawaqa-jobs` shows consumer activity.

## 9. Limitations

- Not yet run against real Cloudflare Queues; delivery semantics are assumed from Cloudflare's documentation (at least once, per-message ack/retry, DLQ after `max_retries`).
- The jobs Worker has no Sentry (no `@sentry/cloudflare` dependency); errors go to Workers Logs only.
- Dispatch latency is up to one minute (cron granularity).
- `npm run worker` starts nothing by itself (`outbox.worker.ts` only exports the class); on Node the workers start through `server.ts`. This predates this change.

## Remediation update (2026-12-03): runbook
- **Side-effect claims (F-11)**: `outbox_side_effects.status` is `started | done | failed | skipped_stale`, with `claimToken`, `attempts` and `lastError`. An effect in progress elsewhere defers the event (queue retry, no failure counted). Failures are kept as `failed` and retried. A `started` claim older than 10 minutes is taken over.
- **Leasing (F-12)**: one `UPDATE ... FOR UPDATE SKIP LOCKED ... RETURNING` per batch; each dispatcher run uses its own id `queue-dispatcher:<uuid>`.
- **First activation (F-13)**:
  1. `npm run outbox:backlog-report` with `DATABASE_URL` set to a Neon branch or a read-only role (SELECT only).
  2. The owner picks `OUTBOX_DISPATCH_NOT_BEFORE`.
  3. Set it and `JOBS_DISPATCH_ENABLED=true` in `wrangler.jobs.toml` (staging first).

  Events older than the cutoff remain in the table, unprocessed and untouched.
- New operator events: `RefundRequired`, `PaymentRequiresReview`. They are logged at warn level and emailed to `RECONCILIATION_ALERT_EMAIL` when it is set.
- Node runner: `npm run worker` now starts the polling worker (`src/workers/run-outbox-worker.ts`).
