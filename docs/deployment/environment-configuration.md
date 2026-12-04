# Environment Configuration

**Verified against code on 2026-12-01.** Source of truth: `backend/src/config/env.ts` (Zod schema, 104 variables including `GOOGLE_CLIENT_ID`), `backend/wrangler.toml` (`[vars]` for the Worker) and `process.env` / `NEXT_PUBLIC_*` references in `frontend/`.

> The previous version of this file listed `JWT_SECRET`, `ODOO_API_KEY`, `SMS_API_KEY`, `SMS_SENDER_ID`, `FRONTEND_URL` and `CORS_ORIGINS`. None of these names exist in the code. The correct names are below. The long reference in [archive/deployment-spec/Environment-Configuration.md](../archive/deployment-spec/Environment-Configuration.md) is historical (MongoDB/Redis era).

## Rules
- Never commit `.env` files or secrets. `.env*` files are git-ignored. No `.env.example` is tracked, so create your own file from this list.
- On Cloudflare Workers, secrets are set with `wrangler secret put <NAME>`; non-secret values live in `wrangler.toml` `[vars]`.
- Nothing secret may use the `NEXT_PUBLIC_` prefix. Those values ship to the browser.
- In production the backend flags the default JWT secrets and the default `DATABASE_URL` as configuration problems.

## Backend: required

| Variable | Notes |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (Neon). Secret |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | At least 32 characters. Secret |

## Backend: core runtime

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `production`, `test` |
| `PORT` | `10000` | Node entry only |
| `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN` | `24h`, `30d` | `wrangler.toml` sets `15m`, `7d`. Cookie `maxAge` is fixed at 24 h and 30 d regardless (audit ISSUE-03) |
| `BCRYPT_ROUNDS` | `10` | Allowed 8 to 15 |
| `MAX_ACTIVE_SESSIONS_PER_USER`, `SESSION_INACTIVITY_TIMEOUT` | | session limits |
| `COOKIE_DOMAIN`, `COOKIE_SECURE`, `COOKIE_SAME_SITE` | `false`, `lax` | In production the code forces `secure` and `sameSite=none` |
| `CORS_ORIGIN`, `CORS_CREDENTIALS` | `http://localhost:3000`, `true` | Comma-separated exact origins |
| `CLIENT_URL`, `CLIENT_URL_AR`, `CLIENT_URL_EN`, `SERVER_URL` | | Links in emails and redirects |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX_REQUESTS` | 900000, 1000 | Global limiter |
| `AUTH_RATE_LIMIT_WINDOW_MS`, `AUTH_RATE_LIMIT_MAX_REQUESTS` | 900000, 20 | Login, register, Google, password reset |
| `HELMET_CSP_ENABLED`, `TRUST_PROXY` | `true`, `true` | |
| `FEATURE_GUEST_CHECKOUT`, `FEATURE_REVIEWS`, `FEATURE_WISHLIST`, `FEATURE_REFERRAL` | `false`, `true`, `true`, `false` | `FEATURE_REFERRAL` has no implementation |
| `LOG_LEVEL`, `LOG_FILE_ENABLED`, `LOG_ROTATION_MAX_SIZE`, `LOG_ROTATION_MAX_FILES`, `LOG_SQL_QUERIES` | `info`, `true` | `LOG_FILE_ENABLED` must be `false` on Workers |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT` | | optional |
| `GOOGLE_CLIENT_ID` | | Google OAuth client ID(s) accepted as ID-token audience (comma-separated). Required for Google sign-in; fails closed when unset. Must match `NEXT_PUBLIC_GOOGLE_CLIENT_ID` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `EXPORT_PASSWORD`, `SEED_SECRET` | `admin@rawaqa.com` | `ADMIN_PASSWORD` (min 8) is required by `npm run seed` |
| `DATABASE_URL_TEST` | | tests |
| `IDEMPOTENCY_TTL_HOURS`, `IDEMPOTENCY_PROCESSING_TIMEOUT_MS`, `CART_GUEST_SESSION_EXPIRY_DAYS`, `CART_ITEM_MAX_QUANTITY`, `ORDER_AUTO_CANCEL_UNPAID_HOURS`, `ORDER_PENDING_ALERT_HOURS`, `HEALTH_CHECK_ENABLED`, `CACHE_ENABLED`, `CACHE_TTL_SECONDS` | | tuning values; see `env.ts` for defaults |
| `DNS_SERVERS`, `DNS_FALLBACK_ENABLED`, `DNS_FALLBACK_SERVERS`, `DNS_RESOLVER_STRATEGY` | | Node-only DNS patch (`config/dns.ts`) |

## Backend: integrations

