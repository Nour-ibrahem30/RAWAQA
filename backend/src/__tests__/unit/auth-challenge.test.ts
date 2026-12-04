/**
 * auth-challenge.test.ts — single-use Google sign-in challenges.
 * Prisma is replaced by an in-memory table that mimics the atomic
 * UPDATE … WHERE semantics of updateMany.
 */
import { createHash } from 'crypto';

type Row = { id: string; purpose: string; nonceHash: string; bindingHash: string; expiresAt: Date; consumedAt: Date | null };
const rows: Row[] = [];

jest.mock('../../lib/prisma', () => ({
  prisma: {
    authChallenge: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: String(rows.length + 1), consumedAt: null, ...data };
        rows.push(row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const r of rows) {
          if (
            r.purpose === where.purpose &&
            r.nonceHash === where.nonceHash &&
            r.bindingHash === where.bindingHash &&
            r.consumedAt === null &&
            r.expiresAt > where.expiresAt.gt
          ) {
            r.consumedAt = data.consumedAt;
            count++;
          }
        }
        return { count };
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.expiresAt < where.expiresAt.lt) rows.splice(i, 1);
        return { count: before - rows.length };
      }),
    },
  },
}));

import {
  createGoogleChallenge,
  consumeGoogleChallenge,
  deleteExpiredChallenges,
} from '../../services/auth-challenge.service';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

beforeEach(() => { rows.length = 0; });

describe('auth challenges', () => {
  it('stores only hashes and returns high-entropy values', async () => {
    const c = await createGoogleChallenge();
    expect(c.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c.bindingSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c.nonce).not.toBe(c.bindingSecret);
    expect(rows[0]!.nonceHash).toBe(sha(c.nonce));
    expect(JSON.stringify(rows)).not.toContain(c.nonce);
    expect(JSON.stringify(rows)).not.toContain(c.bindingSecret);
    expect(rows[0]!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(5 * 60 * 1000);
  });

  it('generates unique nonces', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) seen.add((await createGoogleChallenge()).nonce);
    expect(seen.size).toBe(50);
  });

  it('consumes exactly once', async () => {
    const c = await createGoogleChallenge();
    expect(await consumeGoogleChallenge(c.nonce, c.bindingSecret)).toBe(true);
    expect(await consumeGoogleChallenge(c.nonce, c.bindingSecret)).toBe(false);
  });

  it('concurrent redemption: only one wins', async () => {
    const c = await createGoogleChallenge();
    const results = await Promise.all(Array.from({ length: 10 }, () => consumeGoogleChallenge(c.nonce, c.bindingSecret)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('rejects a wrong binding secret (token redeemed from another browser)', async () => {
    const c = await createGoogleChallenge();
    expect(await consumeGoogleChallenge(c.nonce, 'someone-else')).toBe(false);
    expect(await consumeGoogleChallenge(c.nonce, c.bindingSecret)).toBe(true);
  });

  it('rejects an expired challenge', async () => {
    const c = await createGoogleChallenge();
    rows[0]!.expiresAt = new Date(Date.now() - 1000);
    expect(await consumeGoogleChallenge(c.nonce, c.bindingSecret)).toBe(false);
  });

  it('rejects empty and oversized inputs without touching the store', async () => {
    expect(await consumeGoogleChallenge('', 'x')).toBe(false);
    expect(await consumeGoogleChallenge('x', '')).toBe(false);
    expect(await consumeGoogleChallenge('x'.repeat(300), 'y')).toBe(false);
  });

  it('cleanup deletes only long-expired challenges', async () => {
    await createGoogleChallenge();
    await createGoogleChallenge();
    rows[0]!.expiresAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    expect(await deleteExpiredChallenges()).toBe(1);
    expect(rows).toHaveLength(1);
  });
});
