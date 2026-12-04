# Authentication and Authorization

Source: `backend/src/utils/jwt.ts`, `middleware/auth.middleware.ts`, `services/auth.service.ts`, `controllers/auth.controller.ts`, `routes/auth.routes.ts`, `lib/google-id-token.ts`; frontend `src/lib/api.ts`, `src/context/AuthContext.tsx`.

## 1. Identity model

`User` (`users`): email (unique), bcrypt `password` (null for Google-only accounts), `role` (`customer`, `admin`, `super_admin`), `authProvider` (`local`, `google`), `googleId` (unique), `isEmailVerified`, `isPhoneVerified`, `isActive`. `RefreshSession` (`refresh_sessions`) stores one row per signed-in device. `OtpToken` stores hashed one-time codes and email verification tokens.

## 2. Registration and password login

- `POST /auth/register`: Zod schema requires a password of at least 8 characters with an uppercase letter, a lowercase letter and a number. Passwords are hashed with `bcryptjs` using `BCRYPT_ROUNDS` (default 10, allowed 8 to 15). Rate limited by `authLimiter`.
- `POST /auth/login`: loads the user, compares the bcrypt hash, rejects inactive accounts, then creates a session. Rate limited by `authLimiter`. There is no account lockout beyond rate limiting.

## 3. Tokens and sessions

| Item | Detail |
|---|---|
| Access token | JWT signed with `JWT_ACCESS_SECRET`, issuer `rawaqa-api`, audience `rawaqa-client`, lifetime `JWT_ACCESS_EXPIRES_IN` |
| Refresh token | JWT signed with `JWT_REFRESH_SECRET`, `jti` = session id, lifetime `JWT_REFRESH_EXPIRES_IN` |
| Defaults vs Worker config | Code defaults `24h` / `30d`; `wrangler.toml` sets `15m` / `7d` |
| Cookies | `accessToken` and `refreshToken`: `httpOnly`; `secure` and `sameSite=none` forced in production; `maxAge` fixed at 24 h and 30 d regardless of the JWT lifetimes |
| Access to the API | `accessToken` cookie, or `Authorization: Bearer` header |
| Refresh storage | Only a bcrypt hash of the refresh token is stored in `refresh_sessions` |
| Refresh rotation | `POST /auth/refresh` verifies the token and its session, issues a new pair, and replaces the stored hash. A token that does not match the stored hash revokes the session (replay detection) |
| Rate limits | `authLimiter` on register, login, google/nonce, google, refresh, forgot/reset password, send-phone-otp, verify-phone, change-password, send-email-verification, verify-email |
| Session limit | `MAX_ACTIVE_SESSIONS_PER_USER` (default 5) is checked at sign-in (`auth.service.ts`) |
| Logout | `POST /auth/logout` revokes the current session and clears cookies; `POST /auth/logout-all` revokes all |
| Listing | `GET /auth/sessions` |

The frontend keeps the access token in `localStorage` for the `Authorization` header and relies on the httpOnly refresh cookie for renewal.

## 4. Request authentication (`authenticate`)

1. Read the token from the `accessToken` cookie or the `Authorization: Bearer` header.
2. `jwt.verify` with the access secret, issuer and audience.
3. Load the user from the database on every request; reject if missing or `isActive` is false.
4. Attach the user to the request. `optionalAuth` does the same but continues anonymously on failure.

## 5. Google sign-in

`POST /auth/google/nonce` issues a single-use nonce (5 min) bound to the browser (httpOnly cookie `rawaqa_g_bind` or the `X-Google-Binding` header). `POST /auth/google` accepts `{ credential }`, which must be a **Google ID token** carrying that nonce. The backend verifies the signature against Google's published keys, the issuer, the audience (`GOOGLE_CLIENT_ID`), expiry and `email_verified === true`, consumes the challenge atomically (replays fail), then finds the user by Google subject, then by verified email, or creates a customer. Full description and the history of the original flaw: [google-signin-remediation.md](google-signin-remediation.md).

