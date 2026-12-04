/**
 * payment.service.ts — Payment Lifecycle Management
 * 
 * Handles:
 * - Payment attempt creation
 * - Payment session creation flow
 * - Webhook processing with idempotency
 * - State machine transitions
 * - Stock operations coordination
 * 
 * CONCURRENCY SAFETY:
 * All webhook processing uses FOR UPDATE row locking to serialize concurrent
 * events for the same payment. The state machine is monotonic - once a payment
 * reaches a terminal state (paid, failed, expired), it cannot regress.
 */

import { Prisma, PaymentStatus, Payment, Order } from '../generated/prisma/client';
import { prisma } from '../lib/prisma';
import { productRepository } from '../repositories/product.repository';
import { outboxRepository } from '../repositories/outbox.repository';
import { env } from '../config/env';
import { logInfo, logError, logWarn } from '../config/logger';
import {
  createPaymentSession as kashierCreateSession,
  computeWebhookFingerprint,
  KashierWebhookPayload,
  CreateSessionResponse,
  buildPaymentUrl,
} from './kashier.service';
import { writeAudit, SYSTEM_WEBHOOK } from './order-lifecycle';

// ─── Status Ordering (Monotonic State Machine) ─────────────────────────────────

/**
 * Status order for monotonic state machine.
 * Higher order = more advanced state.
 * Terminal states: paid (100), failed (90), expired (90)
 * Post-success states: refunded (110), voided (110)
 */
const STATUS_ORDER: Record<PaymentStatus, number> = {
  pending: 1,
  failed: 90,
  expired: 90,
  paid: 100,
  refunded: 110,
  voided: 110,
};

/**
 * Check if a status transition is allowed.
 * Rules:
 * 1. Forward transitions: newOrder > currentOrder
 * 2. refunded/voided can only follow paid
 */
function validateTransition(
  currentStatus: PaymentStatus,
  newStatus: PaymentStatus
): { allowed: boolean; reason: string } {
  const currentOrder = STATUS_ORDER[currentStatus];
  const newOrder = STATUS_ORDER[newStatus];

  // Special case: refunded/voided only from paid
  if (newStatus === 'refunded' || newStatus === 'voided') {
    if (currentStatus === 'paid') {
      return { allowed: true, reason: 'ok' };
    }
    return { allowed: false, reason: 'conflict' };
  }

  // Forward transitions only
  if (newOrder > currentOrder) {
    return { allowed: true, reason: 'ok' };
  }

  // Same status = no change needed
  if (newOrder === currentOrder) {
    return { allowed: false, reason: 'no_change' };
  }

  // Attempting to go backward
  return { allowed: false, reason: 'stale' };
}

/**
 * Map Kashier payment status to our PaymentStatus enum.
 */
function mapKashierStatusToPaymentStatus(kashierStatus: string): PaymentStatus | null {
  const status = kashierStatus.toUpperCase();
  switch (status) {
    case 'SUCCESS':
    case 'CAPTURED':
      return 'paid';
    case 'FAILURE':
    case 'FAILED':
    case 'DECLINED':
      return 'failed';
    case 'EXPIRED':
      return 'expired';
    case 'REFUND':
    case 'REFUNDED':
      return 'refunded';
    case 'VOID':
    case 'VOIDED':
      return 'voided';
    case 'PENDING':
      return 'pending';
    default:
      return null;
  }
}

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface CreatePaymentAttemptResult {
  payment: Payment;
  isExisting: boolean;
}

export interface PaymentSessionResult {
  paymentId: string;
  paymentUrl: string;
  kashierOrderId: string;
}

export interface WebhookResult {
  status: 'processed' | 'duplicate' | 'no_change' | 'stale' | 'conflict' | 'not_found' | 'invalid';
  httpCode: number;
  message?: string;
}

/**
 * Public base URL Kashier calls back (F-09). Kashier requires a publicly
 * reachable endpoint ("localhost or anything behind auth won't work"), so in
 * production a missing, non-https or loopback SERVER_URL is a configuration
 * error, never a silent localhost fallback.
 */