| Group | Variables |
|---|---|
| Email (SMTP) | `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` |
| SMS | `SMS_ENABLED` (`false`), `SMS_PROVIDER` (`twilio`, `victorylink`, `vonage`, `mock`; default `mock`), `VONAGE_API_KEY`, `VONAGE_API_SECRET`, `VONAGE_FROM_NUMBER`, `SMS_TEST_NUMBER`, `SMS_MAX_RETRIES`, `SMS_RETRY_DELAY`. `TWILIO_*` variables exist in the schema but only Vonage code is implemented |
| Kashier | `KASHIER_MERCHANT_ID`, `KASHIER_PAYMENT_API_KEY`, `KASHIER_SECRET_KEY`, `KASHIER_MODE` (`test` default, or `live`), `KASHIER_SESSION_TIMEOUT_MINUTES` (30), `MAX_PAYMENT_ATTEMPTS` |
| Odoo | `ODOO_SYNC_ENABLED` (`false`), `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `ODOO_PASSWORD`, `ODOO_TIMEOUT` (30000), `ODOO_MAX_RETRIES` (3), `ODOO_RETRY_DELAY` (1000), `ODOO_SYNC_INTERVAL_HOURS` (6) |
| Cloudinary | `CLOUDINARY_ENABLED` (`false`), `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_FOLDER` (`rawaqa/products`) |
| Uploads (Node, local disk) | `UPLOAD_MAX_FILE_SIZE`, `UPLOAD_ALLOWED_TYPES`, `UPLOAD_DESTINATION` |
| Background workers | `ENABLE_WORKERS` (default `true`; `false` in `wrangler.toml`), `OUTBOX_WORKER_ENABLED`, `OUTBOX_WORKER_INTERVAL_MS` (5000), `OUTBOX_WORKER_LEASE_DURATION_MS` (60000), `OUTBOX_WORKER_MAX_ATTEMPTS` (10), `OUTBOX_WORKER_BATCH_SIZE` (10), `RECONCILIATION_ENABLED` (`false`), `RECONCILIATION_CRON` (`0 2 * * *`), `RECONCILIATION_AUTO_CORRECT_THRESHOLD_MINUTES`, `RECONCILIATION_ALERT_EMAIL` |

### Google sign-in, OTP, storage (added 2026-12-01)

| Variable | Default | Notes |
|---|---|---|
| `GOOGLE_NONCE_REQUIRED` | `true` | Require the single-use nonce for Google sign-in; `false` only during a staged rollout |
| `OTP_HASH_SECRET` | falls back to `JWT_REFRESH_SECRET` | â‰¥ 32 chars. Key for hashing OTP codes at rest. Secret |
| `STORAGE_PROVIDER` | `cloudinary` | `cloudinary` or `r2` (where new uploads go) |
| `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_PUBLIC_BASE_URL` | | R2 account, bucket, public base URL (custom domain), no trailing slash |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | | R2 API token. **Secrets, backend only** |
| `SENTRY_RELEASE` | | Optional release tag for backend Sentry events |
| `SERVER_URL` | `http://localhost:4000` in code | Public API base used for the Kashier `serverWebhook`; **must be set** |

### Jobs Worker (`wrangler.jobs.toml`)

Bindings: `JOBS_QUEUE` (producer). Vars: `JOBS_DLQ_NAME`, plus the same `DATABASE_URL`, JWT secrets, `SMTP_*`, `SMS_*`/`VONAGE_*`, `ODOO_*`, `KASHIER_SESSION_TIMEOUT_MINUTES`, `ORDER_AUTO_CANCEL_UNPAID_HOURS`, `RECONCILIATION_ENABLED` as needed.

## Frontend (`frontend/.env.local`, Vercel)

| Variable | Use |
|---|---|
| `NEXT_PUBLIC_API_URL` | Base URL of the API, ending in `/api` |
| `NEXT_PUBLIC_SITE_URL` | Canonical site URL (sitemap, metadata) |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Google sign-in |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET` | Browser direct upload (unsigned preset) while `NEXT_PUBLIC_IMAGE_STORAGE` is not `r2` |
| `NEXT_PUBLIC_IMAGE_STORAGE` | `cloudinary` (default) or `r2`: where admin image uploads go |
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `NEXT_PUBLIC_SENTRY_RELEASE` | Optional Sentry environment / release tags |
| `NEXT_PUBLIC_SENTRY_DSN` | Optional. Read by `frontend/instrumentation.ts` for server and edge init |

The variables `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` are not read by any project file (`next.config.mjs` has no `withSentryConfig`, so no source maps are uploaded), so they currently have no effect. Browser Sentry is initialised by `frontend/instrumentation-client.ts`.

## Remediation update (2026-12-03)
Configuration is now **fail-closed** (`backend/src/config/env.ts`). In production the API and jobs Workers refuse to start when:
- any variable is invalid (for example `ADMIN_PASSWORD` shorter than 8 characters), or `NODE_ENV` is invalid or unset on Workers;
- `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` are missing, the public defaults, or identical;
- `DATABASE_URL` is missing or the local default;
- Kashier keys are set but `SERVER_URL` is not a public `https` URL, `KASHIER_PAYMENT_API_KEY` is missing, `KASHIER_MODE` is unset, or the `ksk_test_`/`ksk_live_` prefix does not match the mode.

In development an invalid key is ignored (default used) and every other value is kept.

New variables:
| Variable | Default | Purpose |
|---|---|---|
| `SERVER_URL` | none (required with Kashier) | Public API base; Kashier `serverWebhook` = `${SERVER_URL}/api/webhooks/kashier` |
| `JOBS_DISPATCH_ENABLED` | `false` | Outbox dispatch switch (jobs Worker) |
| `OUTBOX_DISPATCH_NOT_BEFORE` | unset | ISO time; older outbox events are never dispatched |
| `OUTBOX_NOTIFY_MAX_AGE_HOURS` | `48` | Older customer notifications are recorded `skipped_stale`, not sent |
| `RAWAQA_SKIP_DOTENV` | unset | Test/CI only: do not load `backend/.env` |
| `NEXT_PUBLIC_IMAGE_HOSTS` (frontend) | unset | Extra https image hosts for next/image |

`JWT_ACCESS_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` must match `<n>[s|m|h|d]` (defaults `15m` / `7d`). Cookie lifetimes follow them.
