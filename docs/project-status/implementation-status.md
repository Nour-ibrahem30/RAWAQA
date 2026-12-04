# Implementation Status (Verified)

**Audit date:** 2026-12-01
**Branch / commit audited:** `refactor/postgresql-prisma` @ `7f5812df2775e21040565719af9003465323b650` (identical to `origin/refactor/postgresql-prisma`) plus uncommitted working-tree changes: the documentation rebuild and the Google sign-in fix (ISSUE-01)
**Method:** Source files, `package.json`, `backend/wrangler.toml`, `backend/prisma/schema.prisma`, migrations and executed tests were read directly. Nothing was deployed, and no live service (Neon, Kashier, Odoo, Cloudinary, Vonage, SMTP, Cloudflare) was contacted. "Verified" below means verified in code and in tests that were actually run, never verified in production.

## 1. Status vocabulary

| Status | Meaning |
|---|---|
| IMPLEMENTED | Code exists and there is test or static evidence in this audit |
| IMPLEMENTED BUT UNTESTED | Code exists; no automated test covers it |
| PARTIALLY IMPLEMENTED | Some required behavior is missing |
| CONFIGURED BUT NOT VERIFIED | Configuration exists; runtime behavior was not observed |
| NOT IMPLEMENTED | No code exists |
| BLOCKED | Needs credentials or external access to verify |
| DEPRECATED | Replaced or no longer used |

## 0. Update (2026-12-01, engineering pass)

Implemented in the working tree (uncommitted): Google nonce/replay protection, background jobs on Cloudflare Queues + Cron, OrderPaid processing, Kashier signature fix, OTP hardening, R2 storage + migration tooling, Sentry fixes, rate limits. Backend tests: **225 of 228 pass** (3 pre-existing DNS network tests fail). Rows and issues below were updated accordingly; see [remaining-work.md](remaining-work.md) for external steps.

## 2. Test evidence that was actually executed

| Suite | Command | Result |
|---|---|---|
| Backend type check | `npx tsc --noEmit` in `backend/` | Pass |
| Frontend type check | `npx tsc --noEmit` in `frontend/` | Pass |
| Backend unit tests | `npx jest --runInBand --selectProjects unit` in `backend/` | 4 suites pass, 1 suite fails. **88 of 91 tests pass.** The 3 failures are all in `dns.test.ts`; see ISSUE-05 |
| Frontend unit tests | `npx vitest run` in `frontend/` | 2 files, 14 tests, all pass |
| Frontend e2e (Playwright) | not run | `frontend/e2e/workers-staging-validation.spec.ts` targets a deployed staging Worker |
| Backend integration tests | none exist | `jest.config.ts` declares an `integration` project, but `src/__tests__/integration/` does not exist |

What the passing backend tests really prove:
- `concurrency.test.ts` (28 tests) exercises in-memory re-implementations of the stock, coupon, order-number and idempotency logic. It does **not** run against PostgreSQL or call the real `checkout.service.ts`. It documents the intended invariants but is not proof that the SQL behaves that way.
- `payment-authorization.test.ts` (3 tests) mocks Prisma and asserts that `getPaymentsByOrderId` adds an owner filter for customers and none for admins. This is real evidence for payment ownership scoping at the query level.
- `utils.test.ts` tests small pure helpers.
- `google-auth.test.ts` (39 tests) signs tokens with a locally generated RSA key and mocks Google's key endpoint and the user repository. It is real evidence for Google ID-token verification and the sign-in decisions (ISSUE-01). It has not been run against real Google.

## 3. Feature matrix

Paths are relative to the repository root. "Docs" lists where the feature is described after this audit.

### 3.1 Platform and infrastructure

