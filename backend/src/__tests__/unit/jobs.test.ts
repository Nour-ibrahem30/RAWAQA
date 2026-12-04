/**
 * jobs.test.ts — Queue contracts, consumer, DLQ, dispatcher, idempotent side effects,
 * OrderPaid processing and cron routing. Prisma is an in-memory fake; providers are mocks.
 */
import { randomUUID } from 'crypto';

type Ev = { id: string; eventType: string; aggregateId: string; aggregateType: string; payload: any; processed: boolean; processedAt?: Date | null; retryCount: number; maxRetries: number; lastError?: string | null; lockedBy?: string | null; lockedUntil?: Date | null };
const mockDb = {
  events: new Map<string, Ev>(),
  effects: new Map<string, { eventId: string; effect: string; status: string }>(),
  orders: new Map<string, any>(),
};

jest.mock('../../lib/prisma', () => ({
  prisma: {
    outboxEvent: {
      findUnique: jest.fn(async ({ where }: any) => mockDb.events.get(where.id) ?? null),
      update: jest.fn(async ({ where, data }: any) => {
        const e = mockDb.events.get(where.id);
        if (!e) throw new Error('not found');
        Object.assign(e, data);
        return e;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const e = mockDb.events.get(where.id);
        if (!e || (where.processed === false && e.processed)) return { count: 0 };
        if (data.retryCount?.increment) e.retryCount += data.retryCount.increment;
        if (data.lastError !== undefined) e.lastError = data.lastError;
        return { count: 1 };
      }),
    },
    outboxSideEffect: {
      create: jest.fn(async ({ data }: any) => {
        const k = `${data.eventId}|${data.effect}`;
        if (mockDb.effects.has(k)) { const err: any = new Error('Unique constraint'); err.code = 'P2002'; throw err; }
        mockDb.effects.set(k, { ...data, updatedAt: new Date() });
        return data;
      }),
      findUnique: jest.fn(async ({ where }: any) => mockDb.effects.get(`${where.eventId_effect.eventId}|${where.eventId_effect.effect}`) ?? null),
      delete: jest.fn(async ({ where }: any) => { mockDb.effects.delete(`${where.eventId_effect.eventId}|${where.eventId_effect.effect}`); }),
      // updateMany with the filters side-effects.ts uses (eventId, effect, status, claimToken).
      updateMany: jest.fn(async ({ where, data }: any) => {
        const r = mockDb.effects.get(`${where.eventId}|${where.effect}`) as any;
        if (!r) return { count: 0 };
        if (where.status !== undefined && r.status !== where.status) return { count: 0 };
        if (where.claimToken !== undefined && r.claimToken !== where.claimToken) return { count: 0 };
        for (const [k, v] of Object.entries(data)) r[k] = (v as any)?.increment !== undefined ? (r[k] ?? 0) + (v as any).increment : v;
        r.updatedAt = new Date();
        return { count: 1 };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const r = mockDb.effects.get(`${where.eventId_effect.eventId}|${where.eventId_effect.effect}`);
        Object.assign(r!, data);
        return r;
      }),
    },
    order: {
      findUnique: jest.fn(async ({ where }: any) => mockDb.orders.get(where.id) ?? null),
      update: jest.fn(async () => ({})),
    },
  },
}));
jest.mock('../../services/email.service', () => ({
  emailService: {
    sendOrderConfirmation: jest.fn(async () => ({ success: true })),
    sendPaymentReceived: jest.fn(async () => ({ success: true })),
    sendOrderShipped: jest.fn(async () => ({ success: true })),
  },
}));
jest.mock('../../services/sms.service', () => ({
  smsService: {
    sendSMS: jest.fn(async () => ({ success: true })),
    sendOrderConfirmation: jest.fn(async () => ({ success: true })),
    sendOrderShipped: jest.fn(async () => ({ success: true })),
    sendOrderDelivered: jest.fn(async () => ({ success: true })),
    sendOrderCancelled: jest.fn(async () => ({ success: true })),
  },
}));
jest.mock('../../services/odoo.service', () => ({ odooService: { createOrder: jest.fn(), updateOrderStatus: jest.fn() } }));
jest.mock('../../config/logger', () => ({ logInfo: jest.fn(), logWarn: jest.fn(), logError: jest.fn() }));
jest.mock('../../jobs/order-expiry.job', () => ({ runOrderExpiry: jest.fn(async () => undefined) }));
jest.mock('../../jobs/maintenance.job', () => ({
  runMaintenance: jest.fn(async () => ({ challenges: 0, otpTokens: 0 })),
  checkOutboxHealth: jest.fn(async () => ({ dead: 0, stale: 0, pending: 0 })),
}));
jest.mock('../../workers/inventory-reconciliation.worker', () => ({
  inventoryReconciliationWorker: { triggerReconciliation: jest.fn(async () => undefined) },
}));

