# Integration Status (Verified)

**Audit date:** 2026-12-01 · **Branch:** `refactor/postgresql-prisma` @ `7f5812d`
Rule used here: code that exists does not mean the service is active. No external service was contacted in this audit. "Not verified" means there is no evidence either way.

| Integration | Code | Configuration in repo | Live/production proof | Overall |
|---|---|---|---|---|
| Odoo | Partial client + outbox/reconciliation hooks | Disabled (`ODOO_SYNC_ENABLED=false`) | None | **Not active. Cannot be verified without credentials** |
| Cloudflare Workers | Entry + bundler + config | Complete in `wrangler.toml` | None in repo (e2e spec exists, not run) | **Configured, not verified** |
| Cloudflare R2 | Client, upload endpoint, migration + rollback | `STORAGE_PROVIDER=cloudinary` (not switched) | None | **Implemented, not cut over; blocked on credentials** |
| Cloudinary | Browser upload + server SDK | Enabled in `wrangler.toml` (`CLOUDINARY_ENABLED=true`) | None | **Implemented, in use by design, not verified** |
| Kashier | Session, webhook, state machine | `KASHIER_MODE` defaults to `test` | None | **Test-mode code only. Live payments not shown to be active** |

---

## 1. Odoo

**What it is.** Odoo is an ERP system the client may use for inventory and order handling. RAWAQA talks to it through Odoo's JSON-RPC web API.

