/**
 * kashier.service.ts — Kashier Payment Gateway Integration
 * 
 * Handles:
 * - Payment session creation via Kashier API
 * - Webhook signature verification (HMAC-SHA256)
 * - Fingerprint computation for webhook idempotency
 * 
 * Uses node:crypto (supported by nodejs_compat flag in Cloudflare Workers)
 */

import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';
import { logInfo, logError, logWarn } from '../config/logger';

// ─── Kashier Configuration ─────────────────────────────────────────────────────

interface KashierConfig {
  secretKey: string;
  paymentApiKey: string;
  merchantId: string;
  mode: 'test' | 'live';
  apiBaseUrl: string;
}

function getKashierConfig(): KashierConfig {
  // Validated configuration only (F-01/F-25): env.ts fails closed, so there is
  // no silent fallback to work around, and test/live keys are checked there.
  const secretKey = env.KASHIER_SECRET_KEY || '';
  const paymentApiKey = env.KASHIER_PAYMENT_API_KEY || '';
  const merchantId = env.KASHIER_MERCHANT_ID || '';
  const mode = env.KASHIER_MODE;
  
  const apiBaseUrl = mode === 'live'
    ? 'https://api.kashier.io'
    : 'https://test-api.kashier.io';

  return {
    secretKey,
    paymentApiKey,
    merchantId,
    mode,
    apiBaseUrl,
  };
}

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface CreateSessionParams {
  merchantOrderId: string;  // Format: {orderNumber}-{attemptNumber}
  amount: number;           // In EGP (e.g., 150.00)
  currency?: string;        // Default: 'EGP'
  customerEmail?: string;
  customerPhone?: string;
  customerName?: string;
  successUrl: string;
  failureUrl: string;
  webhookUrl?: string;
  description?: string;
}

export interface CreateSessionResponse {
  sessionId: string;
  paymentUrl: string;
}

export interface KashierWebhookPayload {
  merchantOrderId: string;      // Our kashierOrderId
  transactionId: string;        // Kashier's unique transaction ID
  paymentStatus: string;        // SUCCESS, FAILURE, PENDING, etc.
  amount: number;
  currency: string;
  cardBrand?: string;
  cardNumber?: string;          // Masked
  paymentMethod?: string;
  [key: string]: unknown;       // Additional fields
}

// ─── Fingerprint Computation ───────────────────────────────────────────────────

/**
 * Compute idempotency fingerprint for webhook events.
 * Format: SHA256(merchantOrderId + transactionId + paymentStatus + amount)
 * 
 * This allows detecting exact duplicate webhook deliveries without a DB lookup.
 */
export function computeWebhookFingerprint(
  merchantOrderId: string,
  transactionId: string,
  paymentStatus: string,
  amount: number | string
): string {
  const data = `${merchantOrderId}${transactionId}${paymentStatus}${amount}`;
  return createHash('sha256').update(data).digest('hex');
}

// ─── Signature Verification ────────────────────────────────────────────────────

/**
 * Kashier signature value encoding, identical to `query-string`'s default
 * (strict) encoding used in Kashier's reference implementation:
 * encodeURIComponent plus ! ' ( ) * percent-encoded. Only values are encoded.
 */
const encodeSignatureValue = (value: unknown): string =>
  encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Fields that MUST be covered by Kashier's signature before RAWAQA acts on a webhook. */
export const REQUIRED_SIGNED_FIELDS = ['amount', 'currency', 'merchantOrderId', 'status', 'transactionId'] as const;

/**
 * Build the signature payload exactly as documented by Kashier
 * (https://developers.kashier.io/docs/webhooks, "Verify the signature"):
 *   1. sort data.signatureKeys alphabetically
 *   2. take each key's value from `data`, URL-encode only the value
 *   3. join as key=value pairs with '&'
 * Returns null when signatureKeys is missing or malformed.
 */
