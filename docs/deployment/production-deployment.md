# Production Deployment

**Last verified against code:** 2026-12-01 (`refactor/postgresql-prisma` @ `7f5812d`).
This guide describes how the repository is configured to deploy. It does not prove that a given environment is live. See [integration status](../project-status/integration-status.md).

Architecture in one line: **Next.js on Vercel → Express on a Cloudflare Worker → Prisma → Neon PostgreSQL.** Background jobs and server-side uploads need a separate Node process (see §4).

---

## 1. Database (Neon PostgreSQL)

1. Create a Neon project and copy the connection string. It is a secret (`DATABASE_URL`).
2. Apply the schema from `backend/`:
   ```bash
   npm run db:generate          # prisma generate
   npm run db:migrate:deploy    # prisma migrate deploy
   ```
3. **Known drift.** The three migrations do not fully match the production schema (`products.colors`, `categories.imageAlt`, trigram indexes). Read [migration drift](../database/migration-drift.md) before building a fresh database.
4. Seed the admin user and sample data: `npm run seed` (runs `prisma/seed.ts`; requires `ADMIN_PASSWORD` and fails without it; `ADMIN_EMAIL` defaults to `admin@rawaqa.com`). The older `seed-real-products.js` script no longer exists.

## 2. Backend on Cloudflare Workers

Configuration file: `backend/wrangler.toml`. Worker name: `noisy-sun-5690`. Entry: `backend/src/worker.ts`, bundled to `dist-worker/worker.mjs`.

```bash
cd backend
npm install
npm run cf:typecheck     # tsc --noEmit
npm run cf:bundle        # esbuild → dist-worker/worker.mjs (build-worker.mjs)
npm run cf:dev           # wrangler dev --no-bundle   (local Worker)
npm run cf:deploy        # wrangler deploy --no-bundle (production deploy; needs approval)
```

### Non-secret variables
Set in the `[vars]` table of `wrangler.toml` (CORS origin, client URLs, cookie flags, rate limits, JWT lifetimes, feature flags, Cloudinary cloud name, worker flags). Current values include `ENABLE_WORKERS=false`, `ODOO_SYNC_ENABLED=false`, `SMS_ENABLED=false`, `CLOUDINARY_ENABLED=true`, `HELMET_CSP_ENABLED=true`, `COOKIE_SAME_SITE=none`, `JWT_ACCESS_EXPIRES_IN=15m`, `JWT_REFRESH_EXPIRES_IN=7d`. Update `CORS_ORIGIN`, `CLIENT_URL`, `CLIENT_URL_AR` and `CLIENT_URL_EN` if the frontend domain changes.

### Secrets
Never put these in `wrangler.toml`. Set each with `wrangler secret put <NAME>`:

| Group | Names |
|---|---|
| Required | `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (each JWT secret at least 32 characters) |
| Google sign-in | `GOOGLE_CLIENT_ID` (public value; secret or `[vars]`). Must equal the frontend `NEXT_PUBLIC_GOOGLE_CLIENT_ID`. Without it `POST /auth/google` rejects every request |
| Email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` |
| Cloudinary | `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Kashier | `KASHIER_MERCHANT_ID`, `KASHIER_PAYMENT_API_KEY`, `KASHIER_SECRET_KEY`, and `KASHIER_MODE` (`test` or `live`; defaults to `test`) |
| Monitoring | `SENTRY_DSN` |
| Admin / export | `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `EXPORT_PASSWORD` |
| Odoo (only if enabled) | `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `ODOO_PASSWORD`, and `ODOO_SYNC_ENABLED=true` |
| SMS (only if enabled) | `SMS_ENABLED=true`, `SMS_PROVIDER=vonage`, `VONAGE_API_KEY`, `VONAGE_API_SECRET`, `VONAGE_FROM_NUMBER` |

`KASHIER_MODE` is read from the environment at request time. Keep it at `test` until the client has confirmed live activation (see Kashier notes in the integration status).

### Kashier webhook
Register `https://<worker-or-api-domain>/api/webhooks/kashier` in the Kashier dashboard. The endpoint requires the `x-kashier-signature` header (HMAC-SHA256 of the raw body).