/* eslint-disable @typescript-eslint/no-var-requires */
const { emailService } = require('../../services/email.service');
const { smsService } = require('../../services/sms.service');
const { outboxRepository } = require('../../repositories/outbox.repository');
const { parseJobMessage, buildOutboxJobMessage, retryDelaySeconds } = require('../../jobs/contracts');
const { processOutboxEvent } = require('../../jobs/outbox-processor');
const { handleJobsBatch, handleDeadLetterBatch } = require('../../jobs/queue-consumer');
const { dispatchPendingOutbox, DISPATCHER_ID } = require('../../jobs/dispatcher');
const { runSideEffectOnce, SideEffectInProgressError } = require('../../jobs/side-effects');
const { runScheduled, CRONS } = require('../../jobs/scheduled');
const { runOrderExpiry } = require('../../jobs/order-expiry.job');
const { checkOutboxHealth, runMaintenance } = require('../../jobs/maintenance.job');
const { env } = require('../../config/env');

const addEvent = (eventType: string, orderId: string, over: Partial<Ev> = {}): Ev => {
  const e: Ev = { id: randomUUID(), eventType, aggregateId: orderId, aggregateType: 'Order', payload: { orderId }, processed: false, retryCount: 0, maxRetries: 5, ...over };
  mockDb.events.set(e.id, e);
  return e;
};
const addOrder = (over: any = {}) => {
  const o = { id: randomUUID(), orderNumber: 'RWQ202612010001', total: 1500, paymentStatus: 'paid', odooOrderId: null, items: [], user: { id: 'u1', firstName: 'Sara', lastName: 'Ali', phone: '01000000000', email: 'sara@example.com' }, ...over };
  mockDb.orders.set(o.id, o);
  return o;
};
const msg = (body: unknown, attempts = 1) => ({ id: randomUUID(), body, attempts, ack: jest.fn(), retry: jest.fn() });

beforeEach(() => {
  mockDb.events.clear(); mockDb.effects.clear(); mockDb.orders.clear();
  jest.clearAllMocks();
  env.ODOO_SYNC_ENABLED = false;
  // These tests cover the ENABLED processing path; FX-02 made the processor
  // fail closed, so dispatch must be switched on explicitly. The disabled
  // path is covered in dispatch-policy.test.ts.
  env.JOBS_DISPATCH_ENABLED = true;
});

