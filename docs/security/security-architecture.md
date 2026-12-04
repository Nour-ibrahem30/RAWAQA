# Security Architecture

Every control below was read in source on 2026-12-01. "Tested" means an automated test in this repository exercises it. Authentication details: [authentication-and-authorization.md](authentication-and-authorization.md).

## 1. Controls and evidence

| Area | Control | Where | Tested |
|---|---|---|---|
| Transport | HSTS via helmet; cookies `Secure` in production | `backend/src/app.ts`, `auth.controller.ts` | No |
| Headers | helmet with CSP (`HELMET_CSP_ENABLED`), `frame-ancestors 'none'`, referrer policy | `app.ts` | No (Playwright spec checks CSP, not run) |
| CORS | Exact-origin allow-list (`PRODUCTION_ALLOWED_ORIGINS`, `CORS_ORIGIN`), credentials allowed | `app.ts` | No |
| CSRF | Origin/Referer validation on POST/PUT/PATCH/DELETE; 403 when disallowed; requests with neither header pass; no CSRF tokens; SameSite=None cookies | `app.ts` | No |
| Authentication | JWT access/refresh, rotation, replay detection, active-user check on each request | `utils/jwt.ts`, `middleware/auth.middleware.ts`, `services/auth.service.ts` | No (only Google sign-in is tested) |
| Google ID tokens | Signature, issuer, audience, expiry, `email_verified`, single-use nonce bound to the browser | `lib/google-id-token.ts`, `services/auth-challenge.service.ts` | **Yes, 70 tests** |
| OTP | CSPRNG, keyed hash, constant-time, atomic single use, attempt limit, cooldown | `lib/otp.ts`, `auth.service.ts` | **Yes, 13 tests** |
| Background jobs | Versioned message schema, pointer-only messages, idempotent effects, DLQ | `src/jobs/*` | **Yes, 32 tests** |
| Uploads (R2) | Admin only, type allow-list, size limit, magic-byte content check, server-side credentials | `lib/storage/*`, `lib/image-validation.ts` | **Yes** |
| Authorization | `requireAdmin`, `requireSuperAdmin`, ownership checks | routes, services | Partly (payment query scoping, 3 tests) |
| IDOR on payments | Payments and sessions only for the order's owner; admins may read | `services/payment.service.ts` | **Yes** (`payment-authorization.test.ts`) |
| Order tracking | Phone required, generic failure, constant-time comparison | `controllers/order.controller.ts` | No (Playwright, not run) |
| Rate limiting | Global limiter and `authLimiter` (per isolate on Workers) | `app.ts`, `routes/auth.routes.ts` | No |
| Input validation | Zod schemas via `validate`; express-validator in some modules | `middleware/validation.ts` | No |
| XSS sanitising | `xss` library on body, query, params | `middleware/xss.middleware.ts` | No |
| SQL injection | Prisma parameterised queries; the few raw queries use tagged templates | services | No |
| Passwords | bcrypt, 8 to 15 rounds | `auth.service.ts` | No |
| Secrets | Environment variables and `wrangler secret put`; `.env*` git-ignored; production flags default secrets | `config/env.ts` | No |
| Webhook authenticity | Kashier's documented scheme: HMAC-SHA256 of sorted `data.signatureKeys` with the Payment API Key, constant-time; required fields must be signed | `kashier.service.ts`, `webhook.controller.ts` | **Yes** (Kashier's published vector) |
| Webhook replay and tampering | Fingerprint idempotency, amount match (±0.01), currency = EGP, forward-only state, 409 for duplicates | `payment.service.ts` | Partly |
| Stock and coupon races | Conditional SQL updates and row locks in one transaction | `checkout.service.ts`, `product.repository.ts` | In-memory simulation only |
| Admin export | Excel export for admins; `EXPORT_PASSWORD` exists in the environment schema | `export.controller.ts` | No |
| Upload | multer file filter, admin only | `upload.middleware.ts` | No |
| Database access | Server-side only; no client DB credentials; `/health/db-diagnostic` is public (output not audited) | architecture | No |

## 2. Trust boundaries

1. Browser to API: untrusted. Every route validates input; sensitive routes require a session and a role.
2. Kashier to API: authenticated by HMAC signature only. The route has no session and is excluded from body parsing for raw-body checks.
3. Google to API: the ID token is verified cryptographically against Google's keys; nothing from the token is trusted before that.
4. API to PostgreSQL: parameterised access through Prisma; the connection string is a secret.
5. Browser to Cloudinary: an unsigned upload preset lets anyone who knows the cloud name and preset upload files. Restrict the preset in the Cloudinary console (formats, size, folder).

## 3. Known weaknesses (open)

| ID | Severity | Item |
|---|---|---|
| S-1 | Medium | Cookie `maxAge` (24 h / 30 d) is independent of JWT lifetimes |
| S-2 | Fixed | Kashier signature now follows Kashier's documentation (previous code used the wrong key and payload). Real webhook still to be observed |
| S-3 | Fixed | Google nonce + browser binding ([google-signin-remediation.md](google-signin-remediation.md)) |
| S-4 | Fixed | OTP randomness and storage hardened |
| S-5 | Fixed | `authLimiter` added to those routes |
| S-10 | Fixed | Sentry v11 default `dataCollection` would send request bodies and stack variables; now disabled explicitly (backend + frontend) |
| S-6 | Low | Access token kept in `localStorage` |
| S-7 | Low | Per-isolate rate limiting on Workers |
| S-8 | Low | No automated tests for most security controls; the Playwright staging spec has not been run |
| S-9 | Info | No security-relevant CI pipeline (no GitHub Actions) |

## 4. Reporting and response

No incident-response runbook exists for the current system. Historical planning material is under [../archive/security-spec/](../archive/security-spec/) and [../archive/architecture-spec/](../archive/architecture-spec/) (for example the threat model); it describes an earlier design.
