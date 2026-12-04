# Google Sign-In: Vulnerability Record and Remediation (ISSUE-01)

Status: **IMPLEMENTED AND TESTED** (unit tests, working tree on `refactor/postgresql-prisma`, not committed). **Real Google sign-in is not verified**: no staging Google client is configured in the repository.

## 1. Original vulnerability

`googleAuth` tried four methods in turn: `tokeninfo?id_token`, `userinfo` with the credential as Bearer, `tokeninfo?access_token`, and finally `jwt.decode()` **without signature verification**. None checked that the token was issued for RAWAQA's client ID. Any self-made JWT with `iss: accounts.google.com` and a chosen e-mail could sign in as that user.

## 2. Remediation, pass 1: verification

`backend/src/lib/google-id-token.ts` verifies ID tokens with Web Crypto only: three base64url segments (≤ 8 KB); header `alg === 'RS256'` with a `kid`; key from Google's fixed JWKS URL `https://www.googleapis.com/oauth2/v3/certs`; RSA signature checked before any claim is read; `iss` ∈ {`https://accounts.google.com`, `accounts.google.com`}; `aud` contains `GOOGLE_CLIENT_ID` (multi-audience tokens also need `azp`); `exp`/`iat` with 60 s skew; `sub`, `email` present; `email_verified === true` (boolean only). Any failure → generic "Invalid or expired Google token"; the token is never logged. No fallbacks remain.

## 3. Remediation, pass 2 (this pass): audit and replay protection

### Independent audit results

| Check | Result |
|---|---|
| Signature, issuer, audience, expiry, email_verified | Correct; covered by tests |
| JWKS key selection by `kid` | Correct; unknown `kid` refetches at most once per 60 s (prevents kid-flooding) |
| Key caching and rotation | Cache follows `Cache-Control: max-age`; **now tested**: rotated key accepted after refetch, retired key rejected after cache expiry |
| Unverified JWT processing elsewhere | Repository search found one `jwt.decode` (dead helper `decodeToken` in `utils/jwt.ts`, unused). **Removed.** Access/refresh tokens use `jwt.verify` with issuer and audience |
| Other Google entry points | Only `POST /auth/google`. The frontend redirect fallback used `response_type=id_token token` and fell back to sending the **access token**; now `id_token` only |
| Account linking | By Google `sub`, then verified email; linking to an account bound to a different `sub` is rejected; role never taken from the token |
| Session creation / cookies | Cookies set only after the user and session are created; a failed session creation returns 500 and sets no cookie (tested) |
| Replay / login CSRF | **Missing** before this pass (a stolen ID token was reusable for about an hour). Fixed below |

### Nonce flow

```
1. Browser: POST /api/auth/google/nonce        (authLimiter)
   API: create auth_challenges row { nonceHash, bindingHash, expiresAt = now + 5 min }
        → JSON { nonce, binding }  + httpOnly cookie rawaqa_g_bind = binding
2. Browser: google.accounts.id.initialize({ client_id, nonce, … })   (One Tap)
            or redirect with response_type=id_token&nonce=<nonce>
   Google signs an ID token whose `nonce` claim = nonce
3. Browser: POST /api/auth/google { credential }   + X-Google-Binding: <binding> (sessionStorage)
4. API: verify token (§2); require `nonce` claim;
        UPDATE auth_challenges SET consumedAt = now
        WHERE nonceHash = sha256(nonce) AND bindingHash = sha256(binding)
          AND consumedAt IS NULL AND expiresAt > now      → exactly one caller wins
        then find/link/create user and create the session; binding cookie cleared
```

- Nonce and binding secret: 32 random bytes each (`crypto.randomBytes`, base64url). Only SHA-256 hashes are stored.
- Binding: the cookie, or the `X-Google-Binding` header when the browser blocks the cross-site cookie (Safari ITP; the API Worker and Vercel are on different sites). The header value lives only in the tab's `sessionStorage` and is removed after one attempt.
- Login CSRF: an attacker's token is bound to the attacker's challenge; the victim's browser does not hold that binding. Cross-origin POSTs are also blocked by the Origin check.
- `GOOGLE_NONCE_REQUIRED` (default `true`). Set `false` only for a staged rollout (§6).
- Expired challenges are deleted daily by the maintenance cron.
- New table `auth_challenges`, migration `20261201000000_add_auth_challenges_and_outbox_side_effects` (additive).

## 4. Files

`backend/src/lib/google-id-token.ts` (nonce check, constant-time compare), `backend/src/services/auth-challenge.service.ts` (new), `backend/src/services/auth.service.ts`, `backend/src/controllers/auth.controller.ts` (`googleNonce`, binding cookie/header), `backend/src/routes/auth.routes.ts` (`POST /auth/google/nonce`), `backend/src/config/env.ts` (`GOOGLE_CLIENT_ID`, `GOOGLE_NONCE_REQUIRED`), `backend/src/utils/jwt.ts` (removed `decodeToken`), `backend/src/app.ts` (CORS allows `X-Google-Binding`), `backend/prisma/schema.prisma` + migration, `frontend/src/components/auth/GoogleAuthButton.tsx`, `frontend/src/lib/api.ts`.

## 5. Tests (run 2026-12-01)

`google-auth.test.ts` (62) + `auth-challenge.test.ts` (8) = **70 passed**. Covered: valid token; invalid signature; tampered payload; unsigned `alg: none`; HS256 confusion; expired; wrong audience; wrong issuer; malformed; each missing claim; missing `kid`; unknown `kid`; key rotation and retired keys; unverified email variants; Google key service down / 503 / invalid JSON; missing configuration; nonce match / mismatch / missing; reused nonce; missing or foreign binding; concurrent redemption (one winner); expired challenge; hashes-only storage; session creation failure (no cookies); controller responses and cookie handling; no token in logs; only the JWKS URL is contacted. Google itself is mocked.

## 6. Configuration and rollout checklist

1. Google Cloud Console: Web OAuth client; authorised JavaScript origins = the storefront origins; authorised redirect URIs = `https://<site>/ar/login` and `https://<site>/en/login`.
2. Backend: `GOOGLE_CLIENT_ID` = that client ID (secret or var). Never configure a client **secret**; the flow does not need one.
3. Frontend: `NEXT_PUBLIC_GOOGLE_CLIENT_ID` = the same ID.
4. Order: apply the migration → deploy the backend with `GOOGLE_NONCE_REQUIRED=false` → deploy the frontend → set `GOOGLE_NONCE_REQUIRED=true`. (The new frontend calls `/auth/google/nonce`, which the old backend does not have; the new backend with the nonce required rejects the old frontend.)
5. Staging test: sign in with One Tap and with the redirect fallback, in Chrome and Safari; try replaying the captured `credential` (must fail).

## 7. Remaining risks

- Not verified against real Google (BLOCKED — needs a staging client ID).
- Email-based linking of an existing local account remains (verified Google email only).
- The access token is still kept in `localStorage` by the frontend (unchanged).
