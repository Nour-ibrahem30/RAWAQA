# Testing Strategy

Results produced on 2026-12-01 on branch `refactor/postgresql-prisma` (working tree, uncommitted).

## 1. Results

| Check | Command | Result |
|---|---|---|
| Backend type check | `npm run cf:typecheck` | Pass |
| Backend unit tests | `npm test` (`jest --runInBand`) | **225 of 228 pass**, 10 of 11 suites. The 3 failures are the pre-existing `dns.test.ts` network tests (MongoDB Atlas hostname, needs internet) |
| Frontend type check | `npx tsc --noEmit` | Pass |
| Frontend unit tests | `npm test` (Vitest) | 14 of 14 pass |
| Frontend production build | `npx next build` | Pass |
| Frontend lint | `next lint` on changed files | Fails on `@typescript-eslint/no-explicit-any`; the number of `any` uses in each changed file is identical to `HEAD` (pre-existing). New file `src/lib/imageUpload.ts` is clean. The build ignores ESLint (`ignoreDuringBuilds`) |
| Backend lint | `npm run lint` | Not runnable: ESLint is not installed in `backend/` (pre-existing) |
| Worker bundles | `npm run cf:bundle` | Pass (API 6.5 MB, jobs 2.8 MB, plus Prisma WASM) |
| Jobs Worker config | `wrangler deploy --config wrangler.jobs.toml --dry-run` | Pass; lists `JOBS_QUEUE` and vars |
| Prisma schema | `prisma validate`, `prisma generate` | Pass |
| Playwright staging spec | `frontend/e2e/` | Not run (needs a deployed staging Worker) |

Baseline before this pass: 91 backend tests (88 passing). Previous baseline preserved: Google 39 → 62 tests, all earlier suites still pass.

## 2. Suites

| File | Tests | What it proves |
|---|---|---|
| `google-auth.test.ts` | 62 | ID-token verification, nonce, replay, key rotation, account linking, controller cookies (Google mocked) |
| `auth-challenge.test.ts` | 8 | Single-use challenges, concurrency, binding, hashes only |
| `jobs.test.ts` | 32 | Contracts, consumer ack/retry/backoff, DLQ, dispatcher (lease release on failure), idempotent side effects, OrderPaid, cron routing, cron strings = `wrangler.jobs.toml` |
| `kashier-webhook.test.ts` | 19 | Kashier's documented signature vector, tampering, unsigned fields, normalisation, HTTP codes |
| `otp.test.ts` | 13 | CSPRNG codes, keyed hashing, constant-time match, attempt lock, single use under concurrency, cooldown, no enumeration, no code in logs |
| `r2-storage.test.ts` | 21 | SigV4 against AWS published vectors, R2 client round trip, image validation, upload, deletion, upload endpoint |
| `r2-migration.test.ts` | 21 | Cloudinary URL parsing (originals), inventory, copy integrity/idempotency/resume, dry run, verify, cutover compare-and-set, journal, rollback |
| `payment-authorization.test.ts` | 3 | Payment ownership query scoping |
| `concurrency.test.ts` | 28 | In-memory simulation of stock/coupon/order-number/idempotency rules (not against PostgreSQL) |
| `utils.test.ts` | 7 | Helpers |
| `dns.test.ts` | 14 (3 fail) | MongoDB-era DNS patch; needs internet |

## 3. What is mocked (not real integration evidence)
Google JWKS, Kashier, Cloudinary, R2, Cloudflare Queues, SMTP, Vonage and PostgreSQL are fakes in unit tests. **None of these counts as integration verification.** Real verification needs staging credentials (see [../project-status/remaining-work.md](../project-status/remaining-work.md)).

## 4. Gaps
1. No PostgreSQL-backed integration tests (the Jest `integration` project and its setup are MongoDB leftovers). Use a Neon branch.
2. Staging runs: Google sign-in, Kashier test payment, R2 migration on a copy of the data, queue + cron execution.
3. Replace `dns.test.ts`; install ESLint in the backend; add CI.

## Remediation update (2026-12-03)
- `npm run test:unit`: offline; `setup/unitEnv.ts` pins a dead DATABASE_URL so `.env` is never used.
- `npm run test:integration`: needs `DATABASE_URL_TEST` pointing to a **disposable** local or CI PostgreSQL. The guard refuses other hosts. Tables are TRUNCATEd between tests. The Neon adapter is mapped to `@prisma/adapter-pg` (same SQL; the Neon transport is not covered).
- CI: `.github/workflows/ci.yml` (typecheck, lint, unit, migrations + drift gate, integration, worker dry-runs, build, audit). No deployment.
- Evidence: `docs/project-status/REMEDIATION-TEST-EVIDENCE.md`.