export function resolveWebhookBaseUrl(): string {
  const raw = env.SERVER_URL;
  if (env.NODE_ENV !== 'production') return (raw || 'http://localhost:4000').replace(/\/+$/, '');
  if (!raw) throw new PaymentError('SERVER_URL is not configured; cannot create a Kashier session', 'CONFIG_ERROR');
  const url = new URL(raw);
  if (url.protocol !== 'https:' || ['localhost', '127.0.0.1', '::1'].includes(url.hostname)) {
    throw new PaymentError('SERVER_URL must be a public https URL', 'CONFIG_ERROR');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// ─── Payment Attempt Creation ──────────────────────────────────────────────────

/**
 * Create a new payment attempt for an order.
 * 
 * Validations:
 * - Order must exist and belong to the user
 * - Order must not already be paid
 * - Order must not be cancelled
 * - No active pending payment exists
 * - Max attempts not exceeded
 */
export async function createPaymentAttempt(
  orderId: string,
  userId: string
): Promise<CreatePaymentAttemptResult> {
  const maxAttempts = env.MAX_PAYMENT_ATTEMPTS || 5;

  return prisma.$transaction(async (tx) => {
    // 1. Validate order
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { items: true },
    });

    if (!order) {
      throw new PaymentError('Order not found', 'NOT_FOUND');
    }

    if (order.userId !== userId) {
      throw new PaymentError('Not authorized to access this order', 'FORBIDDEN');
    }

    if (order.paymentStatus === 'paid') {
      throw new PaymentError('Order already paid', 'ALREADY_PAID');
    }

    if (order.status === 'cancelled') {
      throw new PaymentError('Cannot create payment for cancelled order', 'ORDER_CANCELLED');
    }

    // 2. Check for existing active payment
    const activePayment = await tx.payment.findFirst({
      where: { orderId, status: 'pending' },
    });

    if (activePayment && activePayment.kashierSessionId) {
      // Return existing payment with session
      return { payment: activePayment, isExisting: true };
    }

    // 3. Count attempts and enforce limit
    const attemptCount = await tx.payment.count({ where: { orderId } });
    const attemptNumber = attemptCount + 1;

    if (attemptNumber > maxAttempts) {
      throw new PaymentError(
        `Maximum payment attempts (${maxAttempts}) exceeded`,
        'MAX_ATTEMPTS_EXCEEDED'
      );
    }

    // 4. Generate unique Kashier order ID
    const kashierOrderId = `${order.orderNumber}-${attemptNumber}`;

    // 5. Create payment record
    const payment = await tx.payment.create({
      data: {
        orderId,
        attemptNumber,
        status: 'pending',
        method: 'kashier',
        amount: order.total,
        kashierOrderId,
      },
    });

    logInfo('Payment attempt created', {
      paymentId: payment.id,
      orderId,
      attemptNumber,
      kashierOrderId,
    });

    return { payment, isExisting: false };
  }, { timeout: 15000 });
}

/**
 * Create a payment session with Kashier.
 * This is called after creating the payment attempt.
 */
export async function createPaymentSessionForOrder(
  orderId: string,
  userId: string
): Promise<PaymentSessionResult> {
  // 1. Create or get existing payment attempt
  const { payment, isExisting } = await createPaymentAttempt(orderId, userId);

  // If existing payment already has a session, return it
  if (isExisting && payment.kashierSessionId) {
    // Resume with the exact URL Kashier returned; fall back to the mode-aware builder.
    const paymentUrl = payment.kashierSessionUrl || buildPaymentUrl(payment.kashierSessionId);
    return {
      paymentId: payment.id,
      paymentUrl,
      kashierOrderId: payment.kashierOrderId,
    };
  }

  // 2. Get order details for Kashier
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true },
  });

  if (!order) {
    throw new PaymentError('Order not found', 'NOT_FOUND');
  }

  // 3. Build URLs
  const clientUrl = env.CLIENT_URL;
  const serverUrl = resolveWebhookBaseUrl();
  const successUrl = `${clientUrl}/checkout/success?orderId=${orderId}`;
  const failureUrl = `${clientUrl}/checkout/failure?orderId=${orderId}`;
  const webhookUrl = `${serverUrl}/api/webhooks/kashier`;

  // 4. Call Kashier API
  let kashierResponse: CreateSessionResponse;
  try {
    kashierResponse = await kashierCreateSession({
      merchantOrderId: payment.kashierOrderId,
      amount: Number(order.total),
      currency: 'EGP',
      customerEmail: order.user?.email,
      customerPhone: order.shippingPhone || undefined,
      customerName: order.shippingRecipientName || undefined,
      successUrl,
      failureUrl,
      webhookUrl,
      description: `RAWAQA Order ${order.orderNumber}`,
    });
  } catch (err) {
    // Mark payment as failed on Kashier API error
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'failed', failedAt: new Date() },
    });

    logError('Kashier session creation failed', err, {
      paymentId: payment.id,
      orderId,
    });

    throw new PaymentError(
      `Failed to create payment session: ${(err as Error).message}`,
      'KASHIER_API_ERROR'
    );
  }

  // 5. Update payment with session ID
  await prisma.payment.update({
    where: { id: payment.id },
    data: { kashierSessionId: kashierResponse.sessionId, kashierSessionUrl: kashierResponse.paymentUrl },
  });

  logInfo('Payment session created', {
    paymentId: payment.id,
    sessionId: kashierResponse.sessionId,
    kashierOrderId: payment.kashierOrderId,
  });

  return {
    paymentId: payment.id,
    paymentUrl: kashierResponse.paymentUrl,
    kashierOrderId: payment.kashierOrderId,
  };
}

