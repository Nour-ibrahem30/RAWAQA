/**
 * FX-02: no runtime may claim, process or send outbox events unless
 * JOBS_DISPATCH_ENABLED is exactly "true". Every external effect is a spy:
 * Prisma, the queue producer, email and SMS. Nothing real is called.
 */
export {}; // Make this file an ES module to avoid TS2451 scope conflicts
const mockPrisma = {
  $queryRaw: jest.fn(async () => []),
  outboxEvent: {
    findUnique: jest.fn(async () => null),
    update: jest.fn(async () => ({})),
    updateMany: jest.fn(async () => ({ count: 0 })),
  },
  outboxSideEffect: { create: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
  order: { findUnique: jest.fn(async () => null) },
};
jest.mock('../../lib/prisma', () => ({ prisma: mockPrisma }));
const mockEmail = { sendPaymentReceived: jest.fn(), sendOrderConfirmation: jest.fn(), send: jest.fn() };
const mockSms = { sendSMS: jest.fn(), sendOrderConfirmation: jest.fn() };
jest.mock('../../services/email.service', () => ({ emailService: mockEmail }));
jest.mock('../../services/sms.service', () => ({ smsService: mockSms }));
jest.mock('../../services/odoo.service', () => ({ odooService: {} }));
jest.mock('../../config/logger', () => ({ logInfo: jest.fn(), logWarn: jest.fn(), logError: jest.fn() }));
jest.mock('../../jobs/order-expiry.job', () => ({ runOrderExpiry: jest.fn() }));
jest.mock('../../jobs/maintenance.job', () => ({ runMaintenance: jest.fn(), checkOutboxHealth: jest.fn() }));
jest.mock('../../workers/inventory-reconciliation.worker', () => ({ inventoryReconciliationWorker: { triggerReconciliation: jest.fn() } }));

/* eslint-disable @typescript-eslint/no-var-requires */
const { env, parseEnv } = require('../../config/env');
const { isOutboxDispatchEnabled, isNodeOutboxWorkerEnabled } = require('../../jobs/dispatch-policy');
const { outboxRepository } = require('../../repositories/outbox.repository');
const { processOutboxEvent } = require('../../jobs/outbox-processor');
const { dispatchPendingOutbox } = require('../../jobs/dispatcher');
const { handleJobsBatch, handleDeadLetterBatch } = require('../../jobs/queue-consumer');
const { runScheduled, CRONS } = require('../../jobs/scheduled');
const { buildOutboxJobMessage } = require('../../jobs/contracts');
const { outboxWorker } = require('../../workers/outbox.worker');

const EVENT_ID = '00000000-0000-4000-8000-000000000001';
const message = () => ({
  id: 'm1',
  body: buildOutboxJobMessage({ id: EVENT_ID, eventType: 'OrderPaid', aggregateId: 'o1' }),
  attempts: 1,
  ack: jest.fn(),
  retry: jest.fn(),
});
const queue = () => ({ send: jest.fn(), sendBatch: jest.fn() });

/** Nothing that touches the outbox or a provider was called. */
const expectNoEffects = () => {
  expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
  expect(mockPrisma.outboxEvent.findUnique).not.toHaveBeenCalled();
  expect(mockPrisma.outboxEvent.update).not.toHaveBeenCalled();
  expect(mockPrisma.outboxEvent.updateMany).not.toHaveBeenCalled();
  expect(mockPrisma.outboxSideEffect.create).not.toHaveBeenCalled();
  for (const fn of [...Object.values(mockEmail), ...Object.values(mockSms)]) expect(fn).not.toHaveBeenCalled();
};

const saved = { dispatch: env.JOBS_DISPATCH_ENABLED, worker: env.OUTBOX_WORKER_ENABLED, db: process.env.DATABASE_URL };
afterAll(() => {
  env.JOBS_DISPATCH_ENABLED = saved.dispatch;
  env.OUTBOX_WORKER_ENABLED = saved.worker;
  outboxWorker.stop();
});
beforeEach(() => {
  jest.clearAllMocks();
  outboxWorker.stop();
});

// ─────────────────────────────────────────────────────────────────────────────
describe('FX-02 flag parsing (fail closed)', () => {
  const parse = (v?: string, w?: string) => {
    const src: Record<string, string | undefined> = { NODE_ENV: 'development' };
    if (v !== undefined) src.JOBS_DISPATCH_ENABLED = v;
    if (w !== undefined) src.OUTBOX_WORKER_ENABLED = w;
    return parseEnv(src);
  };
  it.each([
    ['missing', undefined, false],
    ['explicit "false"', 'false', false],
    ['explicit "true"', 'true', true],
    ['invalid "TRUE"', 'TRUE', false],
    ['invalid "1"', '1', false],
    ['invalid "yes"', 'yes', false],
    ['invalid " true"', ' true', false],
    ['empty string', '', false],
  ])('JOBS_DISPATCH_ENABLED %s -> %s', (_l, v, expected) => {
    expect(parse(v).JOBS_DISPATCH_ENABLED).toBe(expected);
  });

  it('OUTBOX_WORKER_ENABLED alone can never enable dispatch', () => {
    const e = parse(undefined, 'true');
    expect(e.OUTBOX_WORKER_ENABLED).toBe(true);
    expect(e.JOBS_DISPATCH_ENABLED).toBe(false);
  });

  it('policy combinations', () => {
    const cases: Array<[boolean, boolean, boolean, boolean]> = [
      // dispatch, worker -> outboxDispatch, nodeWorker
      [false, false, false, false],
      [false, true, false, false],
      [true, false, true, false],
      [true, true, true, true],
    ];
    for (const [d, w, od, nw] of cases) {
      env.JOBS_DISPATCH_ENABLED = d;
      env.OUTBOX_WORKER_ENABLED = w;
      expect([isOutboxDispatchEnabled(), isNodeOutboxWorkerEnabled()]).toEqual([od, nw]);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('FX-02 disabled: every entry point refuses work before any effect', () => {
  beforeEach(() => {
    env.JOBS_DISPATCH_ENABLED = false;
    env.OUTBOX_WORKER_ENABLED = true;
  });

  it('claim boundary: acquireLease claims nothing (no SQL issued)', async () => {
    await expect(outboxRepository.acquireLease('direct-caller', 50, 60_000)).resolves.toEqual([]);
    expectNoEffects();
  });

  it('processing boundary: a direct processOutboxEvent call does nothing', async () => {
    await expect(processOutboxEvent(EVENT_ID)).resolves.toBe('dispatch_disabled');
    expectNoEffects();
  });

  it('Cloudflare dispatcher: no lease, no queue send', async () => {
    const q = queue();
    await expect(dispatchPendingOutbox(q)).resolves.toEqual({ dispatched: 0, failedBatches: 0 });
    expect(q.sendBatch).not.toHaveBeenCalled();
    expect(q.send).not.toHaveBeenCalled();
    expectNoEffects();
  });

  it('Cloudflare cron (dispatch schedule) cannot bypass the guard', async () => {
    const q = queue();
    await expect(runScheduled(CRONS.DISPATCH, { queue: q })).resolves.toBe('dispatched');
    expect(q.sendBatch).not.toHaveBeenCalled();
    expectNoEffects();
  });

  it('Cloudflare queue consumer: message acked, nothing executed, not retried', async () => {
    const m = message();
    await expect(handleJobsBatch({ queue: 'rawaqa-jobs', messages: [m] })).resolves.toEqual({ acked: 1, retried: 0, invalid: 0 });
    expect(m.ack).toHaveBeenCalled();
    expect(m.retry).not.toHaveBeenCalled();
    expectNoEffects();
  });

  it('Cloudflare dead-letter consumer: no markDead mutation', async () => {
    const m = message();
    await expect(handleDeadLetterBatch({ queue: 'rawaqa-jobs-dlq', messages: [m] })).resolves.toBe(0);
    expect(m.ack).toHaveBeenCalled();
    expectNoEffects();
  });

  it('Node worker: start() does not start polling and claims nothing', async () => {
    const spy = jest.spyOn(global, 'setInterval');
    outboxWorker.start();
    await new Promise((r) => setImmediate(r));
    expect((outboxWorker as any).isRunning).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expectNoEffects();
  });

  it('Node worker: OUTBOX_WORKER_ENABLED=false keeps it off even with dispatch enabled', async () => {
    env.JOBS_DISPATCH_ENABLED = true;
    env.OUTBOX_WORKER_ENABLED = false;
    outboxWorker.start();
    await new Promise((r) => setImmediate(r));
    expect((outboxWorker as any).isRunning).toBe(false);
    expectNoEffects();
  });

  it('Node worker: disabling at runtime stops the next tick from claiming', async () => {
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://unit:unit@127.0.0.1:9/x';
    env.JOBS_DISPATCH_ENABLED = true;
    outboxWorker.start();
    await new Promise((r) => setImmediate(r));
    jest.clearAllMocks();
    env.JOBS_DISPATCH_ENABLED = false;
    await (outboxWorker as any).processEvents();
    expectNoEffects();
    outboxWorker.stop();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('FX-02 enabled: existing paths still run', () => {
  beforeEach(() => {
    env.JOBS_DISPATCH_ENABLED = true;
    env.OUTBOX_WORKER_ENABLED = true;
  });

  it('acquireLease issues the SKIP LOCKED lease query', async () => {
    await outboxRepository.acquireLease('run-1', 10, 60_000);
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('processOutboxEvent reads the event (missing row -> "missing")', async () => {
    await expect(processOutboxEvent(EVENT_ID)).resolves.toBe('missing');
    expect(mockPrisma.outboxEvent.findUnique).toHaveBeenCalledTimes(1);
  });

  it('Node worker starts polling', () => {
    outboxWorker.start();
    expect((outboxWorker as any).isRunning).toBe(true);
    outboxWorker.stop();
  });
});
