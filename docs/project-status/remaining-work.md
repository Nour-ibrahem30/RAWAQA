# Remaining Work

Updated 2026-12-01 after the engineering pass. Everything below needs either an external account/credential, a deployment approval, or is a known gap. Nothing here has been done.

## A. External actions required to finish what is implemented (priority order)

| # | Action | Needs | Unblocks |
|---|---|---|---|
| A1 | Review and commit the working tree (nothing was committed or pushed) | Owner | Everything below |
| A2 | Back up the database (Neon branch), then `npm run db:migrate:deploy` on staging, then production | Neon access | `auth_challenges`, `outbox_side_effects` tables |
| A3 | Google: staging Web OAuth client; set `GOOGLE_CLIENT_ID` (backend) = `NEXT_PUBLIC_GOOGLE_CLIENT_ID` (frontend); authorised origins and `/ar/login`, `/en/login` redirect URIs; follow the rollout order (`GOOGLE_NONCE_REQUIRED=false` → deploy frontend → `true`); test Chrome and Safari, One Tap and redirect, and a replayed credential | Google Cloud Console | Real Google sign-in verification |
| A4 | Cloudflare: `wrangler queues create rawaqa-jobs` / `rawaqa-jobs-dlq` (and staging), set jobs Worker secrets, `npm run cf:jobs:deploy`; watch `wrangler tail rawaqa-jobs` for dispatch, consume and cron logs; force one failure to see a DLQ entry | Cloudflare account + approval | Background jobs, OrderPaid notifications, order expiry |
| A5 | Kashier: set `KASHIER_PAYMENT_API_KEY` and `SERVER_URL` (public API URL), register the webhook URL for test mode, run one test payment (success, failure, duplicate delivery); confirm the webhook `amount` unit | Kashier test account | Payment confirmation end to end |
| A6 | SMTP credentials and one test email from the jobs Worker; confirm nodemailer works on Workers (otherwise switch to an HTTP email API) | SMTP provider | Transactional email |
| A7 | Sentry DSN (backend + frontend), trigger a test error on each, check that no bodies/cookies/tokens arrive | Sentry project | Error monitoring verification |
| A8 | R2: bucket + public custom domain, API token scoped to the bucket; run the migration on staging (inventory → copy → verify `--check-public` → cutover plan → apply → storefront/admin checks), then production; switch `STORAGE_PROVIDER` / `NEXT_PUBLIC_IMAGE_STORAGE` to `r2` | Cloudflare R2 + DB backup + approval | Image storage migration ([../integrations/r2.md](../integrations/r2.md)) |
| A9 | Vonage credentials, Egyptian sender ID approval, one approved test SMS; then `SMS_ENABLED=true` | Vonage | SMS |
| A10 | Odoo URL, database, service account; `odooService.testConnection()`; confirm field mapping; then `ODOO_SYNC_ENABLED` / `RECONCILIATION_ENABLED` | Client's Odoo | ERP sync |
| A11 | Kashier live activation (separate decision): live keys as secrets, live webhook URL, `KASHIER_MODE=live` | Kashier approval + client sign-off | Real payments |

## B. Known gaps (code)

| # | Gap | Notes |
|---|---|---|
| B1 | No PostgreSQL-backed integration tests | Use a Neon branch; replace the MongoDB-era Jest `integration` project |
| B2 | Migration history differs from production (`colors`, `imageAlt`, trigram indexes) | [../database/migration-drift.md](../database/migration-drift.md) — still open |
| B3 | Cookie `maxAge` (24 h / 30 d) independent of JWT lifetimes | ISSUE-03, still open |
| B4 | Kashier refunds/voids via API | Not implemented |
| B5 | `paymob` / `wallet` payment methods | Listed in schema, not implemented |
| B6 | No Sentry on Cloudflare Workers | Needs `@sentry/cloudflare` (new dependency; not added) |
| B7 | No source-map upload for the frontend | Needs `withSentryConfig` + auth token |
| B8 | Backend ESLint not installed; frontend lint has many pre-existing `no-explicit-any` errors | Lint not enforced |
| B9 | `dns.test.ts` needs internet (3 failures) | MongoDB-era; replace or remove |
| B10 | `npm run worker` starts nothing (module only exports the class) | Pre-existing; jobs now run in the jobs Worker |
| B11 | Access token stored in `localStorage` | Design decision pending |
| B12 | No CI pipeline | — |
| B13 | Cloudinary decommission | Separate operation after the R2 migration has been verified ([../integrations/r2.md](../integrations/r2.md) §7) |
| B14 | Hard-coded Cloudinary URLs in `frontend/src/lib/staticProducts.ts` | Replace during decommission |
| B15 | Unrelated uncommitted work in `.worktrees/security-fixes` | Review separately |
