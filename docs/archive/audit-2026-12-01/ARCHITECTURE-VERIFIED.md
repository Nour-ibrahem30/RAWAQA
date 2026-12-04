# RAWAQA — Architecture (Verified Against Code)

**Audit date:** 2026-12-01 · **Branch:** `refactor/postgresql-prisma` @ `7f5812d`
Every statement below was taken from source files in the repository. Items that cannot be proven from code are marked **(unverified)**. For status per feature see [IMPLEMENTATION-STATUS.md](../../project-status/implementation-status.md); for external services see [INTEGRATION-STATUS.md](../../project-status/integration-status.md).

## 1. Technology versions (from manifests)

| Layer | Technology | Version | Source |
|---|---|---|---|
| Frontend framework | Next.js (App Router) | 15.5.26 | `frontend/package.json` |
| UI | React / React DOM | ^19 | same |
| Language | TypeScript | ^5 (frontend), ^5.3.3 (backend) | both `package.json` |
| Styling | Tailwind CSS | ^3.4.1 (+ PostCSS) | `frontend/package.json` |
| i18n | next-intl | ^4.14.7 | same |
| Frontend tests | Vitest ^5.0.2, Testing Library, Playwright ^1.63 | | same |
| Backend framework | Express | ^4.18.2 | `backend/package.json` |
| Validation | Zod ^3.22, express-validator ^7 | | same |
| ORM | Prisma Client / CLI | ^7.10.0 / 7.10.0 | same |
| DB drivers | `@prisma/adapter-neon` ^7.10, `@neondatabase/serverless` ^1.1, `pg` ^8.23 (+ `@prisma/adapter-pg`) | | same |
| Database | PostgreSQL (hosted on Neon) | server version not stated in repo | `schema.prisma`, `lib/prisma.ts` |
| Security libs | helmet ^7.1, express-rate-limit ^7.1, bcryptjs ^3, jsonwebtoken ^9, xss ^1.0.15, cookie-parser | | same |
| Uploads | multer ^2.3, cloudinary ^2.11 | | same |
| Email / SMS | nodemailer ^9.1, `@vonage/server-sdk` ^3.30 | | same |
| Jobs | node-cron ^4 (auto-cancel), `setInterval` polling (outbox) | | same |
| Export | exceljs ^4.4 | | same |
| Monitoring | winston, morgan, `@sentry/node` ^11 (backend), `@sentry/nextjs` ^11 (frontend) | | same |
| Edge runtime | Cloudflare Workers via `wrangler` ^4.42, `compatibility_date = 2026-09-01`, flags `nodejs_compat`, `new_module_registry` | | `backend/wrangler.toml` |
| Backend tests | Jest ^29.7, ts-jest, supertest | | `backend/package.json` |

Resolved versions in the lockfiles (`frontend/package-lock.json`, `backend/package-lock.json`): Next.js 15.5.26, React and React DOM 19.3.0, Tailwind CSS 3.4.19, TypeScript 5.9.3 (both), next-intl 4.14.7, Vitest 5.0.2, Express 4.22.3, Prisma and `@prisma/client` 7.10.0, `@prisma/adapter-neon` 7.10.0, helmet 7.2.0, Jest 29.7.0, Wrangler 4.135.0, Zod 3.25.76. They agree with the manifests.

Not present: Hono, Redis, BullMQ, MongoDB, Mongoose, Docker files, GitHub Actions. Older documents mention several of these; those references are historical.

## 2. Deployment topology (as configured)

```
Browser (ar/en)
   │  HTTPS
   ▼
Next.js 15 on Vercel  (frontend/vercel.json; site: rawaqa-ruby.vercel.app)
   │  fetch(NEXT_PUBLIC_API_URL, credentials: 'include')
   ▼
Cloudflare Worker  (backend/src/worker.ts, name "noisy-sun-5690")
   │  cloudflare:node httpServerHandler → node:http → Express app (src/app.ts)
   ▼
Prisma Client + @prisma/adapter-neon  (WebSocket, port 443)
   ▼
Neon PostgreSQL

Side channels:
  Browser ──unsigned preset──▶ Cloudinary (admin image upload)
  Express ──HTTPS──▶ Kashier API (payment session)      Kashier ──webhook──▶ Express
  Express ──JSON-RPC──▶ Odoo (disabled by config)
  Express ──SMTP──▶ mail server     Express ──▶ Vonage (disabled by config)
```