export function buildKashierSignaturePayload(data: Record<string, unknown>): string | null {
  const keys = data.signatureKeys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.some((k) => typeof k !== 'string' || !k)) return null;
  return [...(keys as string[])]
    .sort()
    .filter((k) => data[k] !== undefined)
    .map((k) => (data[k] === null ? k : `${k}=${encodeSignatureValue(data[k])}`))
    .join('&');
}

/**
 * Verify a Kashier webhook (`x-kashier-signature` header).
 * HMAC-SHA256 of the documented signature payload, keyed with the
 * **Payment API Key** (KASHIER_PAYMENT_API_KEY, not the Secret Key), compared
 * in constant time. Also requires that the fields RAWAQA relies on are signed,
 * so an attacker cannot change an unsigned amount or status.
 */
export function verifyKashierWebhookSignature(
  data: Record<string, unknown>,
  signature: string | undefined,
  paymentApiKey?: string
): boolean {
  const key = paymentApiKey || getKashierConfig().paymentApiKey;
  if (!key) {
    logError('KASHIER_PAYMENT_API_KEY not configured; webhook rejected', new Error('Missing configuration'));
    return false;
  }
  if (!signature || !/^[0-9a-fA-F]{64}$/.test(signature)) return false;

  const keys = Array.isArray(data.signatureKeys) ? (data.signatureKeys as unknown[]) : [];
  if (!REQUIRED_SIGNED_FIELDS.every((f) => keys.includes(f))) {
    logWarn('Kashier webhook rejected: required fields are not covered by the signature');
    return false;
  }

  const payload = buildKashierSignaturePayload(data);
  if (!payload) return false;

  const expected = createHmac('sha256', key).update(payload).digest();
  const received = Buffer.from(signature.toLowerCase(), 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/**
 * Normalise Kashier's `{ event, data }` webhook into the internal payload used by
 * processWebhook(). The outcome comes from `data.status`; the event tells which
 * operation it was. Unsupported combinations map to an unknown status, which
 * processWebhook acknowledges and records as ignored.
 */
export function normalizeKashierWebhook(body: unknown): KashierWebhookPayload | null {
  if (!body || typeof body !== 'object') return null;
  const { event, data } = body as { event?: unknown; data?: unknown };
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const status = typeof d.status === 'string' ? d.status.toUpperCase() : '';
  const op = typeof event === 'string' ? event.toLowerCase() : 'pay';
  if (typeof d.merchantOrderId !== 'string' || typeof d.transactionId !== 'string' || !status) return null;

  let paymentStatus: string;
  if (op === 'pay' || op === 'capture') paymentStatus = status;                          // SUCCESS | FAILURE | PENDING
  else if (op === 'reject') paymentStatus = status === 'SUCCESS' ? 'FAILURE' : `REJECT_${status}`;
  else if (op === 'refund') paymentStatus = status === 'SUCCESS' ? 'REFUNDED' : `REFUND_${status}`;
  else if (op === 'void') paymentStatus = status === 'SUCCESS' ? 'VOIDED' : `VOID_${status}`;
  else paymentStatus = `${op.toUpperCase()}_${status}`;                                  // authorize, partial_refund, reversal → ignored

  return {
    merchantOrderId: d.merchantOrderId,
    transactionId: d.transactionId,
    paymentStatus,
    amount: Number(d.amount),
    currency: typeof d.currency === 'string' ? d.currency.toUpperCase() : '',
    paymentMethod: typeof d.method === 'string' ? d.method : undefined,
    event: op,
  };
}
// ─── Payment Session Creation ──────────────────────────────────────────────────

/**
 * Create a Kashier hosted checkout payment session.
 * 
 * @throws Error if Kashier API returns an error or is unreachable
 */
export async function createPaymentSession(
  params: CreateSessionParams
): Promise<CreateSessionResponse> {
  const config = getKashierConfig();

  if (!config.paymentApiKey || !config.merchantId) {
    throw new Error('Kashier credentials not configured');
  }

  const requestBody = {
    merchantId: config.merchantId,
    order: params.merchantOrderId,  // Kashier uses 'order' not 'orderId'
    amount: params.amount.toFixed(2),
    currency: params.currency || 'EGP',
    display: 'en',  // English by default, can be 'ar'
    merchantRedirect: params.successUrl,  // Kashier uses 'merchantRedirect' for success URL
    failureRedirect: false,  // Use merchantRedirect for both success and failure
    serverWebhook: params.webhookUrl,  // Kashier uses 'serverWebhook' for webhook URL
    description: params.description || `Order ${params.merchantOrderId}`,
    paymentType: 'credit',  // Required field
    type: 'one-time',  // One-time payment
    allowedMethods: 'card,wallet',  // Card and wallet payments
    // customer is REQUIRED by Kashier API
    customer: {
      email: params.customerEmail || 'customer@rawaqa.com',
      reference: params.merchantOrderId,  // Use order ID as customer reference
    },
  };

  const url = `${config.apiBaseUrl}/v3/payment/sessions`;

  logInfo('Creating Kashier payment session', {
    merchantOrderId: params.merchantOrderId,
    amount: params.amount,
    mode: config.mode,
  });

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': config.secretKey,
        'api-key': config.paymentApiKey,
      },
      body: JSON.stringify(requestBody),
    });

    const data = await response.json() as any;

    if (!response.ok) {
      // Kashier API error
      const errorCode = data?.error?.code || data?.code || 'UNKNOWN';
      const errorMessage = data?.error?.message || data?.message || 'Unknown Kashier error';
      
      logError('Kashier API error', {
        status: response.status,
        errorCode,
        errorMessage,
        merchantOrderId: params.merchantOrderId,
      });

      throw new KashierApiError(errorMessage, errorCode, response.status);
    }

    // Extract session info from response
    // Kashier returns different structures - handle both formats
    const sessionData = data.data || data;
    const sessionId = sessionData.sessionId || sessionData._id;
    const paymentUrl = sessionData.sessionUrl || sessionData.paymentUrl;

    if (!sessionId || !paymentUrl) {
      logError('Invalid Kashier response - missing sessionId or sessionUrl', { data });
      throw new Error('Invalid Kashier response: missing session data');
    }

    logInfo('Kashier session created successfully', {
      merchantOrderId: params.merchantOrderId,
      sessionId,
    });

    return { sessionId, paymentUrl };

  } catch (err) {
    if (err instanceof KashierApiError) {
      throw err;
    }

    // Network or other error
    logError('Kashier session creation failed', err);
    throw new Error(`Failed to create Kashier payment session: ${(err as Error).message}`);
  }
}

// ─── Error Classes ─────────────────────────────────────────────────────────────

export class KashierApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly httpStatus: number
  ) {
    super(message);
    this.name = 'KashierApiError';
  }
}

// ─── Utility Functions ─────────────────────────────────────────────────────────

/**
 * Build the Kashier payment URL for a session.
 * (Fallback if paymentUrl is not returned directly)
 */
export function buildPaymentUrl(sessionId: string): string {
  const config = getKashierConfig();
  const baseUrl = config.mode === 'live'
    ? 'https://checkout.kashier.io'
    : 'https://test-checkout.kashier.io';
  return `${baseUrl}/?sessionId=${sessionId}`;
}

/**
 * Extract order number from kashierOrderId.
 * Format: {orderNumber}-{attemptNumber} → orderNumber
 */
export function extractOrderNumberFromKashierId(kashierOrderId: string): string {
  const parts = kashierOrderId.split('-');
  // Remove the last part (attempt number) and rejoin
  return parts.slice(0, -1).join('-');
}

/**
 * Check if Kashier is properly configured
 */
export function isKashierConfigured(): boolean {
  const config = getKashierConfig();
  return !!(config.secretKey && config.paymentApiKey && config.merchantId);
}