| Feature | Implementation | Status | Existing tests | Missing / caveats | Docs | Required action |
|---|---|---|---|---|---|---|
| Express app (runtime-agnostic) | `backend/src/app.ts` | IMPLEMENTED | `tsc` only | none | [architecture overview](../architecture/overview.md) | none |
| Node entry (local/Render-style host) | `backend/src/server.ts` (listens on `PORT`, default 10000; starts background workers when `ENABLE_WORKERS=true`) | IMPLEMENTED BUT UNTESTED | none | no evidence of any live Node host | [architecture overview](../architecture/overview.md) | confirm whether any Node host exists |
| Cloudflare Worker entry | `backend/src/worker.ts`, `backend/build-worker.mjs`, `backend/wrangler.toml` (Worker name `noisy-sun-5690`) | CONFIGURED BUT NOT VERIFIED | `frontend/e2e/workers-staging-validation.spec.ts` (not run here) | live deployment state unknown | [integration-status.md](integration-status.md) | run e2e against staging |
| Prisma 7.10 + Neon adapter | `backend/src/lib/prisma.ts`, `backend/prisma/schema.prisma` | IMPLEMENTED | `tsc` only | no DB-backed tests | [architecture overview](../architecture/overview.md) | add integration tests |
| Migrations | `backend/prisma/migrations/` (3) | PARTIALLY IMPLEMENTED | none | history does not fully match production (see ISSUE-06) | [migration-drift.md](../database/migration-drift.md) | reconcile |
| Seeding | `backend/prisma/seed.ts`, `seed-load-test-users.ts` (`npm run seed`) | IMPLEMENTED BUT UNTESTED | none | none | [production-deployment.md](../deployment/production-deployment.md) | none |
| Health endpoints | `backend/src/app.ts` (`/health`, `/health/live`, `/health/ready`, `/health/db-diagnostic`, also under `/api` and `/api/v1`) | IMPLEMENTED BUT UNTESTED | e2e 4.1 (not run) | none | [architecture overview](../architecture/overview.md) | none |
| Logging | `backend/src/config/logger.ts` (winston; file rotation off on Workers) | IMPLEMENTED | none | none | [architecture overview](../architecture/overview.md) | none |
| Error monitoring (Sentry) | `backend/src/config/sentry.ts` (Node only, `expressErrorHandler` for v11), `frontend/sentry.*.config.ts`, `frontend/instrumentation.ts`, `frontend/instrumentation-client.ts` | IMPLEMENTED â€” EXTERNAL VERIFICATION PENDING | type check + build | no DSN in repo; no source maps; not on Workers | INTEGRATION-STATUS | set DSN, trigger a test error |
| CI/CD pipeline | none (`.github/` has no tracked files) | NOT IMPLEMENTED | n/a | no automated build/test on push | — | decide whether to add |

### 3.2 Backend API modules

Routes are mounted under both `/api` and `/api/v1` (`app.ts`).

