/**
 * jobs-outbox.test.ts — real PostgreSQL. F-11 (side-effect race), F-12 (lease
 * races), F-13 (activation cutoff + stale notifications). Email/SMS providers
 * are mocked: nothing is ever sent.
 */
import { prisma, resetDb, createUser, uniq, concurrently } from './helpers/db';

const emailCalls: string[] = [];
let emailBehaviour: () => Promise<{ success: boolean; error?: string }> = async () => ({ success: true });
jest.mock('../../services/email.service', () => ({
  emailService: {
    sendPaymentReceived: jest.fn(async (p: any) => { emailCalls.push(p.orderNumber); return emailBehaviour(); }),
    send: jest.fn(async () => ({ success: true })),
  },
}));
const smsCalls: string[] = [];
jest.mock('../../services/sms.service', () => ({
  smsService: { sendSMS: jest.fn(async (_to: string, text: string) => { smsCalls.push(text); return { success: true }; }) },
}));
jest.mock('../../services/odoo.service', () => ({ odooService: {} }));

import { processOutboxEvent } from '../../jobs/outbox-processor';
import { runSideEffectOnce, SideEffectInProgressError, CLAIM_LEASE_MS } from '../../jobs/side-effects';
import { outboxRepository } from '../../repositories/outbox.repository';
import { dispatchPendingOutbox } from '../../jobs/dispatcher';
import { handleJobsBatch } from '../../jobs/queue-consumer';
import { buildOutboxJobMessage } from '../../jobs/contracts';
import { env } from '../../config/env';

beforeEach(async () => {
  await resetDb();
  emailCalls.length = 0;
  smsCalls.length = 0;
  emailBehaviour = async () => ({ success: true });
  (env as any).JOBS_DISPATCH_ENABLED = true;
  (env as any).OUTBOX_DISPATCH_NOT_BEFORE = undefined;
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function paidOrderEvent(createdAt?: Date) {
  const user = await createUser({ phone: '+201001234567' });
  const order = await prisma.order.create({
    data: {
      orderNumber: uniq('RWQ'), userId: user.id, status: 'confirmed', paymentStatus: 'paid', paymentMethod: 'kashier',
      subtotal: 100, total: 100, shippingRecipientName: 'n', shippingPhone: '0', shippingStreetAddress: 's', shippingCity: 'c', shippingGovernorate: 'g',
    } as any,
  });
  const event = await prisma.outboxEvent.create({
    data: { aggregateType: 'Order', aggregateId: order.id, eventType: 'OrderPaid', payload: { orderId: order.id }, ...(createdAt ? { createdAt } : {}) },
  });
  return { order, event };
}

async function plainEvents(n: number, createdAt?: Date) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const e = await prisma.outboxEvent.create({
      data: { aggregateType: 'Order', aggregateId: uniq('o'), eventType: 'PaymentStatusChanged', payload: {}, ...(createdAt ? { createdAt } : {}) },
    });
    ids.push(e.id);
  }
  return ids;
}

