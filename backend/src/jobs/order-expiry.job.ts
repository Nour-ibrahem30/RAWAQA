/**
 * jobs/order-expiry.job.ts — Expire unpaid orders (moved verbatim from
 * workers/auto-cancel.worker.ts so it can run from a Cloudflare Cron Trigger
 * without node-cron). Behaviour is unchanged:
 *   - unpaid non-COD orders older than ORDER_AUTO_CANCEL_UNPAID_HOURS are cancelled
 *   - Kashier pending_payment orders older than KASHIER_SESSION_TIMEOUT_MINUTES are
 *     expired (payments → expired, stock released, order cancelled) unless a paid
 *     payment exists (re-checked inside the transaction against late webhooks)
 * Every change runs in a transaction and writes an outbox event.
 */
import { productRepository } from '../repositories/product.repository';
import { outboxRepository }  from '../repositories/outbox.repository';
import { prisma }            from '../lib/prisma';
import { invalidateProductsCache } from '../services/product.service';
import { env }               from '../config/env';
import { logInfo, logError, logWarn } from '../config/logger';

/** Runs both expiry passes once. Safe to run concurrently with webhooks. */
export async function runOrderExpiry(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    logInfo('Order expiry skipped - PostgreSQL not configured');
    return;
  }
  await cancelExpiredUnpaidOrders();
  await cleanupExpiredKashierPayments();
}

/**
 * Cancel unpaid non-COD orders older than ORDER_AUTO_CANCEL_UNPAID_HOURS.
 * Excludes pending_payment orders (handled separately).
 */
async function cancelExpiredUnpaidOrders(): Promise<void> {
  const hours     = env.ORDER_AUTO_CANCEL_UNPAID_HOURS || 24;
  const threshold = new Date(Date.now() - hours * 60 * 60 * 1000);

  // Find expired unpaid non-COD orders (excluding pending_payment which has its own logic)
  const expiredOrders = await prisma.order.findMany({
    where: {
      status:        { in: ['pending', 'processing'] },
      paymentStatus: 'pending',
      paymentMethod: { not: 'cod' },  // COD is always "pending" until delivery
      createdAt:     { lt: threshold },
    },
    take:    50,
    include: { items: true },
  });

  if (expiredOrders.length === 0) return;

  logWarn(`Auto-cancelling ${expiredOrders.length} unpaid orders older than ${hours}h`);

  for (const order of expiredOrders) {
    await cancelSingleOrder(order, `Auto-cancelled after ${hours}h — payment not received`);
  }

  logInfo(`Auto-cancel complete: ${expiredOrders.length} orders cancelled`);
}

/**
 * Cleanup expired Kashier payments (pending_payment orders older than timeout).
 * Uses a shorter timeout (default 30 minutes) since online payments should complete quickly.
 */
async function cleanupExpiredKashierPayments(): Promise<void> {
  const timeoutMinutes = env.KASHIER_SESSION_TIMEOUT_MINUTES || 30;
  const threshold = new Date(Date.now() - timeoutMinutes * 60 * 1000);

  // Find expired pending_payment Kashier orders
  const expiredOrders = await prisma.order.findMany({
    where: {
      status:        'pending_payment',
      paymentMethod: 'kashier',
      createdAt:     { lt: threshold },
      // Ensure no successful payment exists
      payments: {
        none: { status: 'paid' },
      },
    },
    take:    50,
    include: { items: true, payments: true },
  });

  if (expiredOrders.length === 0) return;

  logWarn(`Cleaning up ${expiredOrders.length} expired Kashier pending_payment orders`);

  for (const order of expiredOrders) {
    await expireKashierOrder(order);
  }

  logInfo(`Kashier cleanup complete: ${expiredOrders.length} orders expired`);
}

/**
 * Expire a Kashier order that has timed out.
 * Marks pending payments as expired, releases stock, cancels order.
 */