| Feature | Implementation | Status | Tests | Missing / caveats | Required action |
|---|---|---|---|---|---|
| Registration, login, logout, refresh rotation, sessions | `routes/auth.routes.ts`, `controllers/auth.controller.ts`, `services/auth.service.ts`, `utils/jwt.ts` | IMPLEMENTED BUT UNTESTED | none | refresh-token reuse detection exists in code | add tests |
| Google sign-in | `POST /auth/google/nonce` + `POST /auth/google` → `auth.service.ts: googleAuth`, `lib/google-id-token.ts`, `services/auth-challenge.service.ts` | IMPLEMENTED AND TESTED (Google mocked) | `google-auth.test.ts` (62), `auth-challenge.test.ts` (8) | real Google sign-in unverified; needs `GOOGLE_CLIENT_ID` | configure staging client, test Chrome + Safari |
| Email verification, password reset, OTP | `auth.service.ts`, `services/email.service.ts` | IMPLEMENTED BUT UNTESTED | none | needs SMTP secrets | verify with real SMTP |
| Phone OTP | `POST /auth/send-phone-otp`, `/verify-phone`, `services/sms.service.ts` | CONFIGURED BUT NOT VERIFIED | none | `SMS_ENABLED=false`, `SMS_PROVIDER=mock` in `wrangler.toml`; only Vonage has code | BLOCKED on Vonage credentials |
| Products (list, detail, slug, sku, featured, related, low-stock, admin CRUD, inventory adjust) | `routes/product.routes.ts`, `services/product.service.ts`, `repositories/product.repository.ts` | IMPLEMENTED BUT UNTESTED | indirect | search uses `pg_trgm` indexes defined in a migration that production does not have (ISSUE-06) | apply index migration |
| Categories | `routes/category.routes.ts` | IMPLEMENTED BUT UNTESTED | none | none | none |
| Cart (server-side, merge guest cart, validate) | `routes/cart.routes.ts`, `services/cart.service.ts` | IMPLEMENTED BUT UNTESTED | none | none | none |
| Checkout (atomic stock reservation, idempotency key, coupon consume, order number) | `services/checkout.service.ts` (single `prisma.$transaction`) | IMPLEMENTED BUT UNTESTED | simulated logic only (`concurrency.test.ts`) | no DB-backed concurrency test | add integration test |
| Orders (my orders, by id, by number with phone for guests, admin list/status/payment/tracking, export) | `routes/order.routes.ts`, `services/order.service.ts` | IMPLEMENTED BUT UNTESTED | none | none | none |
| Order cancel / confirm delivery | `POST /checkout/cancel/:orderId`, `/confirm-delivery/:orderId` | IMPLEMENTED BUT UNTESTED | none | none | none |
| Coupons | `routes/coupon.routes.ts`, `services/coupon.service.ts` | IMPLEMENTED BUT UNTESTED | simulated logic | none | none |
| Reviews | `routes/review.routes.ts`, `services/review.service.ts` (feature flag `FEATURE_REVIEWS`) | IMPLEMENTED BUT UNTESTED | none | none | none |
| Wishlist | `routes/wishlist.routes.ts` (feature flag `FEATURE_WISHLIST`) | IMPLEMENTED | `frontend/src/__tests__/components/WishlistButton.test.tsx` | backend untested | none |
| Shipping addresses | `routes/shipping-address.routes.ts` | IMPLEMENTED BUT UNTESTED | none | none | none |
| Ads, site content (CMS), site settings | `routes/ad.routes.ts`, `content.routes.ts`, `GET /settings`, admin `PUT /admin/settings` | IMPLEMENTED BUT UNTESTED | none | none | none |
| Admin users/customers, stats, reconciliation reports | `routes/admin.routes.ts` (router-level `authenticate` + `requireAdmin`; `requireSuperAdmin` imported) | IMPLEMENTED BUT UNTESTED | e2e 8.x (not run) | none | none |
| Excel export | `routes/export.routes.ts`, `controllers/export.controller.ts` (ExcelJS) | IMPLEMENTED BUT UNTESTED | none | `EXPORT_PASSWORD` exists in env schema; use not re-verified | review |
| Guest checkout | feature flag `FEATURE_GUEST_CHECKOUT` (`false` in `wrangler.toml`) | CONFIGURED BUT NOT VERIFIED | none | disabled in production config | none |
| Referral | flag `FEATURE_REFERRAL` | NOT IMPLEMENTED | none | only the flag exists; no code found | remove flag or implement |

### 3.3 Security controls (implementation evidence)

| Control | Where | Status | Evidence | Gap |
|---|---|---|---|---|
| JWT access/refresh, httpOnly cookies | `utils/jwt.ts`, `controllers/auth.controller.ts` (`httpOnly`, `secure` in prod, `sameSite=none` in prod) | IMPLEMENTED BUT UNTESTED | code | cookie lifetime (24h / 30d) is hard-coded and does not follow `JWT_*_EXPIRES_IN` (ISSUE-03) |
| Token read from cookie or `Authorization: Bearer` | `middleware/auth.middleware.ts` | IMPLEMENTED | code | none |
| Active-user check on every request | `authenticate` loads user and rejects `!isActive` | IMPLEMENTED | code | none |
| Role checks | `requireRole`, `requireAdmin`, `requireSuperAdmin`, `requireOwnership` | IMPLEMENTED | code | none |
| Payment order ownership (IDOR) | `services/payment.service.ts` (`createPaymentAttempt`, `getPaymentById`, `getPaymentsByOrderId`) | IMPLEMENTED | `payment-authorization.test.ts` (passing) | the `getPaymentById` branch and the admin override of `createPaymentAttempt` are not covered by tests |
| Order tracking anti-enumeration | `GET /orders/number/:orderNumber` requires phone for unauthenticated callers | IMPLEMENTED BUT UNTESTED | e2e 6.x (not run) | none |
| Rate limiting | global limiter in `app.ts`; `authLimiter` on register, login, google/nonce, google, refresh, forgot/reset password, send-phone-otp, verify-phone, change-password, send-email-verification, verify-email | IMPLEMENTED | code | per-isolate on Workers, not global |
| CORS allow-list | `app.ts` (`PRODUCTION_ALLOWED_ORIGINS` + `CORS_ORIGIN`) | IMPLEMENTED | code | hostname-contains fallback for configured origins is loose |
| CSRF defense | Origin/Referer validation for POST/PUT/PATCH/DELETE in `app.ts` | IMPLEMENTED | code | requests with neither Origin nor Referer are allowed (intended for non-browser clients). There are no CSRF tokens |
| Security headers | `helmet` with CSP (`HELMET_CSP_ENABLED=true` in `wrangler.toml`), HSTS, frameAncestors none | IMPLEMENTED | code | none |
| Input validation | Zod (`middleware/validation.ts`), `express-validator` in some modules | IMPLEMENTED | code | not every route uses a schema |
| XSS sanitisation | `middleware/xss.middleware.ts` (`xss` library on body, query, params) | IMPLEMENTED | code | none |
| Password hashing | `bcryptjs`, `BCRYPT_ROUNDS` (default 10, allowed 8–15) | IMPLEMENTED | code | none |
| OTP and reset tokens stored hashed | SHA-256 in `auth.service.ts`, max 5 OTP attempts | IMPLEMENTED | code | none |
| Secrets management | `wrangler secret put` (documented in `wrangler.toml`); `.env*` ignored by git | IMPLEMENTED | `git status --ignored` | `env.ts` supplies default JWT secrets for non-production; in production the check lists them as problems (see `config/env.ts`) |
| Webhook signature verification | `services/kashier.service.ts: verifyKashierWebhookSignature` (Kashier's documented scheme, Payment API Key, constant-time, required fields signed) | IMPLEMENTED AND TESTED (Kashier's published vector) | `kashier-webhook.test.ts` | no real Kashier webhook observed |
| Database access control | server-side only; Prisma on server; no client DB access | IMPLEMENTED | architecture | `/health/db-diagnostic` is public (content not audited; review) |

