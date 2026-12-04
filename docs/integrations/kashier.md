# Kashier (online card payments)

**Status: code in test mode; webhook verification now matches Kashier's documented scheme (unit-tested with Kashier's published example). Live activation and a real test-mode transaction are NOT verified.** `KASHIER_MODE` defaults to `test`.

## What it is and why
Kashier is an Egyptian payment gateway. RAWAQA uses its hosted checkout so card data never touches RAWAQA servers. The customer pays on Kashier's page; Kashier reports the result by webhook.

## Where
| File | Role |
|---|---|
| `backend/src/services/kashier.service.ts` | Configuration, session creation, **webhook signature (`buildKashierSignaturePayload`, `verifyKashierWebhookSignature`)**, payload normalisation (`normalizeKashierWebhook`), fingerprint |
| `backend/src/services/payment.service.ts` | Attempts, sessions, webhook state machine (transaction, `FOR UPDATE` lock, fingerprint idempotency, amount and currency checks), ownership scoping |
| `backend/src/controllers/webhook.controller.ts`, `routes/webhook.routes.ts` | `POST /api/webhooks/kashier` |
| `backend/src/jobs/outbox-handlers.ts` | `OrderPaid` notifications (background, idempotent) |
| `backend/src/jobs/order-expiry.job.ts` | Expires abandoned Kashier orders (cron every 30 min) |

## Webhook verification (fixed in this pass)

**Finding:** the previous code computed HMAC-SHA256 over the raw request body with `KASHIER_SECRET_KEY` and read fields from the top level of the body. Kashier's documentation (<https://developers.kashier.io/docs/webhooks>) specifies a different scheme: the body is `{ event, data }`, and the signature is HMAC-SHA256 over the **sorted `data.signatureKeys`** rendered as `key=urlencoded(value)&…`, keyed with the **Payment API Key**. Real Kashier webhooks would therefore have been rejected (or, if the secret leaked, forgeable), and paid orders would have stayed `pending_payment` until the expiry job cancelled them.

Now:
1. Parse `{ event, data }`.
2. Require `x-kashier-signature` (64 hex chars); compute the documented payload from `data.signatureKeys`; HMAC with `KASHIER_PAYMENT_API_KEY`; constant-time compare. Missing key → reject (fail closed).
3. Require that `amount`, `currency`, `merchantOrderId`, `status`, `transactionId` are among the signed keys, so unsigned fields cannot be altered.
4. Branch on `data.status` (`SUCCESS`, `FAILURE`, `PENDING`), not on `event`. `pay`/`capture` → status; `refund`/`void` success → refunded/voided; `reject` success → failed; failed refunds/voids and `authorize`, `partial_refund`, `reversal` are recorded and ignored.
5. In the transaction: duplicate fingerprint → acknowledged; amount must match the payment within 0.01; **currency must be `EGP`** (new); forward-only state transitions.
6. Responses: 200 processed / ignored; **409 for an already processed event** (Kashier treats 200 and 409 as acknowledged); 400 malformed; 401 bad signature; 500 on internal errors (Kashier retries).

On `SUCCESS` the payment becomes `paid`, the order `paymentStatus=paid`, `status=confirmed`, and an `OrderPaid` outbox row is written in the same transaction. Notifications are sent later by the jobs Worker ([../architecture/background-jobs.md](../architecture/background-jobs.md)). Payment status never depends on the queue.

Test evidence: `kashier-webhook.test.ts` (19 tests) reproduces Kashier's documented digest `9610477b…09f4` for the documented payload and key `11111`, and covers tampering, wrong key, unsigned fields, normalisation and controller status codes.

## Configuration
`KASHIER_MERCHANT_ID`, `KASHIER_PAYMENT_API_KEY` (signs webhooks and sessions), `KASHIER_SECRET_KEY` (API `Authorization` header), `KASHIER_MODE` (`test` default / `live`), `KASHIER_SESSION_TIMEOUT_MINUTES` (30), `MAX_PAYMENT_ATTEMPTS` (5), `SERVER_URL` (used to build `serverWebhook = ${SERVER_URL}/api/webhooks/kashier`; **defaults to `http://localhost:4000`, so it must be set to the public API URL**). Test hosts `https://test-api.kashier.io`, `https://test-checkout.kashier.io`; live `https://api.kashier.io`, `https://checkout.kashier.io`. Also register the webhook URL in Kashier's webhook management (separate URLs for test and live mode).

## Still to verify (external)
- One real test-mode payment end to end: success, failure, duplicate delivery, and the `amount` unit in webhooks (the code compares it to the order total in EGP; Kashier's examples show both `1` and `11334`).
- Session request fields (`order`, `merchantRedirect`, `serverWebhook`, `allowedMethods`, `customer`) against Kashier's current session API.
- Live activation needs: Kashier approval, live keys as Worker secrets, `KASHIER_MODE=live`, a live webhook URL, client sign-off. Nothing here enables live payments automatically.

## Not implemented
Refund and void API calls (statuses exist; refund webhooks are processed).

## Remediation update (2026-12-03)
- Acknowledgements follow the docs: 200 or 409, **no response body**. A signed event for an unknown payment gets 200 and an error log (no endless retries). Bad signature 401, malformed 400, internal error 500.
- A late SUCCESS on a cancelled or expired order re-reserves stock. If stock is gone, the order stays cancelled with `paymentStatus=paid` and `RefundRequired` is emitted (manual refund). See `applyPaidToOrder` in `payment.service.ts`.
- A FAILURE of one attempt does not cancel an order that has another pending attempt.
- `SERVER_URL` is required and validated in production. Resuming a pending attempt uses the stored `kashierSessionUrl`.
- **Amount unit (F-10) is still unverified**: one TEST transaction is required (see `docs/project-status/EXTERNAL-VERIFICATION-BLOCKERS.md`).