**Evidence of code**
- `backend/src/services/odoo.service.ts` (282 lines): `authenticate()` posts to `/web/session/authenticate`; `executeKw()` posts to `/web/dataset/call_kw`. Public methods: `getProductInventory(sku)`, `getMultipleProductsInventory(skus)`, `getAllProducts(limit)`, `createOrder(order)` (creates a `sale.order`), `updateOrderStatus(odooOrderId, status)`, `getOrder(odooOrderId)`, `testConnection()`.
- `backend/src/workers/outbox.worker.ts`: on `OrderCreated` calls `createOrder` and stores `odooOrderId` and `odooSyncedAt` on the order; on `OrderStatusChanged` calls `updateOrderStatus`. Both are guarded by `env.ODOO_SYNC_ENABLED`.
- `backend/src/workers/inventory-reconciliation.worker.ts`: reads quantities from Odoo by SKU and writes `onHandQuantity`, `availableQuantity`, `lastSyncedAt`. Returns immediately when `ODOO_SYNC_ENABLED` is false. It also writes `reconciliation_reports` rows.
- Schema: `orders.odooOrderId`, `orders.odooSyncedAt`, `orders.odooError`, `products.odooProductId`, `OrderStatus.pending_odoo`.
- Settings: `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `ODOO_PASSWORD`, `ODOO_TIMEOUT` (30000), `ODOO_MAX_RETRIES` (3), `ODOO_RETRY_DELAY` (1000), `ODOO_SYNC_ENABLED` (false), `ODOO_SYNC_INTERVAL_HOURS` (6).

**Component status**

| Component | Status |
|---|---|
| JSON-RPC client | IMPLEMENTED BUT UNTESTED |
| Order push on creation | CONFIGURED BUT NOT VERIFIED (disabled; handled by the jobs Worker when enabled) |
| Order status push | CONFIGURED BUT NOT VERIFIED |
| Inventory pull | CONFIGURED BUT NOT VERIFIED (`RECONCILIATION_ENABLED=false`, needs a Node process) |
| Product catalogue sync (Odoo → RAWAQA or the reverse) | NOT IMPLEMENTED (`getAllProducts` has no caller) |
| Customer sync | NOT IMPLEMENTED |
| Tests | NOT IMPLEMENTED (no unit or integration test mentions Odoo) |
| Run against a real Odoo instance | BLOCKED (no credentials or instance) |

**Missing / required**
- Deploy the jobs Worker (outbox and reconciliation now run there).
- Obtain Odoo URL, database name and a service account; run `odooService.testConnection()`.
- Add tests with a mocked JSON-RPC endpoint.
- Confirm Odoo model/field mapping (`sale.order`, `default_code`, `qty_available`) with the client's Odoo version. [the archived Odoo specification](../archive/integration-specs/Odoo-Integration-Specification.md) is a planning document and describes a different (adapter, queue-based) design; it is marked historical.

---

## 2. Cloudflare Workers

**What it is.** A Cloudflare Worker runs the Express API at the network edge with no server to manage.

**Evidence**
- `backend/src/worker.ts`: calls `app.listen(PORT)` inside the isolate and exports `httpServerHandler({ port })` from `cloudflare:node`.
- `backend/build-worker.mjs`: esbuild bundle to `dist-worker/worker.mjs` (`npm run cf:bundle`); `cf:dev` and `cf:deploy` run Wrangler with `--no-bundle`.
- `backend/wrangler.toml`: name `noisy-sun-5690` (documented as a preview/non-production name), `compatibility_date = 2026-09-01`, flags `nodejs_compat` and `new_module_registry`, Prisma `.wasm` as `CompiledWasm`, observability on, `[vars]` described in [../architecture/cloudflare-workers.md](../architecture/cloudflare-workers.md)
- `backend/src/lib/prisma.ts`: Neon adapter, per-request client on Workers.
- `backend/src/lib/worker-runtime.ts`: Worker detection, timer-free rate-limit store, `CF-Connecting-IP` key generator.
- `frontend/e2e/workers-staging-validation.spec.ts`: Playwright checks (health, cookies, CORS, auth guards, tracking anti-enumeration, CSP, RTL/LTR) aimed at a deployed staging Worker. Not run in this audit.

**Component status**

| Component | Status |
|---|---|
| Worker entry and bundling | CONFIGURED BUT NOT VERIFIED (type check passes; `cf:bundle` and `wrangler deploy` were not run) |
| Secrets | BLOCKED (set with `wrangler secret put`; cannot be inspected here) |
| Cron triggers | IMPLEMENTED â€” EXTERNAL VERIFICATION PENDING (`wrangler.jobs.toml`) |
| Queues | IMPLEMENTED â€” EXTERNAL VERIFICATION PENDING (`rawaqa-jobs` + DLQ; not created yet) |
| KV / D1 / Durable Objects | NOT IMPLEMENTED |
| Rate limiting | PARTIALLY IMPLEMENTED (per isolate, not global) |
| Uploads (multer) | NOT IMPLEMENTED on Workers (Node only) |
| Background workers | Run in the jobs Worker (queue consumer + cron); API Worker keeps `ENABLE_WORKERS=false` |
| Staging validation | BLOCKED (needs the staging URL and credentials) |

**Unverified production facts.** The currently deployed Worker version, the actual values of secrets, and whether `rawaqa-ruby.vercel.app` points at this Worker.

---

## 3. Cloudflare R2

> **Superseded (2026-12-01 engineering pass):** R2 storage and migration tooling are now implemented and unit-tested but not cut over. Current status and procedure: [../integrations/r2.md](../integrations/r2.md). The section below records the state before that pass.

**What it is.** R2 is Cloudflare's object storage (S3-compatible). It was proposed as the Worker-compatible replacement for local-disk uploads.

**Evidence**
- `git grep` over `backend/src`, `frontend/src`, `backend/wrangler.toml` and `backend/package.json` finds **no** R2 binding, bucket name, endpoint or S3 client call. The only mentions are comments: `app.ts` ("Upload storage moves to R2 in a …"), `upload.middleware.ts` ("deferred R2 adapter"), `worker.ts` ("deferred R2 adapter"), `worker-env.d.ts` (generic binding comment).
- The root `package.json` lists `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`. No source file imports them. They are installed dependencies, not an implementation.
- [the archived Workers migration plan](../archive/database/cloudflare-workers-migration.md) §7 describes R2 as a planned later phase.

**Status: NOT IMPLEMENTED.** No R2 code, binding, credentials or test exists. R2 is **not** operational and has **not** replaced Cloudinary. No R2 migration was started in this task.

---

## 4. Cloudinary

**What it is.** Cloudinary stores and serves product images through a CDN and can resize and compress them on the fly.

**Evidence of actual use**
- **Browser → Cloudinary (primary admin path).** `frontend/src/app/admin/products/ProductForm.tsx` and `frontend/src/app/admin/categories/page.tsx` post files directly to `https://api.cloudinary.com/v1_1/{NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME}/image/upload` with `NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET` (an unsigned preset). The resulting URLs are then saved through the normal product and category APIs. This path bypasses the backend and works with Workers.
- **Server SDK.** `backend/src/middleware/upload.middleware.ts` configures `cloudinary.v2` when `CLOUDINARY_ENABLED=true` and the three credentials exist (otherwise falls back to local disk with an error log). Uploads use `upload_stream` with `quality: auto:good` and `fetch_format: auto`; `deleteFromCloudinary(publicId)` calls `uploader.destroy`. Used by `controllers/upload.controller.ts` for `POST /upload/direct` and `POST /upload/products/:id/images`, `DELETE /upload/products/:id/images/:imageIndex`, and by `ad.controller.ts`. Multer is not Worker-compatible, so these server routes run only on a Node host.
- **Database references.** `product_images.url` and `product_images.publicId`, `ads.imageUrl` and `ads.publicId`, `categories.image`. `publicId` is nullable, so images added through the browser path may have no `publicId` and cannot be deleted from Cloudinary by the server. This is **(unverified)** and worth checking.
- **Rendering.** `next.config.mjs` allows any `https` host for `next/image`; `app/layout.tsx` preconnects to `res.cloudinary.com`; `lib/utils.ts` resolves image URLs.
- **Worker config.** `wrangler.toml` sets `CLOUDINARY_ENABLED=true`, `CLOUDINARY_FOLDER=rawaqa/products`, `CLOUDINARY_CLOUD_NAME` (public). `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` are expected as Worker secrets.