describe('message contracts', () => {
  it('builds a valid versioned pointer message without business data', () => {
    const m = buildOutboxJobMessage({ id: randomUUID(), eventType: 'OrderPaid', aggregateId: 'o1' });
    expect(parseJobMessage(m).ok).toBe(true);
    expect(m.v).toBe(1);
    expect(Object.keys(m).sort()).toEqual(['aggregateId', 'correlationId', 'enqueuedAt', 'eventId', 'eventType', 'type', 'v']);
  });

  it.each([
    ['unknown version', { v: 2 }],
    ['non-uuid event id', { eventId: 'abc' }],
    ['missing event type', { eventType: undefined }],
    ['wrong type', { type: 'other' }],
  ])('rejects %s', (_n, patch) => {
    const m = { ...buildOutboxJobMessage({ id: randomUUID(), eventType: 'OrderPaid', aggregateId: 'o1' }), ...patch };
    expect(parseJobMessage(m).ok).toBe(false);
  });

  it('rejects non-objects', () => {
    expect(parseJobMessage('x').ok).toBe(false);
    expect(parseJobMessage(null).ok).toBe(false);
  });

  it('exponential backoff, capped at 15 minutes', () => {
    expect([1, 2, 3, 4, 5, 10].map(retryDelaySeconds)).toEqual([30, 60, 120, 240, 480, 900]);
  });
});