There are two entry points that share one Express app:

| Entry | File | Used for | Starts background workers |
|---|---|---|---|
| Worker | `backend/src/worker.ts` | production HTTP API on Cloudflare | No |
| Node | `backend/src/server.ts` | local development (`npm run dev`), any Node host | Yes, when `ENABLE_WORKERS=true` |

`backend/src/app.ts` contains all middleware and routes and has no `listen`, DNS patch or worker code. Whether a Node host currently runs workers in production is **(unverified)**; the repository contains only `render.yaml.legacy` files, which are archived.

Cloudflare Worker facts from `wrangler.toml`: `main = dist-worker/worker.mjs` (built by `npm run cf:bundle`, esbuild, `platform=node`), Prisma WASM uploaded as `CompiledWasm`, observability enabled, non-secret `[vars]` for CORS, cookies, rate limits, feature flags, Cloudinary cloud name and workers flags. Secrets (`DATABASE_URL`, JWT secrets, SMTP, Cloudinary key/secret, Sentry DSN, admin credentials) are set with `wrangler secret put` and are not in the file. There are no KV, D1, R2, Queue or cron trigger bindings.

## 3. Request lifecycle (Frontend → Response)

1. **Browser → frontend.** `src/lib/api.ts` calls `fetch(`${NEXT_PUBLIC_API_URL}${path}`, { credentials: 'include' })`. Authentication is carried by httpOnly cookies `accessToken` and `refreshToken`. On a 401 it calls `POST /auth/refresh` once and retries.
2. **Worker / Node server.** On Workers `httpServerHandler` hands the request to the in-isolate `node:http` server running Express.
3. **Middleware, in `app.ts` order:**
   1. Worker-only per-request Prisma lifecycle wrapper (line ~49)
   2. `trust proxy = 1`
   3. CORS handling against an allow-list (`PRODUCTION_ALLOWED_ORIGINS` + `CORS_ORIGIN`)
   4. Origin/Referer CSRF check on POST/PUT/PATCH/DELETE (skips health and docs; requests with no Origin and no Referer pass)
   5. `helmet` (CSP, HSTS, frame-ancestors none, referrer policy)
   6. **Webhook routes** (`/api/webhooks/kashier`, also `/api/v1/…`), mounted before body parsing so the raw body is available for signature checks
   7. `express.json` (10 MB) and `express.urlencoded`
   8. `cookie-parser`
   9. 25 s request timeout (non-upload requests)
   10. `xssSanitize` on body, query and params
   11. `morgan` request log
   12. Global rate limiter (`RATE_LIMIT_MAX_REQUESTS` per `RATE_LIMIT_WINDOW_MS`; per isolate on Workers)
   13. `/uploads` static serving (Node only)
   14. For `/api` and `/api/v1`: health endpoints, then `dbGatekeeper` (503 if `DATABASE_URL` is missing), then the routers
4. **Router.** Per-route middleware such as `authLimiter`, `authenticate`, `requireAdmin`, `validate(zodSchema)`, `featureFlag(...)`.
5. **Controller** (`src/controllers/*`) parses the request, calls a service, shapes the HTTP response.
6. **Service** (`src/services/*`) holds business rules (checkout, payment, auth, coupons, stock).
7. **Repository** (`src/repositories/*`, used by user, product, order, cart, coupon, review, wishlist, content, outbox) wraps Prisma queries. Some services call Prisma directly.
8. **Prisma → Neon → PostgreSQL.** On Workers, `lib/prisma.ts` creates a per-request client so a WebSocket is never reused across request contexts. On Node it uses a singleton.
9. **Response.** Controllers return JSON. `app.ts` ends with a Sentry error handler, a 404 handler and a global error handler that maps database connection errors to a 503-style response.

