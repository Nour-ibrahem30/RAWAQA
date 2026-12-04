/**
 * jobs/outbox-handlers.ts — Business handlers for outbox events
 * =============================================================================
 * Shared by the Node polling worker (workers/outbox.worker.ts) and the Cloudflare
 * Queue consumer (jobs/queue-consumer.ts), so both runtimes behave identically.
 *
 * Every external side effect goes through the claim table (side-effects.ts), so
 * a redelivered event cannot send the same email/SMS or ERP call twice, and an
 * in-progress or failed effect is retried instead of being lost (F-11).
 * Independent effects of one event run in a batch: a failed email does not
 * stop the SMS, and vice versa.
 *
 * F-13: customer notifications (email/SMS) are NOT sent for events older than
 * OUTBOX_NOTIFY_MAX_AGE_HOURS; the skip is recorded as 'skipped_stale' so the
 * decision is auditable. ERP (Odoo) sync is not age-limited.
 *
 * These handlers never change payment status. Payment state is written only by
 * the signed webhook inside its database transaction (payment.service.ts).
 * =============================================================================
 */
import { odooService } from '../services/odoo.service';
import { smsService } from '../services/sms.service';
import { emailService } from '../services/email.service';
import { prisma } from '../lib/prisma';
import { env } from '../config/env';
import { createEffectBatch, markSideEffectSkippedStale, runSideEffectOnce, requireDelivered } from './side-effects';
import { jobInfo, jobWarn } from './job-log';

export interface OutboxEventRecord {
  id: string;
  eventType: string;
  aggregateId: string;
  payload: unknown;
  createdAt?: Date;
}

const payloadOf = (event: OutboxEventRecord): Record<string, unknown> =>
  event.payload && typeof event.payload === 'object' ? (event.payload as Record<string, unknown>) : {};

const orderIdOf = (event: OutboxEventRecord): string => {
  const p = payloadOf(event);
  const id = typeof p.orderId === 'string' ? p.orderId : event.aggregateId;
  if (!id) throw new Error(`Event ${event.id} has no orderId`);
  return id;
};

const userSelect = { id: true, firstName: true, lastName: true, phone: true, email: true } as const;

/** True when a customer notification for this event would be stale (F-13). */
export const isNotificationStale = (event: OutboxEventRecord, nowMs: number = Date.now()): boolean => {
  if (!event.createdAt) return false;
  return nowMs - event.createdAt.getTime() > env.OUTBOX_NOTIFY_MAX_AGE_HOURS * 3600_000;
};

/**
 * Run a customer notification through the batch unless the event is stale,
 * in which case the skip is recorded instead.
 */
const notify = async (
  batch: ReturnType<typeof createEffectBatch>,
  event: OutboxEventRecord,
  effect: string,
  fn: () => Promise<void>
): Promise<void> => {
  if (isNotificationStale(event)) {
    await markSideEffectSkippedStale(event.id, effect, `event older than ${env.OUTBOX_NOTIFY_MAX_AGE_HOURS}h`);
    jobWarn('Stale customer notification skipped', { job: 'outbox', eventId: event.id, eventType: event.eventType, outcome: 'skipped_stale' });
    return;
  }
  await batch.run(effect, fn);
};

