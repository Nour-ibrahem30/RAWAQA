/**
 * kashier-webhook.test.ts — Signature scheme, normalisation and controller responses.
 * The signature vector is the worked example from Kashier's documentation:
 * https://developers.kashier.io/docs/webhooks ("How the signature is computed").
 */
import { createHmac } from 'crypto';

jest.mock('../../config/logger', () => ({ logInfo: jest.fn(), logWarn: jest.fn(), logError: jest.fn() }));
jest.mock('../../services/payment.service', () => ({ processWebhook: jest.fn() }));

/* eslint-disable @typescript-eslint/no-var-requires */
const {
  buildKashierSignaturePayload,
  verifyKashierWebhookSignature,
  normalizeKashierWebhook,
} = require('../../services/kashier.service');
const { processWebhook } = require('../../services/payment.service');
const { handleKashierWebhook } = require('../../controllers/webhook.controller');
// Kashier config comes from the validated env object (F-01/F-25), not raw process.env.
const { env } = require('../../config/env');

const DOC_KEY = '11111';
const DOC_DATA = {
  amount: 1,
  channel: 'online | e-commerce',
  currency: 'EGP',
  kashierOrderId: '9ad06b17-755b-4e21-9774-aff3e2726ac9',
  merchantOrderId: '1653481557813',
  method: 'card',
  orderReference: 'TEST-ORD-38855',
  status: 'SUCCESS',
  transactionId: 'TX-249893963',
  transactionResponseCode: '00',
  signatureKeys: [
    'amount', 'channel', 'currency', 'kashierOrderId', 'merchantOrderId',
    'method', 'orderReference', 'status', 'transactionId', 'transactionResponseCode',
  ],
};
const DOC_PAYLOAD =
  'amount=1&channel=online%20%7C%20e-commerce&currency=EGP&kashierOrderId=9ad06b17-755b-4e21-9774-aff3e2726ac9&merchantOrderId=1653481557813&method=card&orderReference=TEST-ORD-38855&status=SUCCESS&transactionId=TX-249893963&transactionResponseCode=00';
const DOC_SIGNATURE = '9610477b2255b2a8ef84fd89adfaa5f1305ff9c20324205851890f1ea03109f4';

const sign = (data: Record<string, unknown>, key = DOC_KEY) =>
  createHmac('sha256', key).update(buildKashierSignaturePayload(data)!).digest('hex');

describe('Kashier signature (documented scheme)', () => {
  it('builds the exact signature payload from Kashier\'s example', () => {
    expect(buildKashierSignaturePayload(DOC_DATA)).toBe(DOC_PAYLOAD);
  });

  it('reproduces Kashier\'s documented digest', () => {
    expect(createHmac('sha256', DOC_KEY).update(DOC_PAYLOAD).digest('hex')).toBe(DOC_SIGNATURE);
    expect(verifyKashierWebhookSignature(DOC_DATA, DOC_SIGNATURE, DOC_KEY)).toBe(true);
    expect(verifyKashierWebhookSignature(DOC_DATA, DOC_SIGNATURE.toUpperCase(), DOC_KEY)).toBe(true);
  });

  it('sorts signatureKeys regardless of the order they arrive in', () => {
    const shuffled = { ...DOC_DATA, signatureKeys: [...DOC_DATA.signatureKeys].reverse() };
    expect(verifyKashierWebhookSignature(shuffled, DOC_SIGNATURE, DOC_KEY)).toBe(true);
  });

  it('rejects a tampered amount or status', () => {
    expect(verifyKashierWebhookSignature({ ...DOC_DATA, amount: 1000 }, DOC_SIGNATURE, DOC_KEY)).toBe(false);
    expect(verifyKashierWebhookSignature({ ...DOC_DATA, status: 'FAILURE' }, DOC_SIGNATURE, DOC_KEY)).toBe(false);
  });

  it('rejects a wrong key, malformed or missing signature', () => {
    expect(verifyKashierWebhookSignature(DOC_DATA, DOC_SIGNATURE, 'other-key')).toBe(false);
    expect(verifyKashierWebhookSignature(DOC_DATA, 'abc', DOC_KEY)).toBe(false);
    expect(verifyKashierWebhookSignature(DOC_DATA, undefined, DOC_KEY)).toBe(false);
    expect(verifyKashierWebhookSignature(DOC_DATA, 'z'.repeat(64), DOC_KEY)).toBe(false);
  });

  it('rejects when amount/currency/status are not covered by the signature', () => {
    const weak = { ...DOC_DATA, signatureKeys: ['merchantOrderId', 'transactionId'] };
    expect(verifyKashierWebhookSignature(weak, sign(weak), DOC_KEY)).toBe(false);
  });

  it('rejects when signatureKeys is missing', () => {
    const { signatureKeys: _s, ...noKeys } = DOC_DATA;
    expect(verifyKashierWebhookSignature(noKeys, DOC_SIGNATURE, DOC_KEY)).toBe(false);
  });

  it('fails closed when the Payment API key is not configured', () => {
    env.KASHIER_PAYMENT_API_KEY = undefined;
    expect(verifyKashierWebhookSignature(DOC_DATA, DOC_SIGNATURE)).toBe(false);
  });
});

