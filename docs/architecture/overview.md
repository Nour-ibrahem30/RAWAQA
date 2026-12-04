# Architecture Overview

## 1. What RAWAQA is

RAWAQA (رواقة) is a bilingual (Arabic default, English) e-commerce web application for premium bean bag chairs, aimed at the Egyptian market. Customers browse a catalogue, keep a cart, check out with cash on delivery or an online card payment (Kashier, test mode), and track orders. Staff manage products, orders, coupons, ads, site content and settings in an admin dashboard.

## 2. System at a glance

```
Browser (ar / en)
   │ HTTPS
   ▼
Next.js 15 app on Vercel            frontend/            (storefront + /admin)
   │ fetch(NEXT_PUBLIC_API_URL, credentials: 'include')
   ▼
Cloudflare Worker                   backend/src/worker.ts
   │ cloudflare:node httpServerHandler → node:http → Express app (backend/src/app.ts)
   ▼
Prisma 7 client + @prisma/adapter-neon (WebSocket, port 443)
   ▼
Neon PostgreSQL

Side channels
  Browser ──unsigned upload preset──▶ Cloudinary           (admin image upload)
  Express ──HTTPS──▶ Kashier API      Kashier ──webhook──▶ Express
  Express ──JSON-RPC──▶ Odoo          (disabled by configuration)
  Express ──SMTP──▶ mail server       Express ──▶ Vonage SMS (disabled by configuration)
  Express ──HTTPS──▶ Google JWKS      (Google sign-in token verification)
```

The same Express application (`backend/src/app.ts`) has two entry points:

| Entry | File | Purpose |
|---|---|---|
| Worker | `backend/src/worker.ts` | HTTP API on Cloudflare Workers. Does not start background workers |
| Node | `backend/src/server.ts` | Local development and any Node host. Starts background workers when `ENABLE_WORKERS=true` |

See [cloudflare-workers.md](cloudflare-workers.md) for what runs where.

## 3. Verified technology versions

| Layer | Technology | Version (lockfile) | Declared in |
|---|---|---|---|
| Frontend framework | Next.js (App Router) | 15.5.26 | `frontend/package.json` |
| UI | React, React DOM | 19.3.0 | same |
| Language | TypeScript | 5.9.3 (both packages) | both `package.json` |
| Styling | Tailwind CSS (+ PostCSS) | 3.4.19 | `frontend/package.json` |
| i18n | next-intl | 4.14.7 | same |
| Frontend tests | Vitest, Testing Library, Playwright | 5.0.2, 16.3.3, 1.63.x | same |
| Backend framework | Express | 4.22.3 | `backend/package.json` |
| ORM | Prisma Client and CLI | 7.10.0 | same |
| DB adapters | `@prisma/adapter-neon` 7.10.0, `@neondatabase/serverless` ^1.1, `pg` ^8.23 | | same |
| Validation | Zod 3.25.76, express-validator ^7 | | same |
| Security libraries | helmet 7.2.0, express-rate-limit ^7.1, bcryptjs ^3, jsonwebtoken ^9, xss ^1.0.15 | | same |
| Edge runtime tooling | Wrangler 4.135.0 | | same |
| Backend tests | Jest 29.7.0, ts-jest | | same |

Not used: MongoDB, Mongoose, Redis, BullMQ, Hono, GitHub Actions. There is no Dockerfile or docker-compose file (only `.dockerignore` files). Older planning documents in [archive/](../archive/) mention them; those references are historical.

## 4. Repository layout

```
RAWAQA/
├── frontend/                 Next.js app (src/app, src/components, src/context, src/lib, src/i18n)
├── backend/
│   ├── src/                  app.ts, worker.ts, server.ts, routes/, controllers/, services/,
│   │                         repositories/, middleware/, lib/, config/, workers/, utils/
│   ├── prisma/               schema.prisma, migrations/ (3), seed.ts
│   ├── build-worker.mjs      esbuild bundle for the Worker
│   └── wrangler.toml         Worker configuration
├── docs/                     this documentation
├── .agents/                  AI agent skills (kept as is)
└── package.json              root: @aws-sdk/client-s3, @neon/* (no application code imports them)
```

## 5. Request lifecycle

Frontend → API → middleware → controller → service → repository → Prisma → PostgreSQL → response.

1. **Frontend.** `frontend/src/lib/api.ts` sends `fetch` to `NEXT_PUBLIC_API_URL` with cookies, an `Authorization: Bearer` header when an access token exists, `Accept-Language`, and `X-Session-ID` for guests. A 401 triggers one `POST /auth/refresh` and a retry.
2. **Worker or Node server** passes the request to Express.
3. **Middleware** (order in `backend/src/app.ts`): Worker-only Prisma lifecycle wrapper, `trust proxy`, CORS allow-list, Origin/Referer CSRF check, helmet, webhook routes (raw body), `express.json`, `cookie-parser`, 25 s timeout, XSS sanitiser, request logger, global rate limiter, then `/api` and `/api/v1` routers behind a database-configured gate. Details in [../backend/architecture.md](../backend/architecture.md).
4. **Router** applies per-route middleware: `authenticate`, `optionalAuth`, `requireAdmin`, `requireSuperAdmin`, `authLimiter`, `validate(zodSchema)`, `featureFlag(...)`.
5. **Controller** (`src/controllers`) reads the request and shapes the response.
6. **Service** (`src/services`) holds business rules.
7. **Repository** (`src/repositories`) wraps Prisma queries. Some services call Prisma directly.
8. **Prisma → Neon → PostgreSQL.** On Workers a fresh client is created per request.
9. **Response** is JSON. Errors pass through a Sentry handler, a 404 handler and a global error handler.