async function expireKashierOrder(order: any): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      // NEW-05: lock in the same order as the webhook (payments, then order) so
      // a concurrent SUCCESS either commits first (and we skip) or waits for us
      // (and then sees a cancelled order and re-reserves, see payment.service).
      await tx.$queryRaw`SELECT id FROM payments WHERE "orderId" = ${order.id} FOR UPDATE`;
      const freshRows = await tx.$queryRaw<Array<{ status: string; paymentStatus: string }>>`
        SELECT status, "paymentStatus" FROM orders WHERE id = ${order.id} FOR UPDATE`;
      const fresh = freshRows[0];

      // Skip if already processed or paid
      if (!fresh || 
          fresh.status === 'cancelled' || 
          fresh.status === 'confirmed' ||
          fresh.paymentStatus === 'paid') {
        return;
      }

      // Check one more time for successful payment (race with late webhook)
      const successfulPayment = await tx.payment.findFirst({
        where: { orderId: order.id, status: 'paid' },
      });

      if (successfulPayment) {
        // Late webhook succeeded - don't cancel
        logInfo(`Skipping expiration for order ${order.orderNumber} - payment succeeded`);
        return;
      }

      // Mark all pending payments as expired
      await tx.payment.updateMany({
        where: { orderId: order.id, status: 'pending' },
        data: { status: 'expired', failedAt: new Date() },
      });

      // Release inventory for each reserved item
      // Read reservation flags inside the transaction (never a stale snapshot).
      const txItems = await tx.orderItem.findMany({ where: { orderId: order.id } });
      for (const item of txItems) {
        if (item.productId && item.inventoryReserved) {
          await productRepository.releaseStock(item.productId, item.quantity, tx);
        }
      }

      // Clear inventory reserved flags
      await tx.orderItem.updateMany({
        where: { orderId: order.id },
        data: { inventoryReserved: false },
      });

      // Update order status
      await tx.order.update({
        where: { id: order.id },
        data:  {
          status:       'cancelled',
          paymentStatus: 'failed',
          cancelReason: `Payment expired after ${env.KASHIER_SESSION_TIMEOUT_MINUTES || 30} minutes`,
          cancelledAt:  new Date(),
        },
      });

      // Outbox event
      await outboxRepository.createEvent(
        {
          aggregateType: 'Order',
          aggregateId:   order.id,
          eventType:     'OrderCancelled',
          payload: {
            orderId:     order.id,
            orderNumber: order.orderNumber,
            reason:      'payment_expired',
          },
        },
        tx
      );
    }, { timeout: 30_000, maxWait: 10_000 });

    invalidateProductsCache();
    logInfo(`Expired Kashier order ${order.orderNumber}`);
  } catch (err) {
    logError(`Failed to expire Kashier order ${order.orderNumber}`, err);
  }
}

async function cancelSingleOrder(order: any, reason: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      // Re-read (and lock) the order inside the transaction. NEW-05: also skip
      // orders that were paid or moved on since the batch was selected (a
      // webhook can confirm the order between the SELECT and this transaction).
      const freshRows = await tx.$queryRaw<Array<{ status: string; paymentStatus: string }>>`
        SELECT status, "paymentStatus" FROM orders WHERE id = ${order.id} FOR UPDATE`;
      const fresh = freshRows[0];
      if (!fresh || fresh.paymentStatus !== 'pending' || !['pending', 'processing'].includes(fresh.status)) {
        return;
      }

      // Release inventory for each reserved item
      // Read reservation flags inside the transaction (never a stale snapshot).
      const txItems = await tx.orderItem.findMany({ where: { orderId: order.id } });
      for (const item of txItems) {
        if (item.productId && item.inventoryReserved) {
          await productRepository.releaseStock(item.productId, item.quantity, tx);
        }
      }

      // NEW-05: clear the reservation flags together with the release, so a
      // late payment re-reserves stock instead of trusting stale flags.
      await tx.orderItem.updateMany({
        where: { orderId: order.id },
        data: { inventoryReserved: false },
      });

      // Update order status
      await tx.order.update({
        where: { id: order.id },
        data:  {
          status:      'cancelled',
          cancelReason: reason,
          cancelledAt: new Date(),
        },
      });

      // Outbox event
      await outboxRepository.createEvent(
        {
          aggregateType: 'Order',
          aggregateId:   order.id,
          eventType:     'OrderCancelled',
          payload: {
            orderId:     order.id,
            orderNumber: order.orderNumber,
            reason:      'auto_cancel_unpaid',
          },
        },
        tx
      );
    }, { timeout: 30_000, maxWait: 10_000 });

    invalidateProductsCache();
    logInfo(`Auto-cancelled order ${order.orderNumber}`);
  } catch (err) {
    logError(`Failed to auto-cancel order ${order.orderNumber}`, err);
  }
}
