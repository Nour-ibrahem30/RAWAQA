# Backend Architecture

Location: `backend/`. Language: TypeScript (strict). Framework: Express 4. Entry points: `src/worker.ts` (Cloudflare Worker) and `src/server.ts` (Node). Shared app: `src/app.ts`.

## 1. Layers

```
routes/        URL → middleware chain → controller        (17 route files)
controllers/   parse request, call service, build HTTP response
services/      business rules (checkout, payment, auth, coupons, stock, Odoo, SMS, email)
repositories/  Prisma queries (user, product, order, cart, coupon, review, wishlist, content, outbox)
lib/           prisma.ts, worker-runtime.ts, google-id-token.ts
middleware/    auth, validation (Zod), xss, upload, feature flags
config/        env.ts (Zod-validated environment), logger.ts, sentry.ts, dns.ts (Node only)
workers/       outbox, auto-cancel, inventory-reconciliation (Node only)
utils/         jwt.ts
```

Repositories exist for most areas, but several services (checkout, payment, order) call Prisma directly inside transactions. There is no dependency-injection container.

## 2. Middleware order (`src/app.ts`)

1. Worker-only wrapper that gives each request its own Prisma lifecycle.
2. `trust proxy = 1`.
3. CORS: exact-origin allow-list (`PRODUCTION_ALLOWED_ORIGINS` plus `CORS_ORIGIN`). No wildcard for credentialed requests; requests without an `Origin` header are answered with `*`.
4. CSRF defence: for POST, PUT, PATCH, DELETE, an `Origin` (or else `Referer`) that is not allowed gets 403. Requests with neither header pass (non-browser clients). There are no CSRF tokens.
5. `helmet` with a custom Content-Security-Policy (`HELMET_CSP_ENABLED`), HSTS, `frame-ancestors 'none'`, `strict-origin-when-cross-origin` referrer policy.
6. Webhook routes (`/api/webhooks`, `/api/v1/webhooks`) with `express.raw`, before body parsing.
7. `express.json` (10 MB), `express.urlencoded`, `cookie-parser`.
8. Request timeout (25 s) for non-upload requests.
9. `xssSanitize`: sanitises string values in body, query and params with the `xss` library.
10. `morgan` request logging.
11. Global `express-rate-limit` (`RATE_LIMIT_MAX_REQUESTS` per `RATE_LIMIT_WINDOW_MS`; defaults 1000 per 15 min; `wrangler.toml` sets 2000).
12. `/uploads` static files (Node only).
13. For `/api` and `/api/v1`: health routes, then `dbGatekeeper` (503 when `DATABASE_URL` is unset), then the routers.
14. After routes: Sentry error handler, 404 handler, global error handler (maps database connection errors to a service-unavailable response).

## 3. Router-level middleware

| Middleware | Source | Behaviour |
|---|---|---|
| `authenticate` | `middleware/auth.middleware.ts` | Token from `accessToken` cookie or `Authorization: Bearer`; `jwt.verify`; loads the user; rejects inactive users |
| `optionalAuth` | same | Same, but continues anonymously when no valid token |
| `requireRole`, `requireAdmin`, `requireSuperAdmin`, `requireOwnership` | same | Role checks (`admin`, `super_admin`) |
| `authLimiter` | `routes/auth.routes.ts` | `AUTH_RATE_LIMIT_MAX_REQUESTS` per `AUTH_RATE_LIMIT_WINDOW_MS` (defaults 20 per 15 min; `wrangler.toml` 50) on register, login, google, forgot/reset password |
| `validate(schema)` | `middleware/validation.ts` | Zod schema for body/query/params |
| `featureFlag(name)` | `middleware/feature-flag.middleware.ts` | `FEATURE_REVIEWS`, `FEATURE_WISHLIST` |

## 4. Errors, logging, monitoring

- Controllers catch service errors and map messages to status codes (for example messages containing "Invalid", "expired" or "deactivated" become 401 in `googleLogin`). Error bodies use `{ success: false, error, message }`.
- Logging: `config/logger.ts` exports `logInfo`, `logWarn`, `logError`. On Node it uses winston (console, optional daily-rotating files); on Workers a plain console shim. Log level `LOG_LEVEL`.
- Sentry: `config/sentry.ts` and `sentryErrorHandler()`; initialised only on Node and only with `SENTRY_DSN`.

## 5. Configuration

`config/env.ts` parses `process.env` with Zod (103 variables, see [../deployment/environment-configuration.md](../deployment/environment-configuration.md)). On a parse error it logs the problems and falls back to schema defaults so the process survives; in production it also lists default JWT secrets and the default `DATABASE_URL` as problems. A few modules read `process.env` directly (`ENABLE_WORKERS`, Kashier, `LOG_SQL_QUERIES`, `PORT`, `SENTRY_DSN`).

## 6. Product catalogue caching

`product.service.ts` keeps an in-memory cache of product list queries and de-duplicates in-flight queries; `invalidateProductsCache()` clears it after stock changes. The cache lives per process or per Worker isolate, so it is not shared between isolates.

## 7. Background workers (Node only)

| Worker | File | Schedule | Purpose |
|---|---|---|---|
| Outbox | `workers/outbox.worker.ts` | `setInterval`, 5 s default | Consume `outbox_events`: emails, SMS, Odoo push |
| Auto-cancel | `workers/auto-cancel.worker.ts` | `node-cron` `*/30 * * * *` | Cancel stale unpaid orders and expired Kashier orders, release stock |
| Reconciliation | `workers/inventory-reconciliation.worker.ts` | `RECONCILIATION_CRON` (default `0 2 * * *`) | Pull stock from Odoo (needs `ODOO_SYNC_ENABLED`) |

`server.ts` starts them when `ENABLE_WORKERS=true` and the database is reachable. Scripts: `npm run worker`, `npm run reconcile`. See [../architecture/cloudflare-workers.md](../architecture/cloudflare-workers.md) for why none runs on the Worker.

## 8. Scripts (`backend/package.json`)

`dev`, `build` (prisma generate + tsc), `start`, `seed`, `seed:load-test-users`, `db:generate`, `db:migrate`, `db:migrate:deploy`, `db:validate`, `worker`, `reconcile`, `cf:bundle`, `cf:dev`, `cf:deploy`, `cf:typecheck`, `test`, `test:coverage`, `lint`, `format`.

## 9. Known limitations

- No integration tests; checkout and payment are covered only by unit tests that mock Prisma or simulate logic ([../testing/testing-strategy.md](../testing/testing-strategy.md)).
- Auth rate limiting is not applied to `refresh`, `verify-email`, `send-*`, `verify-phone` or `change-password`.
- `src/config/dns.ts` is a Node-only DNS patch from the MongoDB era; `src/__tests__/unit/dns.test.ts` still targets a MongoDB Atlas host.
