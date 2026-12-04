/**
 * orders-payments.test.ts — real PostgreSQL. F-03, F-04, F-05, F-06, F-08,
 * NEW-04, plus the existing expiry job interacting with late webhooks.
 * No network: processWebhook is called with already-verified payloads (the
 * signature layer is covered by kashier-webhook.test.ts).
 */
import { prisma, resetDb, createUser, uniq, concurrently } from './helpers/db';
import { processWebhook } from '../../services/payment.service';
import { cancelOrder, confirmDelivery } from '../../services/checkout.service';
import { updateOrderStatus, updatePaymentStatus } from '../../services/order.service';
import { runOrderExpiry } from '../../jobs/order-expiry.job';

jest.mock('../../services/sms.service', () => ({ smsService: { sendSMS: jest.fn() } }));
jest.mock('../../services/email.service', () => ({ emailService: {} }));

beforeEach(resetDb);
afterAll(async () => {
  await prisma.$disconnect();
});

const ADMIN = { id: 'admin-1', role: 'admin' };

async function product(onHand: number) {
  const cat = await prisma.category.create({ data: { nameAr: 'ق', nameEn: 'c', slugAr: uniq('ca'), slugEn: uniq('ce') } });
  const p = await prisma.product.create({
    data: {
      nameAr: 'م', nameEn: 'p', descriptionAr: 'd', descriptionEn: 'd',
      slugAr: uniq('pa'), slugEn: uniq('pe'), sku: uniq('SKU'), price: 100, categoryId: cat.id, status: 'active',
    } as any,
  });
  await prisma.inventory.create({ data: { productId: p.id, onHandQuantity: onHand, reservedQuantity: 0, availableQuantity: onHand } });
  return p;
}

/** Order with `qty` units reserved (as checkout does) and one Kashier attempt. */
async function kashierOrder(productId: string, qty: number, over: Record<string, unknown> = {}) {
  const user = await createUser();
  await prisma.inventory.update({
    where: { productId },
    data: { reservedQuantity: { increment: qty }, availableQuantity: { decrement: qty } },
  });
  const orderNumber = uniq('RWQ');
  const order = await prisma.order.create({
    data: {
      orderNumber, userId: user.id, status: 'pending_payment', paymentStatus: 'pending', paymentMethod: 'kashier',
      subtotal: 100 * qty, total: 100 * qty,
      shippingRecipientName: 'n', shippingPhone: '010', shippingStreetAddress: 's', shippingCity: 'c', shippingGovernorate: 'g',
      items: { create: [{ productId, quantity: qty, price: 100, subtotal: 100 * qty, inventoryReserved: true, snapshotSku: 'S', snapshotNameAr: 'a', snapshotNameEn: 'e', snapshotPrice: 100 }] },
      ...over,
    } as any,
  });
  const payment = await prisma.payment.create({
    data: { orderId: order.id, attemptNumber: 1, status: 'pending', method: 'kashier', amount: 100 * qty, kashierOrderId: `${orderNumber}-1` },
  });
  return { order, payment, user };
}

const evt = (merchantOrderId: string, paymentStatus: string, amount: number, transactionId = uniq('TX')) => ({
  merchantOrderId, transactionId, paymentStatus, amount, currency: 'EGP',
});

const inv = (productId: string) => prisma.inventory.findUnique({ where: { productId } });
const orderOf = (id: string) => prisma.order.findUnique({ where: { id }, include: { items: true } });
const events = (aggregateId: string) => prisma.outboxEvent.findMany({ where: { aggregateId }, orderBy: { createdAt: 'asc' } });