### Authentication detail
`authenticate` reads the token from the `accessToken` cookie or from `Authorization: Bearer`, verifies it with `jwt.verify`, then loads the user from the database and rejects inactive users. Refresh tokens are stored as bcrypt hashes in `refresh_sessions`; presenting a token that does not match its session revokes the session (replay detection). Roles are `customer`, `admin` and `super_admin` (enum `UserRole`).

## 4. API surface (read from `src/routes/*`)

All paths are under `/api` and `/api/v1`. "A" = `authenticate`, "Adm" = `authenticate + requireAdmin`.

| Prefix | Endpoints | Access |
|---|---|---|
| `/auth` | POST register, login, google, refresh, logout, logout-all, forgot-password, reset-password, send-phone-otp, verify-phone, send-email-verification, verify-email; GET sessions, me; PUT profile, change-password | register/login/google/forgot/reset rate-limited; `logout*`, `sessions`, `me`, `profile`, `change-password`, `send-*`, `verify-phone` need A; `refresh`, `verify-email` public |
| `/products` | GET `/`, `/featured`, `/slug/:slug`, `/sku/:sku`, `/:id`, `/:id/related`; GET `/low-stock` (Adm); POST `/`, PUT `/:id`, DELETE `/:id` (Adm); PUT `/:id/inventory` (Adm) | mixed |
| `/products/:productId/reviews` | GET, POST; plus `/reviews`, `/reviews/recent`, `/reviews/:id/helpful`, DELETE `/:id`, PUT `/:id/approve` | flag `FEATURE_REVIEWS` |
| `/categories` | GET `/`, `/active`, `/slug/:slug`, `/:id`, `/:id/products`; POST, PUT, DELETE, POST `/reorder` | writes admin |
| `/cart` | GET `/`, GET `/validate`, POST `/items`, PUT/DELETE `/items/:productId`, DELETE `/`, POST `/merge` | see `cart.routes.ts` |
| `/checkout` | POST `/`, POST `/cancel/:orderId`, POST `/confirm-delivery/:orderId` | A |
| `/orders` | GET `/my`, `/stats`, `/:id`, `/number/:orderNumber` (phone required when unauthenticated); GET `/`, `/export` (Adm); PUT `/:id/status`, `/:id/payment`, `/:id/tracking` (Adm) | mixed |
| `/payments` | POST `/create-session`, GET `/order/:orderId`, GET `/:id` | A + ownership check |
| `/webhooks` | POST `/kashier` | signature, no session |
| `/coupons` | POST `/apply`; GET `/`, `/:code`; POST, PUT, DELETE | see `coupon.routes.ts` |
| `/addresses` | GET, POST, PUT `/:id`, DELETE `/:id`, PUT `/:id/default` | A |
| `/wishlist` | GET, DELETE, POST `/:productId`, DELETE `/:productId`, POST `/:productId/toggle`, GET `/:productId/check` | flag `FEATURE_WISHLIST` |
| `/ads`, `/content`, `/settings` | public GET | public |
| `/admin` | stats, users/customers (list, detail, role, toggle-status, ban, delete), settings (GET/PUT), reconciliation-reports, export/orders; `/admin/ads`, `/admin/content`, `/admin/reviews`, `/admin/export` | Adm |
| `/upload` | POST `/direct`, POST `/products/:id/images`, DELETE and PUT for product images | Adm; Node-only (multer) |
| `/health*` | `/health`, `/health/live`, `/health/ready`, `/health/db-diagnostic` | public |

The authoritative list is the `routes/` folder. `GET /api/docs` returns a hand-written summary from `app.ts` that may lag the real routes.

## 5. Database

**What it is.** PostgreSQL is the database server that stores the data. Neon is the company that hosts PostgreSQL for RAWAQA. Prisma is a library inside the backend that turns TypeScript calls into SQL. Prisma is not a database. RAWAQA connects to Neon with the Neon serverless driver (WebSocket on port 443) because Cloudflare Workers cannot open ordinary TCP connections to PostgreSQL.

**Why PostgreSQL.** The business needs transactions and relational integrity (orders with items, stock reservation, coupons, payments). The checkout reserves stock, creates the order, consumes the coupon and records an idempotency key in one transaction. PostgreSQL also provides `pg_trgm` for fast `ILIKE` product search.

