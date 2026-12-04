# Email (SMTP) and SMS (Vonage)

**Status: code only; delivery never verified. SMS is in mock mode (`SMS_ENABLED=false`, `SMS_PROVIDER=mock`). No real message was sent during this work.**

## Email
- `backend/src/services/email.service.ts` (nodemailer). Active only if `SMTP_HOST` and `SMTP_USER` are set. Variables: `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- Transactional emails (order confirmation, shipped, **payment received** — new) are sent by the background jobs from outbox events, with retries, a dead-letter queue and per-event de-duplication ([../architecture/background-jobs.md](../architecture/background-jobs.md)). A delivery failure (`success: false`) is retried; "not configured" is a permanent skip.
- Email verification is sent directly from the request (`auth.service.ts`), as before.
- The new payment email HTML-escapes the customer name.
- nodemailer opens SMTP sockets; on Cloudflare Workers this depends on `nodejs_compat` socket support and is **unverified**. If it fails, use an HTTP email API instead.

## SMS
- `backend/src/services/sms.service.ts` (`@vonage/server-sdk`). Inactive unless `SMS_ENABLED=true` and `SMS_PROVIDER=vonage` with `VONAGE_API_KEY`, `VONAGE_API_SECRET`, `VONAGE_FROM_NUMBER`. `twilio` / `victorylink` are accepted by the schema but not implemented.
- Order and payment SMS go through the same idempotent background jobs.
- OTP SMS (phone verification, password reset) is sent directly; OTP generation and storage are described in [../security/authentication-and-authorization.md](../security/authentication-and-authorization.md).

## To verify (external)
Real SMTP credentials and one test email; Vonage credentials, sender ID approval for Egypt and one approved test SMS.