describe('OrderPaid processing', () => {
  it('sends the payment email and SMS once and marks the event processed', async () => {
    const order = addOrder();
    const e = addEvent('OrderPaid', order.id);
    expect(await processOutboxEvent(e.id)).toBe('processed');
    expect(emailService.sendPaymentReceived).toHaveBeenCalledTimes(1);
    expect(emailService.sendPaymentReceived).toHaveBeenCalledWith(expect.objectContaining({ orderNumber: order.orderNumber, amount: 1500 }));
    expect(smsService.sendSMS).toHaveBeenCalledTimes(1);
    expect(mockDb.events.get(e.id)!.processed).toBe(true);
  });

  it('duplicate delivery after success does nothing', async () => {
    const e = addEvent('OrderPaid', addOrder().id);
    await processOutboxEvent(e.id);
    expect(await processOutboxEvent(e.id)).toBe('duplicate');
    expect(emailService.sendPaymentReceived).toHaveBeenCalledTimes(1);
  });

  it('redelivery after a crash before "processed" does not resend notifications', async () => {
    const e = addEvent('OrderPaid', addOrder().id);
    await processOutboxEvent(e.id);
    mockDb.events.get(e.id)!.processed = false; // crash between side effects and markProcessed
    expect(await processOutboxEvent(e.id)).toBe('processed');
    expect(emailService.sendPaymentReceived).toHaveBeenCalledTimes(1);
    expect(smsService.sendSMS).toHaveBeenCalledTimes(1);
  });

  it('does not notify when the database says the order is not paid', async () => {
    const e = addEvent('OrderPaid', addOrder({ paymentStatus: 'pending' }).id);
    expect(await processOutboxEvent(e.id)).toBe('processed');
    expect(emailService.sendPaymentReceived).not.toHaveBeenCalled();
    expect(smsService.sendSMS).not.toHaveBeenCalled();
  });

  it('never changes payment or order status', async () => {
    const { prisma } = require('../../lib/prisma');
    await processOutboxEvent(addEvent('OrderPaid', addOrder().id).id);
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('missing order throws so the message is retried', async () => {
    const e = addEvent('OrderPaid', 'no-such-order');
    await expect(processOutboxEvent(e.id)).rejects.toThrow(/not found/);
    expect(mockDb.events.get(e.id)!.processed).toBe(false);
  });
});

describe('outbox processor states', () => {
  it('missing event → missing (never retried)', async () => {
    expect(await processOutboxEvent(randomUUID())).toBe('missing');
  });
  it('dead event → dead (no handler)', async () => {
    const e = addEvent('OrderPaid', addOrder().id, { retryCount: 5, maxRetries: 5 });
    expect(await processOutboxEvent(e.id)).toBe('dead');
    expect(emailService.sendPaymentReceived).not.toHaveBeenCalled();
  });
  it('unknown event type → processed without action', async () => {
    const e = addEvent('SomethingNew', 'x');
    expect(await processOutboxEvent(e.id)).toBe('unknown_type');
    expect(mockDb.events.get(e.id)!.processed).toBe(true);
  });
  it('OrderCreated sends confirmation once per channel', async () => {
    const e = addEvent('OrderCreated', addOrder().id);
    await processOutboxEvent(e.id);
    mockDb.events.get(e.id)!.processed = false;
    await processOutboxEvent(e.id);
    expect(emailService.sendOrderConfirmation).toHaveBeenCalledTimes(1);
    expect(smsService.sendOrderConfirmation).toHaveBeenCalledTimes(1);
  });
});

describe('side effects', () => {
  it('F-11: a failed send marks the claim failed (not deleted) so a retry sends it', async () => {
    emailService.sendPaymentReceived.mockResolvedValueOnce({ success: false, error: 'SMTP timeout' });
    const e = addEvent('OrderPaid', addOrder().id);
    await expect(processOutboxEvent(e.id)).rejects.toThrow(/Email delivery failed/);
    expect(mockDb.effects.get(`${e.id}|email.paymentReceived`)!.status).toBe('failed');
    await processOutboxEvent(e.id);
    expect(emailService.sendPaymentReceived).toHaveBeenCalledTimes(2);
    expect(mockDb.effects.get(`${e.id}|email.paymentReceived`)!.status).toBe('done');
  });

  it('"not configured" is a permanent skip, not a retry', async () => {
    smsService.sendSMS.mockResolvedValueOnce({ success: false, error: 'SMS service not configured' });
    const e = addEvent('OrderPaid', addOrder().id);
    expect(await processOutboxEvent(e.id)).toBe('processed');
  });

  it('F-11: an effect another delivery is running defers the event (throws), never reports done', async () => {
    const id = randomUUID();
    mockDb.effects.set(`${id}|x`, { eventId: id, effect: 'x', status: 'started', claimToken: 'other', updatedAt: new Date() } as any);
    const fn = jest.fn();
    await expect(runSideEffectOnce(id, 'x', fn)).rejects.toBeInstanceOf(SideEffectInProgressError);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('queue consumer', () => {
  it('acks successful, duplicate and invalid messages; retries failures with backoff', async () => {
    const ok = addEvent('OrderPaid', addOrder().id);
    const done = addEvent('OrderPaid', addOrder().id, { processed: true });
    const failing = addEvent('OrderPaid', 'no-such-order');
    const m1 = msg(buildOutboxJobMessage(ok));
    const m2 = msg(buildOutboxJobMessage(done));
    const m3 = msg({ v: 9, junk: true });
    const m4 = msg(buildOutboxJobMessage(failing), 2);

    const summary = await handleJobsBatch({ queue: 'rawaqa-jobs', messages: [m1, m2, m3, m4] });

    expect(summary).toEqual({ acked: 2, retried: 1, invalid: 1 });
    expect(m1.ack).toHaveBeenCalled();
    expect(m2.ack).toHaveBeenCalled();
    expect(m3.ack).toHaveBeenCalled();
    expect(m3.retry).not.toHaveBeenCalled();
    expect(m4.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(m4.ack).not.toHaveBeenCalled();
    expect(mockDb.events.get(failing.id)!.retryCount).toBe(1);
    expect(mockDb.events.get(failing.id)!.lastError).toMatch(/not found/);
  });

  it('the same message delivered twice in one batch has one effect', async () => {
    const e = addEvent('OrderPaid', addOrder().id);
    await handleJobsBatch({ queue: 'rawaqa-jobs', messages: [msg(buildOutboxJobMessage(e)), msg(buildOutboxJobMessage(e))] });
    expect(emailService.sendPaymentReceived).toHaveBeenCalledTimes(1);
  });

  it('DLQ marks the event dead so it is never dispatched again', async () => {
    const e = addEvent('OrderPaid', 'no-such-order', { retryCount: 4 });
    const m = msg(buildOutboxJobMessage(e), 5);
    expect(await handleDeadLetterBatch({ queue: 'rawaqa-jobs-dlq', messages: [m] })).toBe(1);
    const row = mockDb.events.get(e.id)!;
    expect(row.retryCount).toBe(row.maxRetries);
    expect(row.lastError).toMatch(/dead-lettered/);
    expect(m.ack).toHaveBeenCalled();
  });

  it('DLQ does not touch an event that was processed meanwhile', async () => {
    const e = addEvent('OrderPaid', addOrder().id, { processed: true });
    await handleDeadLetterBatch({ queue: 'rawaqa-jobs-dlq', messages: [msg(buildOutboxJobMessage(e))] });
    expect(mockDb.events.get(e.id)!.retryCount).toBe(0);
  });
});

describe('dispatcher', () => {
  beforeEach(() => { env.JOBS_DISPATCH_ENABLED = true; });
  afterEach(() => jest.restoreAllMocks());

  it('leases pending events and publishes one valid message each', async () => {
    const events = [addEvent('OrderPaid', 'o1'), addEvent('OrderCreated', 'o2')];
    jest.spyOn(outboxRepository, 'acquireLease').mockResolvedValueOnce(events).mockResolvedValue([]);
    const queue = { send: jest.fn(), sendBatch: jest.fn(async () => undefined) };
    expect(await dispatchPendingOutbox(queue)).toEqual({ dispatched: 2, failedBatches: 0 });
    const sent = (queue.sendBatch.mock.calls[0] as any)[0];
    expect(sent).toHaveLength(2);
    for (const s of sent) expect(parseJobMessage(s.body).ok).toBe(true);
    // F-12: each run leases under its own id (prefix DISPATCHER_ID).
    expect(outboxRepository.acquireLease).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^${DISPATCHER_ID}:`)), 50, 30 * 60 * 1000, { notBefore: undefined });
  });

  it('releases leases when the queue is unavailable (nothing is lost)', async () => {
    const events = [addEvent('OrderPaid', 'o1')];
    jest.spyOn(outboxRepository, 'acquireLease').mockResolvedValueOnce(events);
    const release = jest.spyOn(outboxRepository, 'releaseLeases').mockResolvedValue(undefined);
    const queue = { send: jest.fn(), sendBatch: jest.fn(async () => { throw new Error('queue down'); }) };
    expect(await dispatchPendingOutbox(queue)).toEqual({ dispatched: 0, failedBatches: 1 });
    const runId = (outboxRepository.acquireLease as jest.Mock).mock.calls[0][0];
    expect(release).toHaveBeenCalledWith([events[0]!.id], runId);
  });
});

describe('cron routing', () => {
  it('dispatch cron needs the queue binding', async () => {
    await expect(runScheduled(CRONS.DISPATCH, {})).rejects.toThrow(/JOBS_QUEUE/);
  });
  it('order expiry cron runs expiry and the health check', async () => {
    expect(await runScheduled(CRONS.ORDER_EXPIRY, {})).toBe('order_expiry');
    expect(runOrderExpiry).toHaveBeenCalled();
    expect(checkOutboxHealth).toHaveBeenCalled();
  });
  it('reconciliation is skipped while disabled', async () => {
    env.RECONCILIATION_ENABLED = false;
    expect(await runScheduled(CRONS.RECONCILIATION, {})).toBe('reconciliation_disabled');
  });
  it('maintenance cron', async () => {
    expect(await runScheduled(CRONS.MAINTENANCE, {})).toBe('maintenance');
    expect(runMaintenance).toHaveBeenCalled();
  });
  it('unknown cron is reported, not thrown', async () => {
    expect(await runScheduled('5 5 5 5 5', {})).toBe('unknown_cron');
  });
  it('cron strings match wrangler.jobs.toml', () => {
    const fs = require('fs');
    const path = require('path');
    const toml = fs.readFileSync(path.join(__dirname, '../../../wrangler.jobs.toml'), 'utf8');
    const line = toml.split('\n').find((l: string) => l.startsWith('crons ='))!;
    for (const c of Object.values(CRONS)) expect(line).toContain(`"${c}"`);
  });
});