### 3.4 Payments (Kashier)

| Component | Implementation | Status | Tests | Gap |
|---|---|---|---|---|
| Payment methods accepted at checkout | `controllers/checkout.controller.ts` accepts `cod`, `kashier` | IMPLEMENTED | none | Zod schema and Prisma enum also list `paymob` and `wallet`. No code implements them |
| COD flow | order starts `pending` | IMPLEMENTED BUT UNTESTED | none | none |
| Kashier session creation | `kashier.service.ts: createPaymentSession` → `POST {base}/v3/payment/sessions` | IMPLEMENTED BUT UNTESTED | none | not exercised against Kashier from this audit |
| Payment attempts and records | `Payment` model (`@@unique([orderId, attemptNumber])`), `payment.service.ts` | IMPLEMENTED BUT UNTESTED | partial (authorization) | none |
| Webhook endpoint | `POST /api/webhooks/kashier` (and `/api/v1/…`), mounted before `express.json` with raw body | IMPLEMENTED BUT UNTESTED | none | header name `x-kashier-signature` and signing input need confirmation with Kashier docs |
| Webhook idempotency | `WebhookEvent` fingerprint upsert inside a transaction | IMPLEMENTED BUT UNTESTED | none | none |
| Amount check | rejects webhook when amount differs by more than 0.01 | IMPLEMENTED BUT UNTESTED | none | none |
| Expiry of unpaid orders | `jobs/order-expiry.job.ts` (cron `*/30 * * * *` in the jobs Worker; node-cron on Node) | IMPLEMENTED â€” EXTERNAL VERIFICATION PENDING | `jobs.test.ts` (routing) | not deployed |
| Test vs live | `KASHIER_MODE` (`test` default); test base `https://test-api.kashier.io`, live base per code | CONFIGURED BUT NOT VERIFIED | none | **No evidence of live activation.** Treat all payments as test mode |
| Frontend payment pages | `frontend/src/app/[locale]/checkout/{page,success,failure}` | IMPLEMENTED BUT UNTESTED | none | none |
| Paymob / wallet | schema enum values only | NOT IMPLEMENTED | none | none |

### 3.5 Integrations (summary; details in [integration-status.md](integration-status.md).md)