**Prisma setup.** `schema.prisma` declares two generators (`prisma-client` to `src/generated/prisma` and `clientEdge` to `src/generated/prisma-edge`). The generated folders are git-ignored and are produced by `npm run db:generate` / `npm run build`.

**Models (25 `model` blocks, table names after `@@map`):** `users`, `refresh_sessions`, `otp_tokens`, `categories`, `products`, `product_images`, `inventories`, `shipping_addresses`, `carts`, `cart_items`, `orders`, `order_items`, `coupons`, `coupon_usages`, `reviews`, `wishlists`, `idempotency_keys`, `outbox_events`, `reconciliation_reports`, `reconciliation_discrepancies`, `site_settings`, `ads`, `site_contents`, `payments`, `webhook_events`. Prisma also creates the implicit many-to-many join tables `_CouponCategories`, `_CouponProducts` and `_WishlistProducts`.

**Enums:** `UserRole`, `AuthProvider`, `ProductStatus`, `OrderStatus` (`pending`, `pending_payment`, `pending_odoo`, `confirmed`, `processing`, `shipped`, `delivered`, `cancelled`, `refunded`, `failed`), `PaymentStatus` (`pending`, `paid`, `failed`, `expired`, `voided`, `refunded`), `PaymentMethod` (`cod`, `kashier`, `paymob`, `wallet`), `CouponType`, `OtpPurpose`, `AdPlacement`.

**Indexes and constraints (from schema):** composite indexes on products (`status+featured`, `status+createdAt`, `categoryId+status`, `price+status`), orders (`userId+createdAt`, `status+createdAt`, `paymentStatus`), reviews, outbox events, payments (`orderId+status`); unique constraints on `cart_items(cartId, productId)`, `reviews(productId, userId)`, `payments(orderId, attemptNumber)`. Trigram GIN indexes on `products.nameEn`, `nameAr` and `sku` are defined in migration `20260924013133` but are **absent in the production database** (ISSUE-06).

**Migrations (3):** `20260919004733_init_postgresql`, `20260924013133_add_product_search_trgm_indexes`, `20261003000000_add_kashier_payments`. Production has drifted from them (`colors` array, `imageAlt`, missing trigram indexes); see `docs/MIGRATION-DRIFT-RECONCILIATION.md`.

**Stock model.** `inventories` holds `onHandQuantity`, `reservedQuantity`, `availableQuantity`. Reservation is a conditional update (`availableQuantity >= qty`) inside the checkout transaction. Release (cancel, expiry) and deduct (delivery) also run in transactions.

## 6. Order lifecycle (code path)

1. Customer calls `POST /checkout` with an `Idempotency-Key`, shipping data, payment method (`cod` or `kashier`) and optional coupon.
2. `checkout.service.ts` writes an idempotency record with status `started`. A repeated key with the same parameters returns the first result; different parameters are rejected.
3. Inside one `prisma.$transaction`: cart is re-read, each item reserved with `reserveStock`, order number generated (`RWQYYYYMMDDnnnn`, retried on collision), coupon limits enforced with row locks, `orders` and `order_items` created, `coupon_usages` recorded, an `outbox_events` row (`OrderCreated`) inserted, idempotency record set to completed, cart cleared.
4. Initial status is `pending` for COD and `pending_payment` for Kashier.
5. Later transitions are admin actions (`PUT /orders/:id/status`, `/payment`, `/tracking`), customer cancel (`POST /checkout/cancel/:orderId`, releases stock) or confirm delivery (deducts on-hand and reserved stock).
6. Each transition writes an outbox event. **Processing of outbox events needs the outbox worker** (email, SMS, Odoo push). The Worker does not run it.

## 7. Payment lifecycle (Kashier)