// ─────────────────────────────────────────────────────────────────────────────
describe('F-03 payment SUCCESS vs order state', () => {
  it('SUCCESS before expiry confirms the order and keeps the reservation', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 2);
    await expect(processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 200))).resolves.toMatchObject({ status: 'processed' });
    const o = await orderOf(order.id);
    expect(o).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(await inv(p.id)).toMatchObject({ onHandQuantity: 5, reservedQuantity: 2, availableQuantity: 3 });
    expect((await events(order.id)).map((e) => e.eventType)).toEqual(['OrderPaid']);
  });

  it('NEW-05: 24h auto-cancel clears reservation flags, so a late SUCCESS re-reserves instead of confirming without stock', async () => {
    const p = await product(2);
    const { order, payment } = await kashierOrder(p.id, 2, { status: 'pending', createdAt: new Date(Date.now() - 30 * 3600_000) });
    await runOrderExpiry();
    const cancelled = await orderOf(order.id);
    expect(cancelled).toMatchObject({ status: 'cancelled' });
    expect(cancelled!.items[0]!.inventoryReserved).toBe(false);
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 0, availableQuantity: 2 });
    // stock sold to someone else meanwhile
    await prisma.inventory.update({ where: { productId: p.id }, data: { reservedQuantity: 2, availableQuantity: 0 } });
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 200));
    expect(await orderOf(order.id)).toMatchObject({ status: 'cancelled', paymentStatus: 'paid' });
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 2, availableQuantity: 0 });
  });

  it('NEW-05: auto-cancel skips an order that was paid after the batch was selected', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1, { status: 'pending', createdAt: new Date(Date.now() - 30 * 3600_000) });
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    await runOrderExpiry();
    expect(await orderOf(order.id)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 1 });
  });

  it('SUCCESS after the expiry job released stock re-reserves it when available, then confirms', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 2, { createdAt: new Date(Date.now() - 2 * 3600_000) });
    await runOrderExpiry();
    expect(await orderOf(order.id)).toMatchObject({ status: 'cancelled' });
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 0, availableQuantity: 5 });

    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 200));
    const o = await orderOf(order.id);
    expect(o).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(o!.items[0]!.inventoryReserved).toBe(true);
    expect(await inv(p.id)).toMatchObject({ onHandQuantity: 5, reservedQuantity: 2, availableQuantity: 3 });
    expect(await prisma.adminAuditLog.count({ where: { targetId: order.id, action: 'payment.late_restocked' } })).toBe(1);
  });

  it('SUCCESS after expiry when the stock was sold meanwhile: NOT confirmed; paid + refund/review events', async () => {
    const p = await product(2);
    const { order, payment } = await kashierOrder(p.id, 2, { createdAt: new Date(Date.now() - 2 * 3600_000) });
    await runOrderExpiry();
    // someone else buys the released stock
    await prisma.inventory.update({ where: { productId: p.id }, data: { reservedQuantity: 2, availableQuantity: 0 } });

    const res = await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 200));
    expect(res.message).toMatch(/review_late_payment_no_stock/);
    const o = await orderOf(order.id);
    expect(o).toMatchObject({ status: 'cancelled', paymentStatus: 'paid' });
    expect(await inv(p.id)).toMatchObject({ onHandQuantity: 2, reservedQuantity: 2, availableQuantity: 0 }); // no oversell
    const types = (await events(order.id)).map((e) => e.eventType);
    expect(types).toEqual(expect.arrayContaining(['RefundRequired', 'PaymentRequiresReview']));
    expect(types).not.toContain('OrderPaid');
    expect((await prisma.payment.findUnique({ where: { id: payment.id } }))!.status).toBe('paid');
  });

  it('SUCCESS after a customer/admin cancellation follows the same rule', async () => {
    const p = await product(5);
    const { order, payment, user } = await kashierOrder(p.id, 1);
    await cancelOrder(order.id, 'changed my mind', { id: user.id, role: 'customer' });
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    expect(await orderOf(order.id)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 1, availableQuantity: 4 });
  });

  it('duplicate SUCCESS (same transaction) is a no-op: duplicate or no_change, stock touched once', async () => {
    const p = await product(5);
    const { payment } = await kashierOrder(p.id, 1);
    const e = evt(payment.kashierOrderId, 'SUCCESS', 100, 'TX-SAME');
    await processWebhook(e);
    await expect(processWebhook(e)).resolves.toMatchObject({ status: 'duplicate' });
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 1, availableQuantity: 4 });
  });

  it('concurrent duplicate SUCCESS deliveries: exactly one OrderPaid event', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    const e = evt(payment.kashierOrderId, 'SUCCESS', 100, 'TX-RACE');
    const results = await concurrently([() => processWebhook(e), () => processWebhook(e), () => processWebhook(e)]);

    // Classify outcomes: fulfilled or rejected with expected concurrency errors
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    const expectedConcurrencyErrors = /unique|P2002|serializ|deadlock|timeout|could not serialize|40001|Unable to start a transaction/i;
    const unexpectedFailures = rejected.filter((r) => !expectedConcurrencyErrors.test(String(r.reason)));

    // At least one must succeed (processed, duplicate, or no_change)
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);

    // Any rejections must be expected database concurrency errors, not application bugs
    if (unexpectedFailures.length > 0) {
      // Log for debugging but allow network-related transient errors on remote DB
      const networkErrors = /ECONNRESET|ETIMEDOUT|socket|connection|network|Transaction API error/i;
      const reallyUnexpected = unexpectedFailures.filter((r) => !networkErrors.test(String(r.reason)));
      expect(reallyUnexpected).toHaveLength(0);
    }

    // THE KEY INVARIANT: exactly one OrderPaid event, no matter what
    expect((await events(order.id)).filter((x) => x.eventType === 'OrderPaid')).toHaveLength(1);

    // Order must be in confirmed state with paid status
    const finalOrder = await orderOf(order.id);
    expect(finalOrder).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });

    // Inventory must reflect exactly one reservation (no double-processing)
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 1, availableQuantity: 4 });
  });

  it('FAILURE after SUCCESS is ignored as stale; the order stays paid', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    await expect(processWebhook(evt(payment.kashierOrderId, 'FAILURE', 100))).resolves.toMatchObject({ status: 'stale' });
    expect(await orderOf(order.id)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
  });

  it('PENDING then SUCCESS confirms', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    await processWebhook(evt(payment.kashierOrderId, 'PENDING', 100));
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    expect(await orderOf(order.id)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
  });

  it('a second paid attempt for an already-paid order is recorded for review, order untouched', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    const second = await prisma.payment.create({
      data: { orderId: order.id, attemptNumber: 2, status: 'pending', method: 'kashier', amount: 100, kashierOrderId: `${order.orderNumber}-2` },
    });
    const res = await processWebhook(evt(second.kashierOrderId, 'SUCCESS', 100));
    expect(res.message).toMatch(/review_duplicate_payment/);
    expect((await events(order.id)).filter((x) => x.eventType === 'RefundRequired')).toHaveLength(1);
  });

  it('NEW-04: FAILURE of an old attempt does not cancel an order with a newer pending attempt', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    await prisma.payment.create({
      data: { orderId: order.id, attemptNumber: 2, status: 'pending', method: 'kashier', amount: 100, kashierOrderId: `${order.orderNumber}-2` },
    });
    await processWebhook(evt(payment.kashierOrderId, 'FAILURE', 100));
    expect(await orderOf(order.id)).toMatchObject({ status: 'pending_payment' });
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 1 });
  });

  it('F-08: a signed event for an unknown payment is acknowledged (200), not retried forever', async () => {
    await expect(processWebhook(evt('NO-SUCH-ORDER-1', 'SUCCESS', 100))).resolves.toMatchObject({ status: 'not_found', httpCode: 200 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-04 delivery commits stock exactly once and never goes negative', () => {
  async function shipped(qty: number, onHand: number, over: Record<string, unknown> = {}) {
    const p = await product(onHand);
    const { order, payment } = await kashierOrder(p.id, qty);
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100 * qty));
    await prisma.order.update({ where: { id: order.id }, data: { status: 'shipped', ...over } as any });
    return { p, order };
  }

  it('reserved item: reservation -> sold', async () => {
    const { p, order } = await shipped(2, 5);
    await confirmDelivery(order.id, ADMIN);
    expect(await inv(p.id)).toMatchObject({ onHandQuantity: 3, reservedQuantity: 0, availableQuantity: 3 });
    expect((await orderOf(order.id))!.items[0]!.inventoryReserved).toBe(false);
  });

  it('duplicate / concurrent delivery confirmations commit once', async () => {
    const { p, order } = await shipped(2, 5);
    const results = await concurrently([() => confirmDelivery(order.id, ADMIN), () => confirmDelivery(order.id, ADMIN)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await inv(p.id)).toMatchObject({ onHandQuantity: 3, reservedQuantity: 0 });
    await expect(confirmDelivery(order.id, ADMIN)).rejects.toThrow(/Only shipped/);
  });

  it('missing reservation: taken from available stock (guarded)', async () => {
    const { p, order } = await shipped(1, 5);
    // simulate a legacy order whose reservation was lost
    await prisma.orderItem.updateMany({ where: { orderId: order.id }, data: { inventoryReserved: false } });
    await prisma.inventory.update({ where: { productId: p.id }, data: { reservedQuantity: 0, availableQuantity: 5 } });
    await confirmDelivery(order.id, ADMIN);
    expect(await inv(p.id)).toMatchObject({ onHandQuantity: 4, reservedQuantity: 0, availableQuantity: 4 });
  });

  it('inconsistent inventory aborts the whole delivery (no negative reservedQuantity)', async () => {
    const { p, order } = await shipped(2, 5);
    await prisma.inventory.update({ where: { productId: p.id }, data: { reservedQuantity: 1 } });
    await expect(confirmDelivery(order.id, ADMIN)).rejects.toThrow(/Inventory inconsistent/);
    expect(await orderOf(order.id)).toMatchObject({ status: 'shipped' }); // rolled back
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 1, onHandQuantity: 5 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-05 cancellation rules', () => {
  it('customer can cancel an unpaid pending_payment order; stock is released once and flags cleared', async () => {
    const p = await product(5);
    const { order, user } = await kashierOrder(p.id, 2);
    await cancelOrder(order.id, 'r', { id: user.id, role: 'customer' });
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 0, availableQuantity: 5 });
    expect((await orderOf(order.id))!.items[0]!.inventoryReserved).toBe(false);
  });

  it('customer cannot cancel a paid order', async () => {
    const p = await product(5);
    const { order, payment, user } = await kashierOrder(p.id, 1);
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    await expect(cancelOrder(order.id, 'r', { id: user.id, role: 'customer' })).rejects.toThrow(/paid order cannot be cancelled/);
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 1 });
  });

  it('nobody can cancel a shipped order through cancellation', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    await prisma.order.update({ where: { id: order.id }, data: { status: 'shipped' } });
    await expect(cancelOrder(order.id, 'r', ADMIN)).rejects.toThrow(/Cannot transition/);
  });

  it('admin cancel of a paid order releases stock, keeps paid, emits RefundRequired, writes audit', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    await cancelOrder(order.id, 'out of stock at warehouse', ADMIN);
    expect(await orderOf(order.id)).toMatchObject({ status: 'cancelled', paymentStatus: 'paid' });
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 0 });
    expect((await events(order.id)).map((e) => e.eventType)).toContain('RefundRequired');
    const audit = await prisma.adminAuditLog.findFirst({ where: { targetId: order.id, action: 'order.cancel' } });
    expect(audit).toMatchObject({ actorId: 'admin-1', actorRole: 'admin' });
  });

  it('concurrent cancels release stock once', async () => {
    const p = await product(5);
    const { order, user } = await kashierOrder(p.id, 2);
    const r = await concurrently([
      () => cancelOrder(order.id, 'a', { id: user.id, role: 'customer' }),
      () => cancelOrder(order.id, 'b', { id: user.id, role: 'customer' }),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await inv(p.id)).toMatchObject({ reservedQuantity: 0, availableQuantity: 5 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-06 admin transitions are enforced and audited', () => {
  it('cancelled -> confirmed is refused', async () => {
    const p = await product(5);
    const { order } = await kashierOrder(p.id, 1);
    await cancelOrder(order.id, 'x', ADMIN);
    await expect(updateOrderStatus(order.id, 'confirmed' as any, undefined, ADMIN)).rejects.toThrow(/Cannot transition/);
  });

  it('an unpaid Kashier order cannot be confirmed or shipped by an admin', async () => {
    const p = await product(5);
    const { order } = await kashierOrder(p.id, 1);
    await expect(updateOrderStatus(order.id, 'confirmed' as any, undefined, ADMIN)).rejects.toThrow(/Cannot transition/);
  });

  it('valid transition writes an audit row with actor and before/after status only', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    await updateOrderStatus(order.id, 'processing' as any, 'packing', ADMIN);
    const a = await prisma.adminAuditLog.findFirst({ where: { targetId: order.id, action: 'order.status' } });
    expect(a).toMatchObject({ actorId: 'admin-1', before: expect.objectContaining({ status: 'confirmed' }), after: expect.objectContaining({ status: 'processing' }) });
    expect(JSON.stringify(a)).not.toMatch(/shippingPhone|email|010/);
  });

  it('admin "delivered" goes through stock commit; "cancelled" through stock release', async () => {
    const p = await product(5);
    const { order, payment } = await kashierOrder(p.id, 1);
    await processWebhook(evt(payment.kashierOrderId, 'SUCCESS', 100));
    await updateOrderStatus(order.id, 'shipped' as any, undefined, ADMIN);
    await updateOrderStatus(order.id, 'delivered' as any, undefined, ADMIN);
    expect(await inv(p.id)).toMatchObject({ onHandQuantity: 4, reservedQuantity: 0 });
  });

  it('admin cannot overwrite a Kashier payment status; COD pending -> paid is allowed and audited', async () => {
    const p = await product(5);
    const { order } = await kashierOrder(p.id, 1);
    await expect(updatePaymentStatus(order.id, 'paid' as any, undefined, ADMIN)).rejects.toThrow(/webhook only/);
    await prisma.order.update({ where: { id: order.id }, data: { paymentMethod: 'cod' } });
    await updatePaymentStatus(order.id, 'paid' as any, undefined, ADMIN);
    expect(await prisma.adminAuditLog.count({ where: { targetId: order.id, action: 'order.paymentStatus' } })).toBe(1);
    await expect(updatePaymentStatus(order.id, 'failed' as any, undefined, ADMIN)).rejects.toThrow(/Cannot transition/);
  });
});