// ─── OrderCreated ────────────────────────────────────────────────────────────
async function handleOrderCreated(event: OutboxEventRecord): Promise<void> {
  const orderId = orderIdOf(event);
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: { select: userSelect }, items: true },
  });
  if (!order) throw new Error(`Order ${orderId} not found`);
  const batch = createEffectBatch(event.id);

  if (env.ODOO_SYNC_ENABLED) {
    await batch.run('odoo.createOrder', async () => {
      if (order.odooOrderId) return; // already linked
      const result = await odooService.createOrder(order as any);
      if (!result.success || !result.odooOrderId) throw new Error('Odoo createOrder failed');
      const odooId = typeof result.odooOrderId === 'string'
        ? parseInt(result.odooOrderId, 10) || null
        : (result.odooOrderId as number | null);
      await prisma.order.update({ where: { id: orderId }, data: { odooOrderId: odooId, odooSyncedAt: new Date() } });
    });
  }

  const user = order.user;
  if (user?.phone) {
    await notify(batch, event, 'sms.orderConfirmation', async () => {
      requireDelivered(await smsService.sendOrderConfirmation(user.phone!, order.orderNumber, Number(order.total)), 'SMS');
    });
  }
  if (user?.email) {
    await notify(batch, event, 'email.orderConfirmation', async () => {
      requireDelivered(
        await emailService.sendOrderConfirmation({
          email: user.email,
          firstName: user.firstName || 'Customer',
          orderNumber: order.orderNumber,
          total: Number(order.total),
          items: order.items.map((i) => ({ nameAr: i.snapshotNameAr || '', quantity: i.quantity, price: Number(i.price) })),
        }),
        'Email'
      );
    });
  }
  batch.finish();
}

// ─── OrderStatusChanged ──────────────────────────────────────────────────────
async function handleOrderStatusChanged(event: OutboxEventRecord): Promise<void> {
  const orderId = orderIdOf(event);
  const newStatus = String(payloadOf(event).newStatus ?? '');
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: { select: userSelect } },
  });
  if (!order) return;
  const batch = createEffectBatch(event.id);
  const user = order.user;

  if (user?.phone) {
    if (newStatus === 'shipped') {
      await notify(batch, event, 'sms.orderShipped', async () => {
        requireDelivered(await smsService.sendOrderShipped(user.phone!, order.orderNumber, undefined), 'SMS');
      });
    } else if (newStatus === 'delivered') {
      await notify(batch, event, 'sms.orderDelivered', async () => {
        requireDelivered(await smsService.sendOrderDelivered(user.phone!, order.orderNumber), 'SMS');
      });
    } else if (newStatus === 'cancelled') {
      await notify(batch, event, 'sms.orderCancelled', async () => {
        requireDelivered(await smsService.sendOrderCancelled(user.phone!, order.orderNumber), 'SMS');
      });
    }
  }

  // Previous behaviour sent the "shipped" email only when the user also had a phone; kept.
  if (newStatus === 'shipped' && user?.phone && user.email) {
    await notify(batch, event, 'email.orderShipped', async () => {
      requireDelivered(
        await emailService.sendOrderShipped({
          email: user.email,
          firstName: user.firstName || '',
          orderNumber: order.orderNumber,
          trackingNumber: undefined, // no tracking column on orders (same as before)
        }),
        'Email'
      );
    });
  }

  if (env.ODOO_SYNC_ENABLED && order.odooOrderId && newStatus) {
    await batch.run('odoo.updateOrderStatus', async () => {
      await odooService.updateOrderStatus(String(order.odooOrderId), newStatus);
    });
  }
  batch.finish();
}

// ─── OrderCancelled / OrderDelivered ─────────────────────────────────────────
async function handleOrderCancelled(event: OutboxEventRecord): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderIdOf(event) },
    include: { user: { select: { phone: true } } },
  });
  const phone = order?.user?.phone;
  if (!order || !phone) return;
  const batch = createEffectBatch(event.id);
  await notify(batch, event, 'sms.orderCancelled', async () => {
    requireDelivered(await smsService.sendOrderCancelled(phone, order.orderNumber), 'SMS');
  });
  batch.finish();
}

async function handleOrderDelivered(event: OutboxEventRecord): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderIdOf(event) },
    include: { user: { select: { phone: true } } },
  });
  const phone = order?.user?.phone;
  if (!order || !phone) return;
  const batch = createEffectBatch(event.id);
  await notify(batch, event, 'sms.orderDelivered', async () => {
    requireDelivered(await smsService.sendOrderDelivered(phone, order.orderNumber), 'SMS');
  });
  batch.finish();
}