| Integration | Component | Status |
|---|---|---|
| Odoo | JSON-RPC client (`services/odoo.service.ts`) | IMPLEMENTED BUT UNTESTED |
| Odoo | Push new order to Odoo (outbox `OrderCreated`) | CONFIGURED BUT NOT VERIFIED (`ODOO_SYNC_ENABLED=false`) |
| Odoo | Push order status change | CONFIGURED BUT NOT VERIFIED |
| Odoo | Inventory pull (reconciliation worker) | CONFIGURED BUT NOT VERIFIED (`RECONCILIATION_ENABLED=false`) |
| Odoo | Product catalogue sync | NOT IMPLEMENTED (`getAllProducts` exists but nothing calls it; only an `odooProductId` field is stored) |
| Odoo | Any run against a real Odoo | BLOCKED (credentials) |
| Cloudflare Workers | Worker entry and bundle | CONFIGURED BUT NOT VERIFIED |
| Cloudflare Workers | Cron triggers / Queues | IMPLEMENTED â€” EXTERNAL VERIFICATION PENDING (`wrangler.jobs.toml`, `src/jobs-worker.ts`; dry-run passes; queues not created) |
| Cloudflare R2 | Storage, upload, migration, rollback | IMPLEMENTED â€” BLOCKED ON CREDENTIALS (unit-tested; no bucket; not cut over) |
| Cloudinary | Direct unsigned browser upload (admin product and category forms) | IMPLEMENTED BUT UNTESTED |
| Cloudinary | Server upload/delete (`upload.middleware.ts`, `upload.controller.ts`) | IMPLEMENTED BUT UNTESTED; not Worker-ready |
| Email (SMTP via nodemailer) | `email.service.ts` | CONFIGURED BUT NOT VERIFIED |
| SMS (Vonage) | `sms.service.ts` | CONFIGURED BUT NOT VERIFIED (mock mode) |

### 3.6 Background processing

| Job | Implementation | Status | Gap |
|---|---|---|---|
| Outbox processing (order/payment emails, SMS, Odoo push) | `src/jobs/*` (Queues consumer, DLQ, idempotent side effects); Node fallback `workers/outbox.worker.ts` | IMPLEMENTED â€” EXTERNAL VERIFICATION PENDING | `jobs.test.ts` (32) | not deployed |
| Auto-cancel worker | `workers/auto-cancel.worker.ts` | CONFIGURED BUT NOT VERIFIED | same |
| Inventory reconciliation | `workers/inventory-reconciliation.worker.ts` | CONFIGURED BUT NOT VERIFIED | same, plus needs Odoo |
| Where do workers run? | `npm run worker`, `npm run reconcile`, or `server.ts` with `ENABLE_WORKERS=true` | BLOCKED | No evidence in the repository of a host currently running them |

### 3.7 Frontend

| Feature | Implementation | Status | Tests |
|---|---|---|---|
| Next.js 15.5.26 App Router, React 19, TypeScript 5, Tailwind 3.4 | `frontend/package.json` | IMPLEMENTED | `tsc` pass |
| Localisation (ar/en, RTL/LTR) | `next-intl` 4, `src/i18n`, `src/middleware.ts`, `src/app/[locale]/` | IMPLEMENTED | `utils.test.ts` |
| Storefront pages | home, shop, product, cart, checkout (+success/failure), order-confirmation, track, wishlist, account (+orders), login, register, forgot/reset password, verify email/phone | IMPLEMENTED BUT UNTESTED | none |
| Admin dashboard | `src/app/admin/*` (products, orders + invoice, categories, coupons, ads, content, reviews, customers, settings). Not locale-prefixed; `/ar/admin` and `/en/admin` redirect to `/admin` | IMPLEMENTED BUT UNTESTED | none |
| Authorization in the UI | `context/AuthContext.tsx`; admin layout | IMPLEMENTED BUT UNTESTED | none. The real enforcement is on the API |
| State management | React Context (`AuthContext`, `CartContext`, `ToastContext`); no Redux/Zustand | IMPLEMENTED | none |
| API client | `src/lib/api.ts` (`credentials: 'include'`, automatic `/auth/refresh` retry) | IMPLEMENTED | none |
| Image handling | `next/image` (17 files), AVIF/WebP, remote pattern `https://**`; Cloudinary direct upload | IMPLEMENTED | none |
| Sentry | `sentry.client/server/edge.config.ts` | CONFIGURED BUT NOT VERIFIED | none |
| Build | `next.config.mjs`: `typescript.ignoreBuildErrors=false`, `eslint.ignoreDuringBuilds=true` | IMPLEMENTED | `next build` was not run in this audit |

## 4. Documentation drift

The list of documentation claims that were wrong and how they were resolved is kept with the historical material in [../archive/audit-2026-12-01/DOCUMENTATION-DRIFT-REPORT.md](../archive/audit-2026-12-01/DOCUMENTATION-DRIFT-REPORT.md).

## 5. Issues found in the implementation (not fixed in this task)