## 6. Technology catalogue

Each entry: what it is, why RAWAQA uses it, where it lives, how it works here, how it talks to other parts, current limits.

### Next.js 15 and React 19
- **What:** React framework with file-based routing, server rendering and static regeneration.
- **Why:** SEO for a storefront, Arabic/English routing, hosting on Vercel.
- **Where:** `frontend/src/app`.
- **How:** `[locale]/…` pages for the storefront, `admin/…` for the dashboard. The home and shop pages use `revalidate = 60`. Pages call the backend over REST from the browser and from the server.
- **Talks to:** Backend REST API, Cloudinary (uploads, images), Google Identity Services (button script), Sentry.
- **Limits:** `eslint.ignoreDuringBuilds` is true. Only two pages are verified to use ISR. See [../frontend/architecture.md](../frontend/architecture.md).

### Tailwind CSS 3.4 and next-intl 4
- **What:** Utility CSS; Arabic/English message routing with RTL/LTR.
- **Why:** Fast styling; the site is bilingual with Arabic as default (`defaultLocale: 'ar'`, `localePrefix: 'always'`).
- **Where:** `frontend/tailwind.config.ts`, `frontend/src/i18n/*`, `frontend/src/middleware.ts`.
- **Limits:** The admin dashboard lives outside the locale tree and keeps its own language toggle.

### Express 4
- **What:** Node HTTP framework.
- **Why:** Existing codebase; runs on Node and, through `nodejs_compat`, on Workers.
- **Where:** `backend/src/app.ts` and layers described in [../backend/architecture.md](../backend/architecture.md).
- **Limits:** Some Node-only modules (multer disk uploads, winston files, node-cron, DNS patch) cannot run on Workers. Background work runs in a separate jobs Worker ([background-jobs.md](background-jobs.md)).

### PostgreSQL, Neon and Prisma
- **What:** PostgreSQL is the relational database. Neon is the managed host that provides it. Prisma is a TypeScript library that generates typed queries and runs migrations. Prisma is not the database.
- **Why:** Orders, stock, coupons and payments need transactions and constraints; PostgreSQL provides `pg_trgm` for product search; Neon's serverless driver works over WebSocket, which Workers can use.
- **Where:** `backend/prisma/schema.prisma`, `backend/src/lib/prisma.ts`, `backend/src/repositories`.
- **How:** Queries go through the generated client with the Neon adapter. Checkout runs inside one `prisma.$transaction`.
- **Limits:** Migration history does not match production ([../database/migration-drift.md](../database/migration-drift.md)). No DB-backed tests exist. See [../database/architecture.md](../database/architecture.md).

### Cloudflare Workers
- **What:** Serverless runtime at Cloudflare's edge.
- **Why:** The backend needs no server to manage and the API sits near users.
- **Where:** `backend/src/worker.ts`, `backend/build-worker.mjs`, `backend/wrangler.toml`.
- **How:** Express is bundled with esbuild and bridged with `cloudflare:node` `httpServerHandler`.
- **Limits:** No background jobs, no multer uploads, per-isolate rate limiting. See [cloudflare-workers.md](cloudflare-workers.md).

### JWT, cookies, bcryptjs
- **What:** Signed access and refresh tokens in httpOnly cookies (and a Bearer header), passwords hashed with bcrypt.
- **Why:** Stateless authentication with revocable refresh sessions.
- **Where:** `backend/src/utils/jwt.ts`, `backend/src/middleware/auth.middleware.ts`, `backend/src/services/auth.service.ts`.
- **Limits:** See [../security/authentication-and-authorization.md](../security/authentication-and-authorization.md).

### Zod, express-validator, xss
- **What:** Schema validation and string sanitisation.
- **Why:** Reject malformed input at the boundary.
- **Where:** `backend/src/middleware/validation.ts`, `xss.middleware.ts`.
- **Limits:** Not every route has a schema.

### Kashier, Odoo, Cloudinary, Cloudflare R2, SMTP, Vonage
Each has its own page in [../integrations/](../integrations/).

### Sentry and winston
- **What:** Error tracking and logging.
- **Where:** `backend/src/config/sentry.ts` (Node only), `backend/src/config/logger.ts` (winston on Node, a console shim on Workers), `frontend/sentry.*.config.ts`, `frontend/instrumentation.ts`.
- **Limits:** Backend Sentry is not initialised on Workers. Browser Sentry is loaded by `frontend/instrumentation-client.ts`; no source maps are uploaded (no `withSentryConfig`). Delivery to Sentry is unverified.
