/**
 * webhook.controller.ts — Webhook Endpoint Handlers
 *
 * Handles incoming webhooks from payment providers.
 * SECURITY: Verifies signatures before processing any webhook data.
 */
import { Request, Response } from 'express';
import {
  verifyKashierWebhookSignature,
  normalizeKashierWebhook,
} from '../services/kashier.service';
import { processWebhook } from '../services/payment.service';
import { logInfo, logError, logWarn } from '../config/logger';

/**
 * Handle Kashier webhook events.
 *
 * Kashier sends `{ event, data }` (https://developers.kashier.io/docs/webhooks).
 * Security:
 * - `x-kashier-signature` = HMAC-SHA256(sorted signatureKeys of `data`, Payment API Key)
 * - amount, currency, merchantOrderId, status and transactionId must be signed
 * - invalid or missing signature → 401, nothing is processed
 * - never logs the signature, keys or card details
 * Kashier treats 200 and 409 as acknowledged; any other status is retried.
 */
export async function handleKashierWebhook(req: Request, res: Response): Promise<void> {
  // 1. Parse body (webhook route uses express.raw, then JSON-parses into req.body)
  let body: unknown = req.body;
  try {
    if (typeof body === 'string') body = JSON.parse(body);
    else if (Buffer.isBuffer(body)) body = JSON.parse(body.toString('utf8'));
  } catch (err) {
    logError('Kashier webhook: malformed JSON', err);
    res.status(400).json({ error: 'Bad Request', message: 'Invalid JSON payload' });
    return;
  }
  const data = body && typeof body === 'object' ? (body as { data?: unknown }).data : undefined;
  if (!data || typeof data !== 'object') {
    logWarn('Kashier webhook: missing data object');
    res.status(400).json({ error: 'Bad Request', message: 'Missing data' });
    return;
  }

  // 2. Verify signature before trusting anything in the payload
  const signature = req.headers['x-kashier-signature'];
  if (typeof signature !== 'string' || !signature) {
    logWarn('Kashier webhook: missing signature header');
    res.status(401).json({ error: 'Unauthorized', message: 'Missing signature' });
    return;
  }
  if (!verifyKashierWebhookSignature(data as Record<string, unknown>, signature)) {
    logWarn('Kashier webhook: invalid signature');
    res.status(401).json({ error: 'Unauthorized', message: 'Invalid signature' });
    return;
  }

  // 3. Normalise and validate required fields
  const payload = normalizeKashierWebhook(body);
  if (!payload) {
    logWarn('Kashier webhook: missing required fields');
    res.status(400).json({ error: 'Bad Request', message: 'Missing required fields' });
    return;
  }

  logInfo('Kashier webhook received', {
    merchantOrderId: payload.merchantOrderId,
    event: payload.event,
    paymentStatus: payload.paymentStatus,
    transactionId: payload.transactionId,
  });

  // 4. Process (transactional, idempotent; see payment.service.ts)
  try {
    const result = await processWebhook(payload);
    // Kashier: 200 and 409 are acknowledgements; 409 = already processed.
    // "Don't send a response body" (developers.kashier.io/docs/webhooks, Step 3).
    logInfo('Kashier webhook handled', { merchantOrderId: payload.merchantOrderId, outcome: result.status });
    res.status(result.status === 'duplicate' ? 409 : result.httpCode).end();
  } catch (err) {
    logError('Kashier webhook processing error', err, { merchantOrderId: payload.merchantOrderId });
    // 500 → Kashier retries
    res.status(500).json({ error: 'Internal Server Error', message: 'Failed to process webhook' });
  }
}