// ─── OrderPaid (written by the verified Kashier webhook transaction) ─────────
async function handleOrderPaid(event: OutboxEventRecord): Promise<void> {
  const orderId = orderIdOf(event);
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: { select: userSelect } },
  });
  if (!order) throw new Error(`Order ${orderId} not found`);

  // The database is authoritative. Notify only if the order really is paid now.
  if (order.paymentStatus !== 'paid') {
    jobWarn('OrderPaid event for an order that is not paid; notifications skipped', {
      job: 'outbox', eventId: event.id, eventType: event.eventType, outcome: 'skipped_not_paid',
    });
    return;
  }

  const batch = createEffectBatch(event.id);
  const user = order.user;
  const amount = Number(order.total);
  if (user?.email) {
    await notify(batch, event, 'email.paymentReceived', async () => {
      requireDelivered(
        await emailService.sendPaymentReceived({
          email: user.email,
          firstName: user.firstName || 'Customer',
          orderNumber: order.orderNumber,
          amount,
        }),
        'Email'
      );
    });
  }
  if (user?.phone) {
    await notify(batch, event, 'sms.paymentReceived', async () => {
      requireDelivered(
        await smsService.sendSMS(user.phone!, `تم استلام دفعتك لطلب روقة رقم ${order.orderNumber} بمبلغ ${amount.toFixed(2)} جنيه.`),
        'SMS'
      );
    });
  }
  if (env.ODOO_SYNC_ENABLED && order.odooOrderId) {
    await batch.run('odoo.markPaid', async () => {
      await odooService.updateOrderStatus(String(order.odooOrderId), 'confirmed');
    });
  }
  batch.finish();
}

// ─── Operator attention (F-03 / F-05): manual refund or review needed ────────
async function handleNeedsOperator(event: OutboxEventRecord): Promise<void> {
  // No automatic refund (business decision). Logged at warn level so it is
  // visible in Workers Logs / Sentry; the event row stays as the record.
  jobWarn('Operator action required', {
    job: 'outbox', eventId: event.id, eventType: event.eventType, outcome: String(payloadOf(event).reason ?? 'review'),
  });
  if (env.RECONCILIATION_ALERT_EMAIL) {
    await runSideEffectOnce(event.id, 'email.operatorAlert', async () => {
      const p = payloadOf(event);
      requireDelivered(
        await emailService.send({
          to: env.RECONCILIATION_ALERT_EMAIL!,
          subject: `[RAWAQA] ${event.eventType}: order ${String(p.orderNumber ?? p.orderId ?? '')}`,
          html: `<p>${event.eventType} (${String(p.reason ?? '')}) for order ${String(p.orderNumber ?? p.orderId ?? '')}. Review it in the admin dashboard and Kashier.</p>`,
        }),
        'Email'
      );
    });
  }
}

// ─── Informational events ────────────────────────────────────────────────────
async function handleInformational(event: OutboxEventRecord): Promise<void> {
  jobInfo('Informational event acknowledged', { job: 'outbox', eventId: event.id, eventType: event.eventType, outcome: 'noop' });
}

export const OUTBOX_HANDLERS: Record<string, (event: OutboxEventRecord) => Promise<void>> = {
  OrderCreated: handleOrderCreated,
  OrderStatusChanged: handleOrderStatusChanged,
  OrderCancelled: handleOrderCancelled,
  OrderDelivered: handleOrderDelivered,
  OrderPaid: handleOrderPaid,
  RefundRequired: handleNeedsOperator,
  PaymentRequiresReview: handleNeedsOperator,
  PaymentStatusChanged: handleInformational,
  PaymentRefunded: handleInformational,
  PaymentVoided: handleInformational,
};

export const handleOutboxEvent = async (event: OutboxEventRecord): Promise<'handled' | 'unknown_type'> => {
  const handler = OUTBOX_HANDLERS[event.eventType];
  if (!handler) {
    jobWarn('Unknown outbox event type; marked processed without action', {
      job: 'outbox', eventId: event.id, eventType: event.eventType, outcome: 'unknown_type',
    });
    return 'unknown_type';
  }
  await handler(event);
  return 'handled';
};