describe('normalizeKashierWebhook', () => {
  const n = (event: string, status: string) =>
    normalizeKashierWebhook({ event, data: { ...DOC_DATA, status } }).paymentStatus;

  it('maps events + status to internal outcomes', () => {
    expect(n('pay', 'SUCCESS')).toBe('SUCCESS');
    expect(n('pay', 'FAILURE')).toBe('FAILURE');
    expect(n('pay', 'PENDING')).toBe('PENDING');
    expect(n('refund', 'SUCCESS')).toBe('REFUNDED');
    expect(n('void', 'SUCCESS')).toBe('VOIDED');
    expect(n('reject', 'SUCCESS')).toBe('FAILURE');
  });

  it('a failed refund is not treated as a refund', () => {
    expect(n('refund', 'FAILURE')).toBe('REFUND_FAILURE');
  });

  it('unsupported operations map to an unknown status (ignored downstream)', () => {
    expect(n('partial_refund', 'SUCCESS')).toBe('PARTIAL_REFUND_SUCCESS');
    expect(n('authorize', 'SUCCESS')).toBe('AUTHORIZE_SUCCESS');
  });

  it('carries amount and currency from data', () => {
    const p = normalizeKashierWebhook({ event: 'pay', data: DOC_DATA });
    expect(p).toMatchObject({ merchantOrderId: '1653481557813', transactionId: 'TX-249893963', amount: 1, currency: 'EGP' });
  });

  it('returns null for missing required fields', () => {
    expect(normalizeKashierWebhook({ event: 'pay', data: { status: 'SUCCESS' } })).toBeNull();
    expect(normalizeKashierWebhook({})).toBeNull();
    expect(normalizeKashierWebhook(null)).toBeNull();
  });
});

describe('webhook controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    env.KASHIER_PAYMENT_API_KEY = DOC_KEY;
  });

  const res = () => {
    const r: any = {};
    r.status = jest.fn(() => r);
    r.json = jest.fn(() => r);
    r.end = jest.fn(() => r);
    return r;
  };
  const req = (body: unknown, signature?: string) => ({
    body: Buffer.isBuffer(body) || typeof body === 'string' ? body : body,
    headers: signature ? { 'x-kashier-signature': signature } : {},
  });

  it('processes a correctly signed event', async () => {
    processWebhook.mockResolvedValue({ status: 'processed', httpCode: 200 });
    const r = res();
    await handleKashierWebhook(req({ event: 'pay', data: DOC_DATA }, DOC_SIGNATURE), r);
    expect(r.status).toHaveBeenCalledWith(200);
    // Kashier: "Don't send a response body"
    expect(r.end).toHaveBeenCalled();
    expect(r.json).not.toHaveBeenCalled();
    expect(processWebhook).toHaveBeenCalledWith(expect.objectContaining({ merchantOrderId: '1653481557813', paymentStatus: 'SUCCESS', currency: 'EGP' }));
  });

  it('401 and no processing on a bad signature', async () => {
    const r = res();
    await handleKashierWebhook(req({ event: 'pay', data: { ...DOC_DATA, amount: 5 } }, DOC_SIGNATURE), r);
    expect(r.status).toHaveBeenCalledWith(401);
    expect(processWebhook).not.toHaveBeenCalled();
  });

  it('401 when the signature header is missing', async () => {
    const r = res();
    await handleKashierWebhook(req({ event: 'pay', data: DOC_DATA }), r);
    expect(r.status).toHaveBeenCalledWith(401);
  });

  it('400 for malformed JSON and for a body without data', async () => {
    const r1 = res();
    await handleKashierWebhook(req('{not json', DOC_SIGNATURE), r1);
    expect(r1.status).toHaveBeenCalledWith(400);
    const r2 = res();
    await handleKashierWebhook(req({ event: 'pay' }, DOC_SIGNATURE), r2);
    expect(r2.status).toHaveBeenCalledWith(400);
  });

  it('409 for an already processed event (Kashier treats it as acknowledged)', async () => {
    processWebhook.mockResolvedValue({ status: 'duplicate', httpCode: 200 });
    const r = res();
    await handleKashierWebhook(req({ event: 'pay', data: DOC_DATA }, DOC_SIGNATURE), r);
    expect(r.status).toHaveBeenCalledWith(409);
  });

  it('500 on a processing error so Kashier retries', async () => {
    processWebhook.mockRejectedValue(new Error('db down'));
    const r = res();
    await handleKashierWebhook(req({ event: 'pay', data: DOC_DATA }, DOC_SIGNATURE), r);
    expect(r.status).toHaveBeenCalledWith(500);
  });
it('F-08: a signed event for an unknown payment is acknowledged with 200 (no endless retries)', async () => {
    processWebhook.mockResolvedValue({ status: 'not_found', httpCode: 200 });
    const r = res();
    await handleKashierWebhook(req({ event: 'pay', data: DOC_DATA }, DOC_SIGNATURE), r);
    expect(r.status).toHaveBeenCalledWith(200);
  });
});