## 6. One-time codes

| Flow | Mechanism |
|---|---|
| Password reset | `POST /auth/forgot-password` with a phone number sends a 6-digit OTP by SMS (`SMS_ENABLED` and a provider are required); `POST /auth/reset-password` verifies it |
| Phone verification | `POST /auth/send-phone-otp`, `POST /auth/verify-phone` (authenticated) |
| Email verification | `POST /auth/send-email-verification` (authenticated) creates a 48-byte random token (hex), stores its SHA-256 hash, emails a link; `POST /auth/verify-email` consumes it |

OTP codes (`lib/otp.ts`): 6 digits from `crypto.getRandomValues` with rejection sampling (uniform, no `Math.random`); stored as HMAC-SHA256 keyed with `OTP_HASH_SECRET` (falls back to `JWT_REFRESH_SECRET`), so a database leak does not allow offline guessing; compared in constant time; valid 5 minutes; attempts are counted atomically and a code dies after 5 wrong tries; consumption is an atomic `UPDATE … WHERE used = false AND expiresAt > now` so two parallel submissions cannot both succeed; a new code can be requested at most once per 60 s (the password-reset endpoint hides the cooldown to avoid account enumeration). Email verification links are also consumed atomically. Codes issued before this change (unkeyed SHA-256) still verify until they expire.

## 7. Authorization

| Mechanism | Where | Effect |
|---|---|---|
| Role guard | `requireAdmin` (admin or super_admin), `requireSuperAdmin` | Applied per route or per router. All `/admin/*`, `/upload/*`, product/category/coupon writes, order status changes and `POST /checkout/confirm-delivery/:orderId` are admin-only |
| Super-admin only | `PUT /admin/users/:id/role`, `PUT /admin/customers/:id/role`, `DELETE /admin/users/:id`, `DELETE /admin/customers/:id` | Role changes and deletion |
| Ownership checks | `payment.service.ts` (payments and sessions only for the order's owner; admins may read), `checkout.controller.ts` cancel (owner or admin), order service for `GET /orders/:id` and `GET /orders/my` | Prevents reading or acting on other customers' orders |
| Guest tracking | `GET /orders/number/:orderNumber?phone=…` | Needs the matching phone; wrong phone and unknown order are indistinguishable |
| Feature flags | `FEATURE_REVIEWS`, `FEATURE_WISHLIST` | Disable route groups |

The admin UI redirects non-admins to the login page, but that is only a convenience; the API enforces the roles.

## 8. Known gaps

- Cookie lifetimes do not follow the JWT lifetimes.
- The access token is also exposed to JavaScript through `localStorage`.
- `jwt.verify` does not pin the algorithm list explicitly (the library defaults to HMAC algorithms for a string secret).
- Linking a verified Google identity to an existing local account matches on email. If a local account was registered with someone else's address and the owner never verified it, the later Google sign-in attaches to that account while its password still works.
- No automated tests cover register, login, refresh rotation, logout or OTP flows.

## Remediation update (2026-12-03)
- Role and email in `req.user` come from the database on every request; the token's role claim is ignored. HS256 is pinned.
- Access token: kept in memory only in the browser (`frontend/src/lib/auth-token.ts`); restored after reload through the httpOnly refresh cookie. The refresh token is never returned in JSON.
- Refresh tokens are stored as HMAC-SHA-256 (`hmac256:`); legacy bcrypt hashes are accepted once and then upgraded. Rotation is compare-and-swap, and reuse revokes the session.
- CORS/CSRF use an exact origin allowlist (`backend/src/lib/origin-policy.ts`) plus a Fetch-Metadata fallback.
- Google: an existing account is linked automatically only when Google is authoritative for the address. Otherwise sign-in returns `GOOGLE_LINK_REQUIRED` and the user links from the account page (`POST /api/auth/google/link`).
- Admin order and payment changes are restricted and audited (`admin_audit_logs`).