// ─────────────────────────────────────────────────────────────────────────────
describe('F-11 side-effect claims', () => {
  it('reproduction of the original race: the email is NOT lost and ends delivered exactly once', async () => {
    const { event } = await paidOrderEvent();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    // Delivery A: SMTP hangs, then fails.
    emailBehaviour = async () => { await gate; return { success: false, error: 'SMTP timeout' }; };
    const a = processOutboxEvent(event.id).then(() => 'A:ok', (e) => `A:${e.message}`);
    // Wait until A holds the claim.
    for (let i = 0; i < 100; i++) {
      if (await prisma.outboxSideEffect.findFirst({ where: { eventId: event.id, effect: 'email.paymentReceived' } })) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    // Delivery B arrives while A is sending: must defer, must NOT mark processed.
    await expect(processOutboxEvent(event.id)).rejects.toBeInstanceOf(SideEffectInProgressError);
    expect((await prisma.outboxEvent.findUnique({ where: { id: event.id } }))!.processed).toBe(false);
    release();
    expect(await a).toMatch(/A:.*SMTP timeout/);
    const claim = await prisma.outboxSideEffect.findFirst({ where: { eventId: event.id, effect: 'email.paymentReceived' } });
    expect(claim).toMatchObject({ status: 'failed', lastError: expect.stringContaining('SMTP timeout') });

    // Queue retry: provider recovered.
    emailBehaviour = async () => ({ success: true });
    await expect(processOutboxEvent(event.id)).resolves.toBe('processed');
    expect(emailCalls).toHaveLength(2); // one failed attempt + one success
    expect(await prisma.outboxSideEffect.findFirst({ where: { eventId: event.id, effect: 'email.paymentReceived' } })).toMatchObject({ status: 'done', attempts: 2 });
    // SMS was not blocked by the email failure and was sent once.
    expect(smsCalls).toHaveLength(1);
    await expect(processOutboxEvent(event.id)).resolves.toBe('duplicate');
    expect(emailCalls).toHaveLength(2);
  });

  it('a failing email does not prevent the SMS (independent effects)', async () => {
    const { event } = await paidOrderEvent();
    emailBehaviour = async () => ({ success: false, error: 'SMTP down' });
    await expect(processOutboxEvent(event.id)).rejects.toThrow(/SMTP down/);
    expect(smsCalls).toHaveLength(1);
    const effects = await prisma.outboxSideEffect.findMany({ where: { eventId: event.id } });
    expect(Object.fromEntries(effects.map((e) => [e.effect, e.status]))).toEqual({ 'email.paymentReceived': 'failed', 'sms.paymentReceived': 'done' });
  });

  it('a crashed claim (started, older than the lease) is taken over by exactly one of two concurrent deliveries', async () => {
    const { event } = await paidOrderEvent();
    await prisma.outboxSideEffect.create({ data: { eventId: event.id, effect: 'x', status: 'started', claimToken: 'dead', attempts: 1 } });
    // The owner "crashed" longer ago than the lease (real clock, backdated row).
    const past = new Date(Date.now() - CLAIM_LEASE_MS - 60_000);
    await prisma.$executeRaw`UPDATE outbox_side_effects SET "updatedAt" = ${past} WHERE "eventId" = ${event.id} AND effect = 'x'`;
    let runs = 0;
    const fn = async () => { runs++; await new Promise((r) => setTimeout(r, 50)); };
    const r = await concurrently([
      () => runSideEffectOnce(event.id, 'x', fn),
      () => runSideEffectOnce(event.id, 'x', fn),
    ]);
    // Exactly one execution; the other delivery either deferred (in progress)
    // or arrived after completion (skipped_done), depending on timing.
    expect(runs).toBe(1);
    const values = r.map((x) => (x.status === 'fulfilled' ? x.value : (x.reason as Error).name));
    expect(values.filter((v) => v === 'executed')).toHaveLength(1);
    expect(values.every((v) => ['executed', 'skipped_done', 'SideEffectInProgressError'].includes(v))).toBe(true);
  });

  it('the queue consumer defers an in-progress event without counting a failure', async () => {
    const { event } = await paidOrderEvent();
    await prisma.outboxSideEffect.create({ data: { eventId: event.id, effect: 'email.paymentReceived', status: 'started', claimToken: 'other', attempts: 1 } });
    const msg = { id: 'm1', body: buildOutboxJobMessage(event), attempts: 1, ack: jest.fn(), retry: jest.fn() };
    await handleJobsBatch({ queue: 'rawaqa-jobs', messages: [msg] });
    expect(msg.retry).toHaveBeenCalled();
    expect(msg.ack).not.toHaveBeenCalled();
    expect((await prisma.outboxEvent.findUnique({ where: { id: event.id } }))!.retryCount).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-12 lease acquisition', () => {
  it('fully overlapping concurrent leases never share a row', async () => {
    await plainEvents(30);
    const [r1, r2, r3] = await Promise.all([
      outboxRepository.acquireLease('run-1', 20, 60_000),
      outboxRepository.acquireLease('run-2', 20, 60_000),
      outboxRepository.acquireLease('run-3', 20, 60_000),
    ]);
    const all = [...r1, ...r2, ...r3].map((e) => e.id);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(30);
  });

  it('partially overlapping runs: a later run only gets rows nobody holds', async () => {
    const first = await plainEvents(3);
    const r1 = await outboxRepository.acquireLease('run-1', 50, 60_000);
    await plainEvents(1);
    const r2 = await outboxRepository.acquireLease('run-2', 50, 60_000);
    expect(r1.map((e) => e.id).sort()).toEqual([...first].sort());
    expect(r2).toHaveLength(1);
    expect(first).not.toContain(r2[0]!.id);
  });

  it('expired leases are re-acquired; processed and dead rows never are', async () => {
    const [a, b, c] = await plainEvents(3);
    await outboxRepository.acquireLease('crashed', 1, 1); // a: lease of 1 ms, worker "crashes"
    await prisma.outboxEvent.update({ where: { id: b! }, data: { processed: true } });
    await prisma.outboxEvent.update({ where: { id: c! }, data: { retryCount: 5, maxRetries: 5 } });
    await new Promise((r) => setTimeout(r, 10));
    const r = await outboxRepository.acquireLease('next', 10, 60_000);
    expect(r.map((e) => e.id)).toEqual([a]);
  });

  it('queue send failure releases this run\'s leases (nothing lost); a duplicate delivery is harmless', async () => {
    const ids = await plainEvents(2);
    const failing = { send: jest.fn(), sendBatch: jest.fn(async () => { throw new Error('queue down'); }) };
    await expect(dispatchPendingOutbox(failing)).resolves.toMatchObject({ dispatched: 0, failedBatches: 1 });
    const rows = await prisma.outboxEvent.findMany({ where: { id: { in: ids } } });
    expect(rows.every((r) => r.lockedBy === null)).toBe(true);

    const sent: any[] = [];
    const ok = { send: jest.fn(), sendBatch: jest.fn(async (m: any[]) => { sent.push(...m); }) };
    await dispatchPendingOutbox(ok);
    expect(sent).toHaveLength(2);
    // the same message delivered twice processes once
    const msg = (body: unknown) => ({ id: uniq('m'), body, attempts: 1, ack: jest.fn(), retry: jest.fn() });
    await handleJobsBatch({ queue: 'q', messages: [msg(sent[0].body), msg(sent[0].body)] });
    expect((await prisma.outboxEvent.findUnique({ where: { id: sent[0].body.eventId } }))!.processed).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-13 historical backlog', () => {
  it('the dispatcher does nothing unless JOBS_DISPATCH_ENABLED=true', async () => {
    (env as any).JOBS_DISPATCH_ENABLED = false;
    await plainEvents(3);
    const q = { send: jest.fn(), sendBatch: jest.fn() };
    await expect(dispatchPendingOutbox(q)).resolves.toEqual({ dispatched: 0, failedBatches: 0 });
    expect(q.sendBatch).not.toHaveBeenCalled();
    expect(await prisma.outboxEvent.count({ where: { lockedBy: { not: null } } })).toBe(0);
  });

  it('events created before OUTBOX_DISPATCH_NOT_BEFORE are never leased and stay untouched', async () => {
    const old = await plainEvents(2, new Date('2026-01-01T00:00:00Z'));
    const fresh = await plainEvents(1);
    (env as any).OUTBOX_DISPATCH_NOT_BEFORE = '2026-06-01T00:00:00Z';
    const sent: any[] = [];
    await dispatchPendingOutbox({ send: jest.fn(), sendBatch: jest.fn(async (m: any[]) => { sent.push(...m); }) });
    expect(sent.map((m) => m.body.eventId)).toEqual(fresh);
    const oldRows = await prisma.outboxEvent.findMany({ where: { id: { in: old } } });
    expect(oldRows.every((r) => !r.processed && r.lockedBy === null && r.retryCount === 0)).toBe(true);
  });

  it('FX-02: with dispatch disabled, direct lease/processing calls leave real rows untouched', async () => {
    (env as any).JOBS_DISPATCH_ENABLED = false;
    const { event } = await paidOrderEvent(new Date('2026-01-01T00:00:00Z'));
    const before = await prisma.outboxEvent.findUnique({ where: { id: event.id } });
    await expect(outboxRepository.acquireLease('direct-caller', 50, 60_000)).resolves.toEqual([]);
    await expect(processOutboxEvent(event.id)).resolves.toBe('dispatch_disabled');
    const msg = { id: uniq('m'), body: buildOutboxJobMessage(event), attempts: 1, ack: jest.fn(), retry: jest.fn() };
    await handleJobsBatch({ queue: 'q', messages: [msg] });
    const after = await prisma.outboxEvent.findUnique({ where: { id: event.id } });
    expect(after).toEqual(before); // not leased, not processed, retryCount unchanged
    expect(await prisma.outboxSideEffect.count({ where: { eventId: event.id } })).toBe(0);
    expect(emailCalls).toHaveLength(0);
    expect(smsCalls).toHaveLength(0);
  });

  it('a stale OrderPaid event is processed WITHOUT sending, and the skip is recorded', async () => {
    const { event } = await paidOrderEvent(new Date(Date.now() - (env.OUTBOX_NOTIFY_MAX_AGE_HOURS + 1) * 3600_000));
    await expect(processOutboxEvent(event.id)).resolves.toBe('processed');
    expect(emailCalls).toHaveLength(0);
    expect(smsCalls).toHaveLength(0);
    const effects = await prisma.outboxSideEffect.findMany({ where: { eventId: event.id } });
    expect(effects.map((e) => e.status).sort()).toEqual(['skipped_stale', 'skipped_stale']);
  });
});
