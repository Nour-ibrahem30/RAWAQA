/**
 * lib/otp.ts — One-time code primitives (Node and Cloudflare Workers)
 * =============================================================================
 * - Codes come from crypto.getRandomValues with rejection sampling, so every
 *   value 000000–999999 is equally likely (no modulo bias, no Math.random).
 * - Stored values are HMAC-SHA256(code) keyed with a server secret, so a
 *   database leak does not let anyone brute-force the 10^6 codes offline.
 * - Comparison is constant-time.
 * The code itself is never logged or stored.
 * =============================================================================
 */
import { webcrypto, createHmac, createHash, timingSafeEqual } from 'crypto';

export const OTP_DIGITS = 6;

/** Uniform random numeric code with exactly `digits` digits (leading zeros allowed). */
export const generateNumericOtp = (digits = OTP_DIGITS): string => {
  if (!Number.isInteger(digits) || digits < 4 || digits > 9) throw new Error('Unsupported OTP length');
  const range = 10 ** digits;
  const limit = Math.floor(0x100000000 / range) * range; // largest multiple of range below 2^32
  const buf = new Uint32Array(1);
  for (;;) {
    webcrypto.getRandomValues(buf);
    const n = buf[0]!;
    if (n < limit) return (n % range).toString().padStart(digits, '0');
  }
};

/** Keyed hash for storage. */
export const hashOtp = (code: string, secret: string): string =>
  createHmac('sha256', secret).update(code, 'utf8').digest('hex');

/** Legacy unkeyed SHA-256 (codes issued before this change; valid ≤ 5 minutes). */
export const legacyHashOtp = (code: string): string => createHash('sha256').update(code, 'utf8').digest('hex');

const equalHex = (a: string, b: string): boolean => {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

/** Constant-time check of a submitted code against the stored hash. */
export const otpMatches = (submitted: string, stored: string, secret: string): boolean => {
  if (typeof submitted !== 'string' || !/^\d{4,9}$/.test(submitted)) return false;
  const keyed = equalHex(hashOtp(submitted, secret), stored);
  const legacy = equalHex(legacyHashOtp(submitted), stored);
  return keyed || legacy;
};