### Not available on the Worker
- Multer upload routes (`/api/upload/*`). Admin images are uploaded from the browser directly to Cloudinary instead.
- Background workers. They run in the separate jobs Worker (Â§2b).
- A global rate limit (counters are per isolate).

## 2b. Background jobs Worker (Cloudflare Queues + Cron)

Config `backend/wrangler.jobs.toml`, entry `src/jobs-worker.ts`. Steps: create the queues `rawaqa-jobs` and `rawaqa-jobs-dlq`; set the jobs Worker secrets; `npm run cf:jobs:check`; `npm run cf:jobs:deploy` (approval). Do not also run `server.ts` with `ENABLE_WORKERS=true` in the same environment. Details and verification: [../architecture/background-jobs.md](../architecture/background-jobs.md).

## 2c. Release order for this change set

1. Back up the database (Neon branch). Apply migrations: `npm run db:migrate:deploy` (adds `auth_challenges`, `outbox_side_effects`; additive).
2. Deploy the API Worker with `GOOGLE_NONCE_REQUIRED=false`, `GOOGLE_CLIENT_ID`, `KASHIER_PAYMENT_API_KEY`, `SERVER_URL`.
3. Deploy the jobs Worker.
4. Deploy the frontend.
5. Set `GOOGLE_NONCE_REQUIRED=true` on the API Worker.
6. R2: only after the migration procedure in [../integrations/r2.md](../integrations/r2.md).

## 3. Frontend on Vercel

Settings (`frontend/vercel.json`): framework Next.js, root directory `frontend`, build `npm run build`, output `.next`.

Environment variables (Vercel dashboard):

```
NEXT_PUBLIC_API_URL=https://<api-domain>/api
NEXT_PUBLIC_SITE_URL=https://<site-domain>
NEXT_PUBLIC_GOOGLE_CLIENT_ID=<google-oauth-client-id>
NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=<cloud-name>
NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET=<unsigned-preset>
NEXT_PUBLIC_IMAGE_STORAGE=cloudinary   # switch to r2 only after the migration cutover
# Sentry (optional). Server/edge init reads NEXT_PUBLIC_SENTRY_DSN in instrumentation.ts.
# Browser init: instrumentation-client.ts. Source maps are not uploaded (no withSentryConfig), so SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT currently have no effect.
NEXT_PUBLIC_SENTRY_DSN=
```

Before deploying, `cd frontend && npx tsc --noEmit && npm test` (TypeScript errors fail the build; ESLint errors do not).

## 4. Node host (optional, needed for background jobs)

`backend/src/server.ts` runs the same Express app on Node and starts the workers when `ENABLE_WORKERS=true`.

```bash
cd backend
npm install
npm run build        # prisma generate + tsc → dist/
npm start            # node dist/server.js  (PORT default 10000)
# or run workers alone:
npm run worker       # outbox worker
npm run reconcile    # inventory reconciliation (needs ODOO_SYNC_ENABLED=true)
```

Required here: `DATABASE_URL`, both JWT secrets, and the SMTP / Kashier / Odoo / SMS values for the jobs you want. `render.yaml.legacy` (root and `backend/`) are archived Render configurations and are not active deployment files. No Node host is verified to be running at the time of this audit.

## 5. Post-deploy checks

1. `GET /api/health/live` and `GET /api/health/ready` return success.
2. A login from the frontend sets `accessToken` and `refreshToken` httpOnly cookies with `Secure` and `SameSite=None`.
3. A state-changing request from a disallowed `Origin` is rejected with 403.
4. Admin routes return 401 without a session.
5. `frontend/e2e/workers-staging-validation.spec.ts` (Playwright) automates several of these against a staging Worker.

## 6. Important notes

1. **CORS.** `CORS_ORIGIN` accepts a comma-separated list of exact origins, for example `https://rawaqa-ruby.vercel.app,https://www.rawaqa.com`.
2. **Cookies.** With the frontend and API on different domains, production requires `COOKIE_SECURE=true` and `COOKIE_SAME_SITE=none`.
3. **Cloudinary preset.** The unsigned upload preset is visible in the browser; restrict it in the Cloudinary console.
4. **R2.** Cloudflare R2 is not used. Do not describe it as the storage layer.
