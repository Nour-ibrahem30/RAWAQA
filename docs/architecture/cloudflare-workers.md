# Cloudflare Workers Architecture

RAWAQA uses **two Workers** built from the same backend code:

| Worker | Config | Entry | Purpose |
|---|---|---|---|
| API (`noisy-sun-5690`, documented as a preview name) | `backend/wrangler.toml` | `backend/src/worker.ts` → Express (`src/app.ts`) | HTTP REST API |
| Jobs (`rawaqa-jobs`, staging `rawaqa-jobs-staging`) | `backend/wrangler.jobs.toml` | `backend/src/jobs-worker.ts` | Cron Triggers + Cloudflare Queues consumer; no HTTP API |

Whether either Worker is deployed right now **cannot be proven from this repository**. Both configurations pass `wrangler deploy --dry-run` locally.

## Why Workers
No server to manage, requests handled close to customers. The database stays on Neon, reached over WebSocket (port 443) through `@prisma/adapter-neon`, because Workers cannot open raw TCP connections to PostgreSQL.

## API Worker
```
fetch → cloudflare:node httpServerHandler → node:http (nodejs_compat) → Express app → Prisma (per-request client) → Neon
```
Built by `npm run cf:bundle` (esbuild, `build-worker.mjs`) to `dist-worker/worker.mjs`; Prisma's query-compiler WASM is uploaded as `CompiledWasm`. Non-secret `[vars]`: CORS/client URLs, cookie flags, rate limits, JWT lifetimes, feature flags, `STORAGE_PROVIDER`, `GOOGLE_NONCE_REQUIRED`, `ENABLE_WORKERS=false`, Cloudinary cloud name. Secrets: see [../deployment/environment-configuration.md](../deployment/environment-configuration.md).

The API Worker has **no queue binding**: it only writes `outbox_events` rows inside its database transactions. Publishing is done by the jobs Worker (transactional outbox), so a failed queue call can never lose or duplicate a business change.

Image uploads that work on this Worker: `POST /api/upload/image` (raw body, R2) when `STORAGE_PROVIDER=r2`. The multer routes still need a Node host.

## Jobs Worker
Same esbuild configuration, output `dist-jobs/jobs-worker.mjs`. Bindings: producer `JOBS_QUEUE` → `rawaqa-jobs`; consumers `rawaqa-jobs` (max 10/batch, 5 s, 4 retries, DLQ `rawaqa-jobs-dlq`) and `rawaqa-jobs-dlq`; crons `* * * * *`, `*/30 * * * *`, `0 2 * * *`, `30 3 * * *`. Full description: [background-jobs.md](background-jobs.md).

## What runs where

| Capability | API Worker | Jobs Worker | Node host (`server.ts`) |
|---|---|---|---|
| REST API, auth, checkout, payments, webhooks | Yes | No | Yes |
| Outbox processing (emails, SMS, Odoo, OrderPaid) | No | **Yes (queue)** | Yes, if `ENABLE_WORKERS=true` |
| Order / Kashier expiry | No | **Yes (cron)** | Yes (node-cron) |
| Odoo reconciliation | No | Yes, if enabled | Yes, if enabled |
| Maintenance cleanup | No | Yes (cron) | No |
| R2 image upload (`/upload/image`) | Yes | — | Yes |
| Multer uploads (`/upload/direct`, `/upload/products/:id/images`) | No | — | Yes |
| Backend Sentry | No | No | Yes |
| Rate limiting | per isolate | — | per process |

Run one background scheduler per environment (jobs Worker **or** a Node host with `ENABLE_WORKERS=true`).

## Limitations
- Not deployed or observed in this work.
- Rate limiting is per isolate, not global.
- No Sentry on either Worker (would need `@sentry/cloudflare`).
- SMTP from a Worker is unverified (see [../integrations/email-and-sms.md](../integrations/email-and-sms.md)).

History: [../archive/database/cloudflare-workers-migration.md](../archive/database/cloudflare-workers-migration.md).