| ID | Severity | Issue | Location |
|---|---|---|---|
| ISSUE-01 | **Fixed (uncommitted); real Google unverified** | Unverified Google data was accepted (`jwt.decode` fallback, no audience check). Now: cryptographic ID-token verification (signature, issuer, audience = `GOOGLE_CLIENT_ID`, expiry, `email_verified === true`), single-use nonce bound to the browser (replay and login-CSRF protection), no fallbacks, fail closed; dead `decodeToken` removed. 70 tests pass. Candidate commit `6918219` was not used. Details: [../security/google-signin-remediation.md](../security/google-signin-remediation.md) | `lib/google-id-token.ts`, `services/auth-challenge.service.ts`, `services/auth.service.ts` |
| ISSUE-02 | Implemented, deployment pending | Background processing now runs in a dedicated jobs Worker (Cloudflare Queues + DLQ + Cron) fed by the transactional outbox. Needs queue creation and deploy | `wrangler.jobs.toml`, `src/jobs-worker.ts`, `src/jobs/*` |
| ISSUE-03 | Medium | Cookie `maxAge` is hard-coded to 24h (access) and 30d (refresh) while JWT lifetimes come from `JWT_*_EXPIRES_IN` (`15m` / `7d` in `wrangler.toml`; `24h` / `30d` defaults in `env.ts`). Documentation quoted 15m/7d | `auth.controller.ts`, `config/env.ts`, `wrangler.toml` |
| ISSUE-04 | Fixed (code); real webhook pending | Previous verification used the wrong key (Secret Key) and payload (raw body); now follows Kashier's documentation and reproduces Kashier's published digest. Currency check added; duplicates answered 409 | `kashier.service.ts`, `webhook.controller.ts`, `payment.service.ts` |
| ISSUE-05 | Low | `dns.test.ts` tests a MongoDB-era DNS module against real Atlas hostnames. It needs internet and fails offline (3 failures, about 60 s). `config/dns.ts` is imported only by `server.ts` | `backend/src/__tests__/unit/dns.test.ts`, `config/dns.ts` |
| ISSUE-06 | High (deployments) | Migration history differs from production: `products.colors`, `categories.imageAlt` and the `pg_trgm` indexes. A fresh database built from migrations will not match | [migration-drift.md](../database/migration-drift.md) |
| ISSUE-07 | Low | Checkout Zod schema and Prisma enum accept `paymob` and `wallet` but only `cod`/`kashier` are handled by the controller | `middleware/validation.ts`, `schema.prisma` |
| ISSUE-08 | Low | `.env.example` files are git-ignored, so new developers have no tracked template | `.gitignore` |
| ISSUE-09 | Low | Root `package.json` carries `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@neon/config`, `@neon/env`. No application source imports them | `package.json` |
| ISSUE-10 | Withdrawn | An early read suggested broken character encoding in several documents. A byte-level scan found no double-encoded text in any tracked Markdown file; the garbled characters only appeared in a Windows PowerShell console that decoded UTF-8 as ANSI. No action needed | none |
| ISSUE-11 | Fixed | `authLimiter` applied to all auth, OTP and verification routes | `routes/auth.routes.ts` |
| ISSUE-13 | Fixed (code); delivery unverified | Browser Sentry now loaded by `instrumentation-client.ts`; backend error handler used the removed `Handlers` API (never reported errors) and now uses `expressErrorHandler`; v11 default `dataCollection` (bodies, cookies, stack variables) disabled | `frontend/instrumentation-client.ts`, `backend/src/config/sentry.ts` |
| ISSUE-14 | Fixed | `OrderPaid` is handled (payment email/SMS, idempotent, re-checks the database) | `src/jobs/outbox-handlers.ts` |
| ISSUE-15 | Fixed | OTP from `crypto.getRandomValues`, keyed hash, constant-time compare, atomic single use, resend cooldown | `lib/otp.ts`, `auth.service.ts` |
| ISSUE-16 | Low | `createPaymentAttempt` does not check that the order's own payment method is `kashier`; the review router's `DELETE /products/:id` is shadowed by the product router | `payment.service.ts`, `routes/review.routes.ts` |
| ISSUE-12 | Resolved | The `ai/*.md` files were identical 141-byte "Status: Draft ... TBD" placeholders with no references; they were deleted in the documentation rebuild (recoverable from git history) | none |
