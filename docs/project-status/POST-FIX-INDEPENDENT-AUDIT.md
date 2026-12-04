# Post-fix independent audit

Performed after implementation, on the final working tree (git tree `44f15b6`, plus the NEW-05 fix and its tests). It re-reads the code and re-runs everything, instead of re-marking the old register.

## A. Security review
| Area | Result |
|---|---|
| JWT | HS256 pinned on sign and verify; issuer and audience checked; `alg=none` and the public default secret rejected (tests); secrets ≥ 32 characters, distinct, never defaults in production. |
| Authorization | Role comes from the DB on every authenticated request. Admin routes keep `requireAdmin`. Order read checks owner or admin; payments are scoped by `order.userId`; public tracking needs order number + phone and is rate limited. |
| Sessions | DB session checked per request; revocation effective (test). Refresh rotation is now real (NEW-01): HMAC hash, compare-and-swap, reuse → revoke. |
| CORS/CSRF | Exact allowlist; Fetch-Metadata fallback; health exemption anchored. Kashier webhook (no Origin) still accepted, protected by its HMAC signature. |
| XSS / storage | No `dangerouslySetInnerHTML`; no credential in Web Storage. The Google *binding* nonce is kept in `sessionStorage` for one sign-in attempt. It is single-use, httpOnly-cookie-backed and not a session credential: acceptable. |
| SSRF | next/image allowlist (F-17). Backend outbound calls go to fixed provider hosts only. |
| Injection | No `$queryRawUnsafe` / `$executeRawUnsafe` in application code; all raw SQL uses tagged templates (parameterized). |
| Information disclosure | DB host removed from diagnostics; stack traces only in `development`; Sentry scrubs headers, bodies and cookies; PII masked in logs. |
| Secrets | No hard-coded secrets found by grep. Real secrets stay in the ignored `.env` / `.dev.vars` (not read by tests). |
| Rate limiting | **NEW-06 (open).** On Workers the limiter store is in-memory **per isolate**, so login, OTP and auth limits are not global and can be bypassed by spreading requests across isolates or colos. OTP has its own DB attempt counter (`otp.test.ts`). |
| Dependencies | Production: 0 critical. 1 high each in backend (zod) and frontend (postcss in next), documented. |

## B. Business logic review
- **Payment → order**: the state machine is monotonic per payment. Order effects depend on the locked order state. No order is confirmed without secured stock. Duplicate and concurrent webhooks yield one `OrderPaid`.
- **Expiry vs webhook**: both now lock payments → order in the same order (**NEW-05**). Auto-cancel skips orders paid meanwhile and clears reservation flags.
- **Inventory**: reserve, release and commit are all guarded single-statement updates. Delivery aborts on inconsistency. Cancellation releases once (compare-and-swap).
- **Admin**: transitions enforced and audited; online payment status is webhook-only.
- **Notifications**: at-least-once with claims; no loss on concurrent failure (F-11); stale ones are skipped and recorded (F-13).
- **Open by design**: refunds and returns are manual (owner decision).

## C. Architecture review
- Express on Workers: both bundles build (dry-run). **Runtime not executed locally**: workerd ran out of memory on the dev PC.
- Prisma/PostgreSQL: full migration history applies on PostgreSQL (16 in CI, 18 locally) apart from the local pg_trgm DLL block. Drift is reduced to the intentional legacy column. Neon not compared.
- Jobs Worker: cron, queue and DLQ wiring unchanged; dispatch gated off by default.
- Kashier: signature scheme matches the docs' vector (unchanged); amount unit unverified (F-10).
- Google: verification unchanged (RS256/JWKS, aud/iss/exp, email_verified, nonce); linking policy added.
- Sentry frontend: server hook now built. Backend `expressErrorHandler` unchanged.
- SMTP, Vonage, Odoo, R2: unchanged and unverified externally.

## D. Dependency review
Fresh `npm audit` after all upgrades (installed versions):
- next 15.5.29, sharp 0.35.6, @sentry/nextjs 11.23.0, vite 8.4.1;
- express 4.22.3, multer 2.5.0, morgan 1.12.1, nodemailer 10.6.3, prisma / @prisma/* 7.10.1, @sentry/node 11.23.0, wrangler 4.170.0 (latest);
- overrides: effect 3.22.6, ws ^8.23.0.

Backend all-dependency audit: only zod remains.

## E. Regression review
| | Baseline | Final |
|---|---|---|
| Backend unit | 225 pass / 3 fail (12 suites incl. DNS) | 292 pass / 0 fail, then 69 in security-config after the additions |
| Backend integration | none | 44/44 (×3), then 27 in orders-payments after the additions |
| Frontend unit | 14 | 32 |
| Lint | backend not runnable; frontend 176 errors | 0 errors both (warnings kept) |
| Build | pass (15.5.26) | pass (15.5.29) |

Tests changed on purpose because they asserted vulnerable or old behaviour, not to make the suite green:
- `google-auth` test 10 asserted the auto-link that F-07 removes; it was replaced by 10, 10a and 10c–10f.
- `jobs.test` "skips an effect another delivery is running" encoded the F-11 data loss.
- `jobs.test` "releases the claim" expected deletion; claims are now marked `failed`.
- The dispatcher-id assertions changed with the per-run id (F-12).
- `kashier-webhook` now configures the validated env.
- The 3 DNS network tests were replaced by stubbed equivalents.

No test was skipped or deleted without a replacement.

## F. New findings register (this audit)
| ID | Sev | Status | Summary |
|---|---|---|---|
| NEW-01 | High | Fixed (integration) | bcrypt 72-byte truncation made refresh rotation and replay detection ineffective |
| NEW-02 | Medium | Fixed (integration) | Cookie-only refresh rejected by validation (400) |
| NEW-03 | High | Fixed (integration) | Refresh wrote a non-existent `lastUsedAt` column, so every refresh failed on a real DB |
| NEW-04 | Medium | Fixed (integration) | Late FAILURE of an old attempt cancelled an order with a newer pending attempt |
| NEW-05 | High | Fixed (integration) | Expiry jobs: stale reservation flags + missing locks, giving a confirmed order without stock or a cancelled paid order |
| NEW-06 | Medium | **Open** | Rate limits are per-isolate on Workers, not global. Fix: Cloudflare Rate Limiting binding or a Durable Object counter (needs a Cloudflare config decision). |
| NEW-07 | Low | **Open** | Payment session `customer.email` falls back to `customer@rawaqa.com` when the user has no email; harmless but misleading in Kashier reports. |
| NEW-08 | Low | **Open** | About 350 backend and 193 frontend lint warnings (mostly `any`): tracked debt, not defects. |

Were new problems introduced by the remediation? NEW-01–NEW-05 were **pre-existing** defects that only became visible because the work moved to a real database. No regression from the remediation was found: every pre-existing test passes or was deliberately replaced, as listed above. One risk is introduced on purpose: misconfigured production config now **stops the Worker**. That is the requested fail-closed behaviour, but a bad secret now causes downtime instead of silent insecurity.

## Findings that cannot be verified without external access
F-10, F-14, F-21 (Neon), F-09 (dashboard and reachability), F-24 (event delivery), F-07 (real Google token), F-13 (real backlog).
