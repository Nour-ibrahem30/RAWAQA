/**
 * auth-challenge.service.ts — Google sign-in nonce + browser binding
 * =============================================================================
 * Replay and login-CSRF protection for POST /api/auth/google.
 *
 *   1. POST /api/auth/google/nonce  → createGoogleChallenge()
 *        - nonce          (32 random bytes, base64url) → returned to the browser and
 *                          passed to Google Identity Services, which embeds it in the
 *                          signed ID token's `nonce` claim
 *        - bindingSecret  (32 random bytes, base64url) → httpOnly cookie only
 *        - DB row stores SHA-256(nonce) and SHA-256(bindingSecret), expires in 5 min
 *   2. POST /api/auth/google        → consumeGoogleChallenge(nonce-from-verified-token, cookie)
 *        - one atomic UPDATE … WHERE nonceHash AND bindingHash AND consumedAt IS NULL
 *          AND expiresAt > now. Exactly one caller can win; replays and tokens minted
 *          for another browser's challenge fail.
 *
 * Nothing secret is stored in clear text and nothing here is logged.
 * =============================================================================
 */
import { randomBytes, createHash } from 'crypto';
import { prisma } from '../lib/prisma';

export const GOOGLE_CHALLENGE_PURPOSE = 'google_signin';
export const GOOGLE_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const GOOGLE_BINDING_COOKIE = 'rawaqa_g_bind';

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const token = (): string => randomBytes(32).toString('base64url');

export interface GoogleChallenge {
  nonce: string;
  bindingSecret: string;
  expiresAt: Date;
}

export const createGoogleChallenge = async (): Promise<GoogleChallenge> => {
  const nonce = token();
  const bindingSecret = token();
  const expiresAt = new Date(Date.now() + GOOGLE_CHALLENGE_TTL_MS);
  await prisma.authChallenge.create({
    data: {
      purpose: GOOGLE_CHALLENGE_PURPOSE,
      nonceHash: sha256(nonce),
      bindingHash: sha256(bindingSecret),
      expiresAt,
    },
  });
  return { nonce, bindingSecret, expiresAt };
};

/**
 * Atomically consumes the challenge. Returns true only for the first caller that
 * presents a matching, unexpired, unconsumed nonce + binding pair.
 */
export const consumeGoogleChallenge = async (nonce: string, bindingSecret: string): Promise<boolean> => {
  if (!nonce || !bindingSecret || nonce.length > 256 || bindingSecret.length > 256) return false;
  const result = await prisma.authChallenge.updateMany({
    where: {
      purpose: GOOGLE_CHALLENGE_PURPOSE,
      nonceHash: sha256(nonce),
      bindingHash: sha256(bindingSecret),
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
    data: { consumedAt: new Date() },
  });
  return result.count === 1;
};

/** Removes challenges that expired more than a day ago (cron cleanup). */
export const deleteExpiredChallenges = async (olderThanMs = 24 * 60 * 60 * 1000): Promise<number> => {
  const res = await prisma.authChallenge.deleteMany({
    where: { expiresAt: { lt: new Date(Date.now() - olderThanMs) } },
  });
  return res.count;
};