// ─── Webhook Processing ────────────────────────────────────────────────────────

/**
 * Process a Kashier webhook event.
 * 
 * Idempotency:
 * - Fingerprint-based exact duplicate detection
 * - Monotonic state machine prevents stale updates
 * - FOR UPDATE locking serializes concurrent webhooks
 * 
 * @returns WebhookResult with status and HTTP code
 */
export async function processWebhook(
  event: KashierWebhookPayload
): Promise<WebhookResult> {
  const { merchantOrderId, transactionId, paymentStatus, amount } = event;

  // Map Kashier status to our enum
  const newStatus = mapKashierStatusToPaymentStatus(paymentStatus);
  if (!newStatus) {
    logWarn('Unknown Kashier payment status', { paymentStatus, merchantOrderId });
    return { status: 'invalid', httpCode: 200, message: `Unknown status: ${paymentStatus}` };
  }

  // Compute fingerprint for idempotency
  const fingerprint = computeWebhookFingerprint(
    merchantOrderId,
    transactionId,
    paymentStatus,
    amount
  );

  return prisma.$transaction(async (tx) => {
    // 1. Check for exact duplicate
    const existingEvent = await tx.webhookEvent.findUnique({
      where: { fingerprint },
    });

    if (existingEvent?.processed) {
      logInfo('Duplicate webhook event', { fingerprint, merchantOrderId });
      return { status: 'duplicate', httpCode: 200, message: 'Event already processed' };
    }

    // 2. Find payment with FOR UPDATE lock
    const paymentRows = await tx.$queryRaw<Payment[]>`
      SELECT * FROM payments
      WHERE "kashierOrderId" = ${merchantOrderId}
      FOR UPDATE
    `;

    if (!paymentRows || paymentRows.length === 0) {
      // F-08: a validly SIGNED event for a payment we do not know will never
      // succeed on retry (404 made Kashier retry until its window closed).
      // Acknowledge it and log at error level; Kashier keeps the delivery
      // record and can resend it from the dashboard after investigation.
      logError('Signed Kashier webhook for unknown payment (acknowledged, needs investigation)', new Error('payment not found'), {
        merchantOrderId,
        transactionId,
        paymentStatus,
      });
      return { status: 'not_found', httpCode: 200, message: 'Payment not found' };
    }

    const currentPayment = paymentRows[0]!;

    // 3. Validate amount (optional security check)
    const expectedAmount = Number(currentPayment.amount);
    const receivedAmount = Number(amount);
    if (Math.abs(expectedAmount - receivedAmount) > 0.01) {
      logError('Amount mismatch in webhook', {
        expected: expectedAmount,
        received: receivedAmount,
        merchantOrderId,
      });
      // Record event but don't process
      await recordWebhookEvent(tx, fingerprint, currentPayment.id, event, true, 'amount_mismatch');
      return { status: 'invalid', httpCode: 200, message: 'Amount mismatch' };
    }

    // 3b. Validate currency (sessions are always created in EGP)
    const receivedCurrency = String(event.currency || '').toUpperCase();
    if (receivedCurrency !== 'EGP') {
      logError('Currency mismatch in webhook', { received: receivedCurrency || '(missing)', merchantOrderId });
      await recordWebhookEvent(tx, fingerprint, currentPayment.id, event, true, 'currency_mismatch');
      return { status: 'invalid', httpCode: 200, message: 'Currency mismatch' };
    }

    // 4. Validate transition
    const transition = validateTransition(currentPayment.status, newStatus);
    if (!transition.allowed) {
      // Record event for audit
      await recordWebhookEvent(tx, fingerprint, currentPayment.id, event, true, transition.reason);
      
      if (transition.reason === 'no_change') {
        return { status: 'no_change', httpCode: 200, message: 'Payment already at this status' };
      }
      if (transition.reason === 'stale') {
        return { status: 'stale', httpCode: 200, message: 'Stale event ignored' };
      }
      return { status: 'conflict', httpCode: 200, message: 'Invalid status transition' };
    }

    // 5. Get order with FOR UPDATE lock
    const orderRows = await tx.$queryRaw<Order[]>`
      SELECT * FROM orders WHERE id = ${currentPayment.orderId} FOR UPDATE
    `;
    const currentOrder = orderRows[0];

    if (!currentOrder) {
      logError('Order not found for payment', { paymentId: currentPayment.id });
      return { status: 'invalid', httpCode: 200, message: 'Order not found' };
    }

    // 6. Get order items (immutable, no lock needed)
    const orderItems = await tx.orderItem.findMany({
      where: { orderId: currentOrder.id },
    });

    // 7. Perform status-specific operations
    if (newStatus === 'paid') {
      // SUCCESS. The money was captured, so the payment row is always recorded
      // as paid. What happens to the ORDER depends on its state (F-03):
      await tx.payment.update({
        where: { id: currentPayment.id },
        data: {
          status: 'paid',
          kashierTransactionId: transactionId,
          paidAt: new Date(),
        },
      });

      const outcome = await applyPaidToOrder(tx, currentOrder, orderItems, currentPayment.id, transactionId);
      if (outcome !== 'confirmed') {
        await recordWebhookEvent(tx, fingerprint, currentPayment.id, event, false, outcome);
        logWarn('Payment SUCCESS needs manual review', { paymentId: currentPayment.id, orderId: currentOrder.id, outcome });
        return { status: 'processed', httpCode: 200, message: `Payment recorded (${outcome})` };
      }

      // Stock remains RESERVED (consistent with COD - commitStock at delivery)
      // Create outbox event
      await outboxRepository.createEvent(
        {
          aggregateType: 'Order',
          aggregateId: currentPayment.orderId,
          eventType: 'OrderPaid',
          payload: {
            orderId: currentPayment.orderId,
            orderNumber: currentOrder.orderNumber,
            paymentId: currentPayment.id,
            transactionId,
            amount: receivedAmount,
          },
        },
        tx
      );

      logInfo('Payment SUCCESS processed', {
        paymentId: currentPayment.id,
        orderId: currentPayment.orderId,
        transactionId,
      });

    } else if (newStatus === 'failed' || newStatus === 'expired') {
      // FAILURE/EXPIRED of one attempt. The order is cancelled (and its stock
      // released) only if it is still awaiting payment and no OTHER attempt is
      // still pending (NEW-04: a late FAILURE of an old attempt used to cancel
      // an order the customer was paying with a newer attempt).
      const otherPending = await tx.payment.count({
        where: { orderId: currentOrder.id, status: 'pending', id: { not: currentPayment.id } },
      });
      const awaitingPayment = currentOrder.status === 'pending' || currentOrder.status === 'pending_payment';
      if (currentOrder.paymentStatus !== 'paid' && (!awaitingPayment || otherPending > 0)) {
        await tx.payment.update({ where: { id: currentPayment.id }, data: { status: newStatus, failedAt: new Date() } });
        await recordWebhookEvent(tx, fingerprint, currentPayment.id, event, false, otherPending > 0 ? 'attempt_failed_other_pending' : 'attempt_failed_order_not_awaiting');
        return { status: 'processed', httpCode: 200, message: 'Payment attempt failed; order unchanged' };
      }
      if (currentOrder.paymentStatus !== 'paid') {
        await tx.payment.update({
          where: { id: currentPayment.id },
          data: {
            status: newStatus,
            failedAt: new Date(),
          },
        });

        // Release stock for all reserved items
        for (const item of orderItems) {
          if (item.productId && item.inventoryReserved) {
            await productRepository.releaseStock(item.productId, item.quantity, tx);
          }
        }

        // Clear inventory reserved flags
        await tx.orderItem.updateMany({
          where: { orderId: currentPayment.orderId },
          data: { inventoryReserved: false },
        });

        // Update order status
        await tx.order.update({
          where: { id: currentPayment.orderId },
          data: {
            paymentStatus: 'failed',
            status: 'cancelled',
            cancelReason: `Payment ${newStatus}`,
            cancelledAt: new Date(),
          },
        });

        // Create outbox event
        await outboxRepository.createEvent(
          {
            aggregateType: 'Order',
            aggregateId: currentPayment.orderId,
            eventType: 'OrderCancelled',
            payload: {
              orderId: currentPayment.orderId,
              orderNumber: currentOrder.orderNumber,
              reason: `payment_${newStatus}`,
            },
          },
          tx
        );

        logInfo(`Payment ${newStatus.toUpperCase()} processed`, {
          paymentId: currentPayment.id,
          orderId: currentPayment.orderId,
        });
      } else {
        // Order already paid, ignore this failure
        await recordWebhookEvent(tx, fingerprint, currentPayment.id, event, true, 'order_already_paid');
        return { status: 'conflict', httpCode: 200, message: 'Order already paid' };
      }

    } else if (newStatus === 'refunded' || newStatus === 'voided') {
      // Refund/Void: Update payment status only
      // Inventory handling for refunds is a business decision - not auto-restoring here
      await tx.payment.update({
        where: { id: currentPayment.id },
        data: { status: newStatus },
      });

      await outboxRepository.createEvent(
        {
          aggregateType: 'Payment',
          aggregateId: currentPayment.id,
          eventType: newStatus === 'refunded' ? 'PaymentRefunded' : 'PaymentVoided',
          payload: {
            paymentId: currentPayment.id,
            orderId: currentPayment.orderId,
            transactionId,
          },
        },
        tx
      );

      logInfo(`Payment ${newStatus.toUpperCase()} processed`, {
        paymentId: currentPayment.id,
        orderId: currentPayment.orderId,
      });
    }

    // 8. Record webhook event
    await recordWebhookEvent(tx, fingerprint, currentPayment.id, event, false);

    return { status: 'processed', httpCode: 200, message: 'Event processed successfully' };

  }, { timeout: 30000 });
}