| Component | Status |
|---|---|
| Browser direct upload (unsigned preset) | IMPLEMENTED BUT UNTESTED |
| Server upload / delete SDK | IMPLEMENTED BUT UNTESTED (Node-only) |
| Image delivery URLs | IMPLEMENTED |
| Image transformations on the frontend | NOT IMPLEMENTED (no URL transformation helper; only upload-time `auto` quality/format on the server path) |
| Credentials and preset validity | BLOCKED |

**Security note.** An unsigned upload preset lets anyone who knows the cloud name and preset upload to the account. Restrict the preset (allowed formats, folder, size, rate) in the Cloudinary console. The preset name is exposed in the browser bundle by design.

---

## 5. Kashier

**What it is.** Kashier is an Egyptian online payment gateway. RAWAQA creates a hosted payment session and learns the result through a webhook.

**Evidence**
- `backend/src/services/kashier.service.ts` (295 lines): config from `KASHIER_MODE`, `KASHIER_MERCHANT_ID`, `KASHIER_PAYMENT_API_KEY`, `KASHIER_SECRET_KEY`; `createPaymentSession` → `POST /v3/payment/sessions` (test base `https://test-api.kashier.io`); `buildPaymentUrl` → `https://test-checkout.kashier.io/?sessionId=…` in test mode (live host `https://checkout.kashier.io`); `verifyWebhookSignature` (HMAC-SHA256, constant-time compare); `computeWebhookFingerprint`; `KashierApiError`.
- `backend/src/controllers/webhook.controller.ts` and `routes/webhook.routes.ts`: raw body, `x-kashier-signature`, 400/401 on bad input, delegates to `processWebhook`.
- `backend/src/services/payment.service.ts` (636 lines): attempt creation with ownership check, session creation, webhook processing with idempotency and amount check, `getPaymentById` and `getPaymentsByOrderId` with ownership scoping.
- Schema and migration `20261003000000_add_kashier_payments`: `payments`, `webhook_events`, `PaymentStatus`, order payment fields.
- Frontend: `[locale]/checkout/page.tsx`, `checkout/success`, `checkout/failure`, `lib/api.ts`, `lib/types.ts`.
- CSP allows `https://api.kashier.io` in `app.ts`.
- Tests: `payment-authorization.test.ts` (3 tests, passing) covers order-owner scoping of payment queries only.

| Component | Status |
|---|---|
| Session initialization | IMPLEMENTED BUT UNTESTED |
| Payment status read | IMPLEMENTED (ownership scoping tested) |
| Webhook endpoint and signature check | IMPLEMENTED AND TESTED against Kashier's documented example; real webhook not observed |
| Webhook idempotency and amount validation | IMPLEMENTED BUT UNTESTED |
| Order ownership | IMPLEMENTED (partially tested) |
| Expiry of unpaid orders | CONFIGURED BUT NOT VERIFIED (needs Node worker) |
| Test-mode configuration | CONFIGURED BUT NOT VERIFIED (credentials not inspectable) |
| **Live payment activation** | **NOT SHOWN.** `KASHIER_MODE` defaults to `test`. No evidence that a live merchant is configured. Treat all online payments as test mode until the client confirms activation and a live test transaction succeeds |
| Refunds / voids | NOT IMPLEMENTED (statuses `refunded` and `voided` exist; no API call to Kashier for refunds was found) |

**Required before going live.** Confirm the webhook signature rules and header with Kashier; test the full flow in test mode (success, failure, duplicate webhook, wrong amount); configure live keys as Worker secrets; set `KASHIER_MODE=live`; add integration tests; make sure expiry of unpaid orders runs somewhere.

---

## 6. Other external services (brief)

| Service | Status | Notes |
|---|---|---|
| Email (SMTP, nodemailer) | CONFIGURED BUT NOT VERIFIED | Needs `SMTP_*` secrets. Order emails go through the outbox worker |
| SMS (Vonage) | CONFIGURED BUT NOT VERIFIED | `SMS_ENABLED=false`, `SMS_PROVIDER=mock`. The env enum also lists `twilio` and `victorylink`, but only Vonage code exists |
| Google OAuth | IMPLEMENTED AND TESTED (Google mocked) | ID-token verification against Google JWKS, single-use nonce bound to the browser, replay rejected; needs `GOOGLE_CLIENT_ID`; not run against real Google. See [../security/google-signin-remediation.md](../security/google-signin-remediation.md) |
| Sentry | IMPLEMENTED â€” EXTERNAL VERIFICATION PENDING | Backend (Node) uses `expressErrorHandler`; browser via `instrumentation-client.ts`; data collection minimised. No DSN configured, no test event sent |
| Neon | CONFIGURED BUT NOT VERIFIED | Connection string is a secret; not inspected |
| Vercel | CONFIGURED BUT NOT VERIFIED | `frontend/vercel.json` |
