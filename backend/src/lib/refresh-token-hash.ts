/**
 * Refresh-token hashing (NEW-01).
 *
 * Refresh tokens were stored with bcrypt. bcrypt only reads the first 72 bytes
 * of its input, and every refresh JWT of a session shares its first 72 bytes
 * (header + start of the payload), so a rotated-out token still matched the new
 * hash: rotation and replay detection never worked.
 *
 * Refresh tokens are long, random, server-issued secrets, so a fast keyed hash
 * over the WHOLE token is the right tool (OWASP Password Storage Cheat Sheet:
 * slow hashes are for low-entropy passwords). HMAC-SHA-256 keyed with the
 * refresh secret also means a database dump alone cannot be used to test
 * candidate tokens.
 */
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env';

const PREFIX = 'hmac256:';

export function hashRefreshToken(token: string): string {
  const digest = crypto.createHmac('sha256', env.JWT_REFRESH_SECRET).update(token, 'utf8').digest('hex');
  return PREFIX + digest;
}

export function isLegacyRefreshHash(stored: string): boolean {
  return !stored.startsWith(PREFIX);
}

/**
 * Constant-time check of a presented token against the stored hash.
 * Legacy bcrypt hashes are still accepted (so existing sessions survive the
 * upgrade) and are replaced by an HMAC hash on the next rotation.
 */
export async function verifyRefreshTokenHash(token: string, stored: string): Promise<boolean> {
  if (!stored) return false;
  if (isLegacyRefreshHash(stored)) {
    try {
      return await bcrypt.compare(token, stored);
    } catch {
      return false;
    }
  }
  const expected = Buffer.from(hashRefreshToken(token), 'utf8');
  const actual = Buffer.from(stored, 'utf8');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
