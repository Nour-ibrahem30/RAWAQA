# External verification blockers

Everything here needs an account, a dashboard, or an owner decision that the engineering work cannot replace. **Code work** means a change may still be needed depending on the result; **configuration** means only a setting.

## Owner decisions (business)
1. **Refund policy (F-03, F-05).** No automatic refunds are issued. A paid order that is cancelled, paid late without stock, or paid twice emits `RefundRequired` / `PaymentRequiresReview` outbox events. These are logged at warn level and emailed to `RECONCILIATION_ALERT_EMAIL` if set. Decide who refunds, how fast, and whether to automate this through Kashier's refund API.
2. **Returns after delivery.** No workflow exists. `delivered` is terminal.
3. **Outbox backlog cutoff (F-13).** Run the read-only report against a Neon branch or a read-only role, then pick `OUTBOX_DISPATCH_NOT_BEFORE`. Events older than that are never dispatched and stay in the table untouched. Only then set `JOBS_DISPATCH_ENABLED=true`.
4. **Dropping `products.color` (F-21).** It is kept on purpose. Drop it in a separate migration only after confirming `colors` holds the data.

## Kashier (test merchant)
| Item | Type | Action |
|---|---|---|
| F-10 amount unit | Verification, possible code work | One **TEST** payment (never a real customer). Compare the signed `data.amount` with `payments.amount`. If Kashier sends minor units, change the comparison in `payment.service.ts`. Until then a mismatch fails safe as `amount_mismatch`. |
| F-09 webhook URL | Configuration | Confirm `SERVER_URL` (now `https://noisy-sun-5690.nouribrahem207.workers.dev` in `wrangler.toml`) is the deployed API. Check the delivery record in Kashier's webhook module (`/docs/webhooks/manage`). |
| F-25 keys and mode | Configuration | `wrangler secret put KASHIER_SECRET_KEY`, `KASHIER_PAYMENT_API_KEY`, `KASHIER_MERCHANT_ID` and **`KASHIER_MODE`** (now mandatory). The Worker refuses to start on a test/live mismatch. |
| F-08 retry behaviour | Verification | Observe that 200 and 409 stop retries for the unknown-payment and duplicate cases. |

## Cloudflare
| Item | Type | Action |
|---|---|---|
| F-14 SMTP on Workers | Verification, possible code work | Staging Worker + SMTP sandbox on port 587/465 (port 25 is blocked). If nodemailer fails on `cloudflare:sockets`, add an HTTP email-API adapter. |
| F-14 CPU | Verification | Read CPU time from Workers Logs for checkout, webhook and the cron. The Free plan limit is 10 ms. Decide on Workers Paid ($5/mo) only after measuring. |
| Queues | Configuration | Create `rawaqa-jobs(-staging)` and `-dlq`. Deploy the jobs Worker with dispatch **disabled**. |
| Secrets | Configuration | `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` must be ≥ 32 characters, not the defaults, and different from each other. `DATABASE_URL`. Any invalid value now stops the Worker, by design. |
| Local runtime | Verification | `wrangler dev` could not run on the dev PC (out of memory). Use a machine with more RAM or the staging Worker. |

## Neon
- **F-21 drift.** Create a branch from production. Run `prisma migrate diff --from-url <branch> --to-schema prisma/schema.prisma`. Apply `20261202000000_reconcile_schema_drift` and `20261203000000_remediation_audit_log_and_claims` **to the branch first**. Never run `migrate reset` or `db push` against production. Run `migrate resolve` only with an approved plan.
- **F-13 backlog.** `npm run outbox:backlog-report` against the branch or a read-only role.

## Google Cloud
- Confirm the authorized JavaScript origins and redirect URIs for the Vercel domain.
- Test sign-in for: a new Google account; an existing gmail.com account (auto-linked); a non-Gmail account (expect `GOOGLE_LINK_REQUIRED`, then link from the account page).

## Sentry
- **F-24.** Set `NEXT_PUBLIC_SENTRY_DSN`, deploy a preview, trigger a server error and a client error, and confirm both events arrive with no cookies, bodies or authorization headers.

## SMTP provider / Vonage / Odoo
- SMTP: see F-14. Vonage: test number only (`SMS_TEST_NUMBER`). Odoo: connectivity untested and `ODOO_SYNC_ENABLED=false`.

## Vercel
- Hobby-plan terms forbid commercial use, so the Pro plan is required for the store (previous audit, Vercel Terms §4).
- Set `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME` so the image allowlist is limited to RAWAQA's own Cloudinary cloud. Set `NEXT_PUBLIC_IMAGE_HOSTS` when the R2 public domain is used.
- Pick one lockfile per app. The root lockfile was removed, and Next's "multiple lockfiles" warning should now disappear.

## GitHub
- Push the branch (owner action) so `.github/workflows/ci.yml` runs once. No secrets are required.
