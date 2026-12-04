/**
 * auth-sessions.test.ts — real PostgreSQL. NEW-01 (refresh rotation), F-07
 * (atomic Google linking), session revocation.
 */
import { prisma, resetDb, createUser, concurrently } from './helpers/db';
import { generateUserTokens, refreshTokens, logoutCurrentDevice } from '../../services/auth.service';
import { userRepository } from '../../repositories/user.repository';
import { verifyAccessToken } from '../../utils/jwt';

jest.mock('../../services/sms.service', () => ({ smsService: { sendSMS: jest.fn() } }));
jest.mock('../../services/email.service', () => ({ emailService: {} }));

beforeEach(resetDb);
afterAll(async () => {
  await prisma.$disconnect();
});

describe('NEW-01 refresh token rotation (real DB)', () => {
  it('a rotated-out refresh token is rejected and reuse revokes the session', async () => {
    const user = await createUser();
    const first = await generateUserTokens(user);
    const second = await refreshTokens(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);

    // Replaying the old token is detected as reuse...
    await expect(refreshTokens(first.refreshToken)).rejects.toThrow(/session revoked/);
    // ...and the whole session is revoked, so even the current token stops working.
    await expect(refreshTokens(second.refreshToken)).rejects.toThrow(/invalid or expired/i);
    const session = await prisma.refreshSession.findUnique({ where: { sessionId: verifyAccessToken(second.accessToken).sessionId } });
    expect(session?.revoked).toBe(true);
  });

  it('stores an HMAC hash of the whole token, never the token or a bcrypt hash', async () => {
    const user = await createUser();
    const t = await generateUserTokens(user);
    const s = await prisma.refreshSession.findFirst({ where: { userId: user.id } });
    expect(s?.tokenHash).toMatch(/^hmac256:[0-9a-f]{64}$/);
    expect(s?.tokenHash).not.toContain(t.refreshToken);
  });

  it('two concurrent refreshes with the same token: exactly one wins, the loser gets no tokens', async () => {
    const user = await createUser();
    const t = await generateUserTokens(user);
    const results = await concurrently([() => refreshTokens(t.refreshToken), () => refreshTokens(t.refreshToken)]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(String(failed[0]?.reason?.message)).toMatch(/already rotated|session revoked/);
  });

  it('legacy bcrypt-hashed sessions keep working once and are upgraded to HMAC on rotation', async () => {
    const bcrypt = require('bcryptjs');
    const user = await createUser();
    const t = await generateUserTokens(user);
    const sessionId = verifyAccessToken(t.accessToken).sessionId;
    await prisma.refreshSession.update({ where: { sessionId }, data: { tokenHash: await bcrypt.hash(t.refreshToken, 4) } });
    const next = await refreshTokens(t.refreshToken);
    const s = await prisma.refreshSession.findUnique({ where: { sessionId } });
    expect(next.accessToken).toEqual(expect.any(String));
    expect(s?.tokenHash).toMatch(/^hmac256:/);
  });

  it('logout revokes the session; its refresh token no longer works', async () => {
    const user = await createUser();
    const t = await generateUserTokens(user);
    await logoutCurrentDevice(verifyAccessToken(t.accessToken).sessionId, user.id);
    await expect(refreshTokens(t.refreshToken)).rejects.toThrow(/invalid or expired/i);
  });
});

describe('F-07 atomic Google identity linking (real DB)', () => {
  it('two concurrent link attempts for one account: exactly one succeeds', async () => {
    const user = await createUser({ email: 'owner@gmail.com', isEmailVerified: true });
    const results = await concurrently([
      () => userRepository.linkGoogleIdentity(user.id, 'sub-A', { clearPassword: false }),
      () => userRepository.linkGoogleIdentity(user.id, 'sub-B', { clearPassword: false }),
    ]);
    const values = results.map((r) => (r.status === 'fulfilled' ? r.value : 'error'));
    expect(values.filter((v) => v === true)).toHaveLength(1);
    expect(values.filter((v) => v === false)).toHaveLength(1);
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(['sub-A', 'sub-B']).toContain(row?.googleId);
  });

  it('a Google subject already owned by another account cannot be linked (unique googleId)', async () => {
    await createUser({ googleId: 'sub-taken' });
    const other = await createUser();
    await expect(userRepository.linkGoogleIdentity(other.id, 'sub-taken', { clearPassword: false })).resolves.toBe(false);
  });

  it('claiming an unverified account clears the local password', async () => {
    const user = await createUser({ password: 'hash-set-by-squatter', isEmailVerified: false });
    await expect(userRepository.linkGoogleIdentity(user.id, 'sub-real', { clearPassword: true })).resolves.toBe(true);
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.password).toBeNull();
    expect(row?.isEmailVerified).toBe(true);
  });
});
