# Remediation test evidence

All commands were run on 2026-12-03 on the owner's Windows machine (Node 24.18.1, npm 12.0.2) against this working tree. No real provider was contacted: Kashier, Google, SMTP, Vonage, Sentry and Odoo were mocked or not invoked. No Neon database was touched.

## Environments
- **Unit tests**: `backend/src/__tests__/setup/unitEnv.ts` pins `DATABASE_URL` to `127.0.0.1:9` (discard port) and sets `RAWAQA_SKIP_DOTENV=1`, so `backend/.env` is never loaded.
- **Integration tests**: a throwaway PostgreSQL 18.6 cluster (`initdb` in `%TEMP%\rawaqa-pgtest`, port 54329, database `rawaqa_test`) built **only from the migration history**. `setup/integrationEnv.ts` refuses any host other than loopback or the CI `postgres` service. The Neon WebSocket adapter is mapped to `@prisma/adapter-pg` (same Prisma client and SQL). The Neon transport itself is not covered.

## Baseline (before remediation, from the read-only audit)

| Command | Result |
|---|---|
| backend `npx jest --runInBand --selectProjects unit` | 225 passed, 3 failed (dns.test.ts, ENOTFOUND MongoDB host) |
| frontend `npx vitest run` | 14 passed |
| backend / frontend `npx tsc --noEmit` | pass / pass |
| backend lint | could not run (plugins not installed) |
| frontend lint | 176 errors (`no-explicit-any`) |
| `npm audit --omit=dev` | backend 2 critical / 11 high / 6 moderate; frontend 1 critical / 3 high / 2 moderate |
| integration tests | none existed (`src/__tests__/integration` absent) |

## Final results

| Command | Result |
|---|---|
| backend `npx tsc --noEmit` | exit 0 |
| backend `npx eslint src` | exit 0: **0 errors**, 352 warnings (mostly `no-explicit-any`) |
| backend `npx jest --runInBand --selectProjects unit --forceExit` | **12 suites, 292/292 passed** (then 69/69 in `security-config.test.ts` after adding the F-09/F-25 block) |
| backend `npx jest --runInBand --selectProjects integration --forceExit` | **3 suites, 44/44 passed**, three consecutive runs; then `orders-payments` 27/27 after adding the NEW-05 tests |
| backend `npm run cf:check` / `npm run cf:jobs:check` | exit 0; API bundle 10012.76 KiB (gzip 2508.11), jobs bundle 6210.50 KiB (gzip 1713.90), `--dry-run: exiting now` |
| backend `prisma migrate deploy` on empty PG 18 | all 6 migrations applied* |
| backend `prisma migrate diff --from-config-datasource --to-schema` | only `ALTER TABLE "products" DROP COLUMN "color";` (intended, see F-21) |
| backend `npm audit --omit=dev` | **0 critical / 1 high (zod) / 0 moderate** |
| frontend `npx tsc --noEmit` | exit 0 |
| frontend `eslint src` (legacy config) | exit 0: **0 errors**, 193 warnings |
| frontend `npx vitest run --pool=forks` | **4 files, 32/32 passed** |
| frontend `npx next build` (Next 15.5.29) | exit 0. A first attempt crashed natively (0xC0000409) during type-checking; the identical retry passed. Build emits `.next/server/instrumentation.js`. |
| frontend `npm audit --omit=dev` | **0 critical / 1 high (postcss inside next) / 1 moderate** (last successful run; a later re-run hung on the network) |
| `git grep "(local\|session)Storage.(get\|set)Item('(accessToken\|refreshToken)')" frontend/src` | no matches |

\* The trigram migration (`CREATE EXTENSION pg_trgm`) failed on this PC because Windows Application Control blocks `pg_trgm.dll`. Its `CREATE INDEX CONCURRENTLY` form was checked separately in a scratch database (applies through `migrate deploy`). The migration was then marked applied **in the throwaway database only**, to continue. This is an environment limit, not a migration defect. CI uses `postgres:16`, which ships pg_trgm.

## Key reproductions (fail before, pass after)

| Finding | Test | Before | After |
|---|---|---|---|
| F-01 | `security-config.test.ts` "previous bypass input…" | `nodeEnvSeen: development`, forged `super_admin` token verified | `EnvValidationError` at import; forged token 401; token role ignored |
| F-02 | HTTP preflight/POST cases | `qa-ruby.vercel.app` → ACAO echoed, ACAC true, POST 400 (past CSRF) | no ACAO/ACAC, POST 403 |
| F-03 | "SUCCESS after expiry when the stock was sold meanwhile" | order `confirmed` without stock | order `cancelled`, `paid`, RefundRequired + PaymentRequiresReview, inventory unchanged |
| F-11 | "reproduction of the original race" | `emailAttempts: 1, emailClaim: null, eventProcessed: true` (lost) | B deferred, A marked `failed`, retry delivers: claim `done`, attempts 2 |
| F-12 | partial overlap | run2 returned `[p1,p2,p3,p4]` (double dispatch) | disjoint sets under real `SKIP LOCKED` |
| NEW-01 | "documents the original defect" | rotated-out token accepted by bcrypt | rejected by HMAC; replay revokes session |
| NEW-03 | real-DB refresh | Prisma validation error (`lastUsedAt`) on every refresh | rotation succeeds |

## Not run / not verifiable here
- **Local Workers runtime** (`wrangler dev`): workerd aborted with `memory allocation of 524288 bytes failed` (8 GB RAM, about 770 MB free). The throwaway PostgreSQL also stopped at that moment and was restarted.
- **Real-provider tests**: Kashier, Google, SMTP, Vonage, Sentry, Odoo, R2, Neon. See [EXTERNAL-VERIFICATION-BLOCKERS.md](EXTERNAL-VERIFICATION-BLOCKERS.md).
- **Browser end-to-end tests** (Playwright suites exist under `frontend/e2e`; not run).
- **The NEW-05 tests were not run against the pre-fix code.** The failure mode follows from the code: flags stayed `true`, so `applyPaidToOrder` skipped re-reservation.
- **GitHub Actions CI** has not run yet (nothing pushed).