export type PaidOutcome = 'confirmed' | 'recorded_order_progressed' | 'review_duplicate_payment' | 'review_late_payment_no_stock';

/**
 * Apply a verified SUCCESS to the order (F-03). Runs inside the webhook
 * transaction with the order row locked FOR UPDATE.
 *  - pending / pending_payment          -> confirmed + paid (normal)
 *  - cancelled (expired/failed before)  -> re-reserve every item atomically:
 *        all reserved -> confirmed + paid ('confirmed')
 *        any missing  -> order stays cancelled, paymentStatus=paid,
 *                        RefundRequired + PaymentRequiresReview events
 *  - already paid by another attempt    -> order unchanged; review event
 *  - any other state                    -> paymentStatus=paid only
 * An order is never confirmed without its stock secured.
 */
async function applyPaidToOrder(
  tx: Prisma.TransactionClient,
  order: Order,
  items: Array<{ id: string; productId: string | null; quantity: number; inventoryReserved: boolean }>,
  paymentId: string,
  transactionId: string
): Promise<PaidOutcome> {
  const review = async (outcome: PaidOutcome, refund: boolean) => {
    const payload = { orderId: order.id, orderNumber: order.orderNumber, paymentId, transactionId, reason: outcome };
    await outboxRepository.createEvent({ aggregateType: 'Order', aggregateId: order.id, eventType: 'PaymentRequiresReview', payload }, tx);
    if (refund) {
      await outboxRepository.createEvent({ aggregateType: 'Order', aggregateId: order.id, eventType: 'RefundRequired', payload }, tx);
    }
  };

  if (order.paymentStatus === 'paid') {
    await review('review_duplicate_payment', true);
    await writeAudit(tx, { actor: SYSTEM_WEBHOOK, action: 'payment.duplicate', targetType: 'Order', targetId: order.id, before: order as any, after: order as any, reason: `payment ${paymentId}` });
    return 'review_duplicate_payment';
  }

  if (order.status === 'cancelled') {
    const reservedNow: Array<{ productId: string; quantity: number }> = [];
    let ok = true;
    for (const item of items) {
      if (item.inventoryReserved) continue;
      if (!item.productId || !(await productRepository.reserveStock(item.productId, item.quantity, tx))) {
        ok = false;
        break;
      }
      reservedNow.push({ productId: item.productId, quantity: item.quantity });
    }
    if (!ok) {
      for (const r of reservedNow) await productRepository.releaseStock(r.productId, r.quantity, tx);
      await tx.order.update({ where: { id: order.id }, data: { paymentStatus: 'paid' } });
      await review('review_late_payment_no_stock', true);
      await writeAudit(tx, { actor: SYSTEM_WEBHOOK, action: 'payment.late_no_stock', targetType: 'Order', targetId: order.id, before: order as any, after: { status: 'cancelled', paymentStatus: 'paid' }, reason: `payment ${paymentId}` });
      return 'review_late_payment_no_stock';
    }
    await tx.orderItem.updateMany({ where: { orderId: order.id }, data: { inventoryReserved: true, reservedAt: new Date() } });
    await tx.order.update({
      where: { id: order.id },
      data: { paymentStatus: 'paid', status: 'confirmed', cancelReason: null, cancelledAt: null },
    });
    await writeAudit(tx, { actor: SYSTEM_WEBHOOK, action: 'payment.late_restocked', targetType: 'Order', targetId: order.id, before: order as any, after: { status: 'confirmed', paymentStatus: 'paid' }, reason: `payment ${paymentId}` });
    return 'confirmed';
  }

  if (order.status === 'pending' || order.status === 'pending_payment') {
    await tx.order.update({ where: { id: order.id }, data: { paymentStatus: 'paid', status: 'confirmed' } });
    return 'confirmed';
  }

  await tx.order.update({ where: { id: order.id }, data: { paymentStatus: 'paid' } });
  return 'recorded_order_progressed';
}