1. Checkout with `paymentMethod=kashier` returns `requiresPaymentRedirect`. The frontend calls `POST /payments/create-session` with the order id.
2. `payment.service.ts` checks that `order.userId` equals the caller, creates a `payments` row (next `attemptNumber`), and `kashier.service.ts` calls Kashier `POST {apiBaseUrl}/v3/payment/sessions`. `apiBaseUrl` depends on `KASHIER_MODE` (`test` by default). The customer is sent to the hosted checkout URL.
3. Kashier calls `POST /api/webhooks/kashier`. The controller: reads the raw body, requires `x-kashier-signature`, verifies HMAC-SHA256 with `timingSafeEqual`, parses JSON, requires `merchantOrderId`, `transactionId`, `paymentStatus`, then calls `processWebhook`.
4. `processWebhook` runs in a transaction: computes a fingerprint and ignores replays (`webhook_events`), loads the payment, checks that the amount matches within 0.01, applies an allowed state transition, updates the payment and order (`paymentStatus`, `status`), and records the webhook event.
5. If the customer abandons payment, `auto-cancel.worker.ts` (Node only) expires `pending_payment` Kashier orders after `KASHIER_SESSION_TIMEOUT_MINUTES` and releases stock. This does not run on the Worker.

**Live payments are not shown to be active.** `KASHIER_MODE` defaults to `test`, and no evidence of a live merchant configuration exists in the repository. The Kashier signature scheme has not been verified against a real webhook (ISSUE-04).

## 8. Background processing

| Job | Trigger | Needs | Status |
|---|---|---|---|
| Outbox worker | `setInterval`, default 5 s, lease-based claim, max 10 attempts | Node process with `ENABLE_WORKERS=true` and `OUTBOX_WORKER_ENABLED=true` | not run on Worker |
| Auto-cancel | `node-cron` every 30 min | Node process | not run on Worker |
| Inventory reconciliation | cron `RECONCILIATION_CRON` (default `0 2 * * *`), only if `ODOO_SYNC_ENABLED` | Node process, Odoo | disabled by config |

Scripts: `npm run worker`, `npm run reconcile`.

## 9. Frontend architecture

- **Routing.** `src/app/[locale]/…` for the storefront (`ar`, `en`) via `next-intl` and `src/middleware.ts`; `src/app/admin/…` for the dashboard outside the locale tree. `next.config.mjs` redirects `/ar/admin` and `/en/admin` to `/admin`, plus legacy paths.
- **State.** React Context: `AuthContext`, `CartContext`, `ToastContext`. No external state library.
- **API access.** One module, `src/lib/api.ts`, with typed helpers per resource and automatic token refresh.
- **Images.** `next/image` with AVIF/WebP, one-year minimum cache TTL; product images are Cloudinary URLs. Admin forms upload straight to Cloudinary.
- **Performance.** Static assets cached for a year (`next.config.mjs`, `vercel.json`), `optimizePackageImports: ['next-intl']`, font loading in `src/lib/fonts.ts`. ISR is verified for two pages only: `src/app/[locale]/page.tsx` and `src/app/[locale]/shop/page.tsx` export `revalidate = 60`; `src/app/sitemap.ts` fetches with `revalidate: 3600`. Other pages were not checked.
- **Errors.** Sentry configs exist; `TypeScript` errors fail the build, ESLint errors do not (`eslint.ignoreDuringBuilds: true`).
- **Environment (frontend).** `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SENTRY_DSN`.

## 10. Environment variables (backend)

Validated by Zod in `backend/src/config/env.ts`; the Worker `[vars]` list is in `wrangler.toml`. Main groups: `NODE_ENV`, `PORT`, `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`, `BCRYPT_ROUNDS`, `COOKIE_*`, `CORS_ORIGIN`, `CORS_CREDENTIALS`, `CLIENT_URL*`, `RATE_LIMIT_*`, `AUTH_RATE_LIMIT_*`, `SMTP_*`, `SMS_*`, `VONAGE_*`, `ODOO_*`, `ENABLE_WORKERS`, `OUTBOX_WORKER_*`, `RECONCILIATION_*`, `CLOUDINARY_*`, `KASHIER_SECRET_KEY`, `KASHIER_PAYMENT_API_KEY`, `KASHIER_MERCHANT_ID`, `KASHIER_MODE`, `KASHIER_SESSION_TIMEOUT_MINUTES`, `HELMET_CSP_ENABLED`, `TRUST_PROXY`, `SENTRY_*`, `FEATURE_*`, `LOG_*`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `EXPORT_PASSWORD`, `DNS_*`. See `docs/10-deployment/Environment-Configuration.md` for the corrected reference.
