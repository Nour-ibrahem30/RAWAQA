# Order, Checkout and Payment Lifecycle

Source files: `backend/src/services/checkout.service.ts`, `order.service.ts`, `payment.service.ts`, `kashier.service.ts`, `controllers/checkout.controller.ts`, `controllers/webhook.controller.ts`, `repositories/product.repository.ts`, `repositories/outbox.repository.ts`, `workers/auto-cancel.worker.ts`.

## 1. Cart

- Guests and customers can use the server cart. Cart routes use `optionalAuth`; guests send an `X-Session-ID` header. `POST /cart/merge` (authenticated) merges a guest cart into the customer's cart after login.
- The frontend also keeps a local copy in `localStorage` and falls back to it on API errors (`frontend/src/context/CartContext.tsx`).
- `GET /cart/validate` checks the cart against current prices and stock.

## 2. Checkout (`POST /api/checkout`, authenticated)

Request carries shipping data, `paymentMethod` (`cod` or `kashier`), optional `couponCode`, and an `Idempotency-Key` header (the controller generates `checkout-<userId>-<uuid>` if the header is missing). The controller accepts only `cod` and `kashier`. The Zod schema and Prisma enum also list `paymob` and `wallet`; no code implements them.

Steps in `checkout.service.ts`:

1. **Idempotency claim.** An `idempotency_keys` row with status `started` is inserted first. A repeated key with identical parameters returns the first result; a repeated key with different parameters is rejected. A unique-violation race is resolved by re-reading the key.
2. **Coupon pre-check** outside the transaction (fast path). The authoritative check is inside the transaction.
3. **One `prisma.$transaction`:**
   1. Re-read the cart.
   2. For each item, `reserveStock` runs a conditional update: `reservedQuantity += qty, availableQuantity -= qty WHERE availableQuantity >= qty`. A failed update aborts the whole checkout.
   3. Generate the order number `RWQYYYYMMDDnnnn`; a unique violation on `orderNumber` re-runs the transaction.
   4. Totals: subtotal + shipping + tax − coupon discount, never below zero. Prices come from the database, not from the browser.
   5. Coupon limits: `UPDATE coupons … WHERE usageLimit not reached`, plus a `SELECT … FOR UPDATE` on the coupon row to enforce `perUserLimit`; a `coupon_usages` row is created.
   6. Create `orders` and `order_items` (each item records `inventoryReserved`).
   7. Insert an `outbox_events` row (`OrderCreated`).
   8. Mark the idempotency key completed; clear the cart.
4. Initial status: **`pending`** for COD, **`pending_payment`** for Kashier. The response includes `requiresPaymentRedirect` for Kashier.
5. On any other error the idempotency key is cleaned up so the client can retry.

## 3. Order statuses

`pending`, `pending_payment`, `pending_odoo`, `confirmed`, `processing`, `shipped`, `delivered`, `cancelled`, `refunded`, `failed` (enum `OrderStatus`). Payment status is separate (`PaymentStatus`: `pending`, `paid`, `failed`, `expired`, `voided`, `refunded`).

`PUT /orders/:id/status` (admin) accepts any valid status. `validateStatusTransition` in `order.service.ts` only rejects unknown values; there is no enforced state machine for admins. Each change writes an outbox event.

## 4. Cancel and deliver

- `POST /checkout/cancel/:orderId` (authenticated): requires a reason; the caller must own the order or be an admin. `cancelOrder` refuses `cancelled` and `delivered` orders, releases reserved stock for items with `inventoryReserved`, sets status `cancelled` with `cancelReason` and `cancelledAt`, and writes an outbox event.
- `POST /checkout/confirm-delivery/:orderId` (**admin only**): only for orders in status `shipped`; deducts `onHandQuantity` and `reservedQuantity`, sets status `delivered` and `paymentStatus=paid` (cash collected for COD), and writes an `OrderDelivered` outbox event.

## 5. Kashier payment

1. The frontend calls `POST /payments/create-session` with the order id (authenticated).
2. `createPaymentAttempt` (in a transaction): the order must exist and belong to the caller, must not be paid or cancelled; an existing pending payment with a session is reused; the attempt count is capped by `MAX_PAYMENT_ATTEMPTS` (default 5); the Kashier order id is `<orderNumber>-<attemptNumber>`; a `payments` row is created with `status=pending`.
3. `kashier.service.ts` calls `POST {apiBaseUrl}/v3/payment/sessions`. `KASHIER_MODE` (`test` default) selects `https://test-api.kashier.io` or `https://api.kashier.io` and the matching checkout host. Success and failure URLs are `${CLIENT_URL}/checkout/success?orderId=…` and `…/failure?orderId=…` (no locale segment is added).
4. The customer pays on Kashier's hosted page.
5. Kashier calls `POST /api/webhooks/kashier` with `{ event, data }`. The controller parses it (400 if malformed), requires `x-kashier-signature` (401), verifies it with Kashier's documented scheme (HMAC-SHA256 of the sorted `data.signatureKeys`, keyed with the Payment API Key; amount, currency, merchantOrderId, status and transactionId must be signed; 401 otherwise), and maps `event` + `data.status` to an outcome. See [../integrations/kashier.md](../integrations/kashier.md).
6. `processWebhook` runs in one transaction: computes a fingerprint and ignores duplicates (`webhook_events`); loads the payment; rejects an amount that differs by more than 0.01 and any currency other than EGP; applies a forward-only status transition (stale or repeated events are acknowledged and ignored); on success sets the payment to `paid` and the order to `paymentStatus=paid`, `status=confirmed` (stock stays reserved until delivery) and inserts an outbox event `OrderPaid`; failure or expiry is ignored if the order is already paid. Webhook responses are HTTP 200 for business outcomes so Kashier does not retry them.
7. If the customer abandons payment, `auto-cancel.worker.ts` (Node only) expires Kashier orders still `pending_payment` after `KASHIER_SESSION_TIMEOUT_MINUTES` (default 30) and releases stock.

Customers can only read payments of their own orders: `getPaymentsByOrderId` adds `order: { is: { userId } }` unless the caller is an admin (covered by `payment-authorization.test.ts`).

**Observations from the code:** (a) `OrderPaid` is now handled by the background jobs (payment-received email/SMS), which re-check `paymentStatus` in the database and never change payment state. (b) `createPaymentAttempt` does not check that the order's own payment method is `kashier`. (c) No refund or void call to Kashier exists, although statuses for them do.

## 6. Background consumption of events

Outbox rows are published to Cloudflare Queues by the jobs Worker and processed idempotently (`OrderCreated`, `OrderStatusChanged`, `OrderCancelled`, `OrderDelivered`, `OrderPaid`, payment events): emails, SMS, Odoo push when `ODOO_SYNC_ENABLED`. Retries with backoff, then a dead-letter queue. On a Node host the same handlers run from `outbox.worker.ts`. See [background-jobs.md](background-jobs.md).

## 7. Order tracking

`GET /orders/number/:orderNumber` accepts optional authentication. Unauthenticated callers must supply a `phone` query parameter. A missing phone gets a 4xx error that reveals nothing about the order; a wrong phone and an unknown order both return the same 404 "Order not found or phone number does not match". Phones are normalised and compared in constant time, and the response omits the full address and phone. Authenticated customers use `GET /orders/my` and `GET /orders/:id` (ownership enforced in the service).