/**
 * Record a webhook event in the database.
 */
async function recordWebhookEvent(
  tx: Prisma.TransactionClient,
  fingerprint: string,
  paymentId: string,
  eventData: KashierWebhookPayload,
  ignored: boolean,
  ignoreReason?: string
): Promise<void> {
  await tx.webhookEvent.upsert({
    where: { fingerprint },
    create: {
      fingerprint,
      paymentId,
      eventData: eventData as any,
      processed: true,
      ignored,
      ignoreReason,
    },
    update: {
      processed: true,
      ignored,
      ignoreReason,
    },
  });
}

// ─── Payment Queries ───────────────────────────────────────────────────────────

/**
 * Get payment by ID with order ownership check.
 */
export async function getPaymentById(
  paymentId: string,
  userId: string
): Promise<Payment | null> {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { order: true },
  });

  if (!payment) return null;

  // Check ownership
  if ((payment.order as any).userId !== userId) {
    return null;
  }

  return payment;
}

/**
 * Get all payments for an order.
 *
 * Authorization is enforced in the database query to prevent IDOR:
 * - Customers only receive payments linked to their own orders.
 * - Admins and super admins may inspect any order.
 *
 * A non-owner receives an empty list, the same result as an order with no
 * payment attempts, so the endpoint does not disclose another user's order.
 */
export async function getPaymentsByOrderId(
  orderId: string,
  userId: string,
  isAdmin: boolean = false
): Promise<Payment[]> {
  return prisma.payment.findMany({
    where: {
      orderId,
      ...(isAdmin ? {} : { order: { is: { userId } } }),
    },
    orderBy: { attemptNumber: 'asc' },
  });
}

// ─── Error Classes ─────────────────────────────────────────────────────────────

export class PaymentError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}
