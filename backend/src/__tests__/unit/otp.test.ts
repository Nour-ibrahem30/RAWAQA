/**
 * otp.test.ts — OTP randomness, keyed hashing, constant-time checks, attempt
 * limits, single use under concurrency and resend cooldown.
 */
process.env.JWT_ACCESS_SECRET = 'unit-test-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'unit-test-refresh-secret-0123456789abcdef';

type Tok = { id: string; userId: string; purpose: string; code: string; used: boolean; attempts: number; expiresAt: Date; createdAt: Date; phone?: string };
const mockTokens: Tok[] = [];

jest.mock('../../repositories/user.repository', () => ({
  userRepository: {
    findByPhone: jest.fn(async () => ({ id: 'u1', phone: '01000000000', isActive: true })),
    findById: jest.fn(async () => ({ id: 'u1', phone: '01000000000', isPhoneVerified: false })),
    update: jest.fn(async () => ({})),
    revokeAllUserSessions: jest.fn(async () => undefined),
    deleteOtpTokens: jest.fn(async (userId: string, purpose: string) => {
      for (let i = mockTokens.length - 1; i >= 0; i--) {
        const t = mockTokens[i]!;
        if (t.userId === userId && t.purpose === purpose && !t.used) mockTokens.splice(i, 1);
      }
    }),
    createOtpToken: jest.fn(async (d: any) => {
      const t = { id: `t${mockTokens.length + 1}`, used: false, attempts: 0, createdAt: new Date(), ...d };
      mockTokens.push(t);
      return t;
    }),
    findLatestOtpToken: jest.fn(async (userId: string, purpose: string) =>
      [...mockTokens].reverse().find((t) => t.userId === userId && t.purpose === purpose) ?? null),
    findValidOtpToken: jest.fn(async ({ userId, purpose }: any) =>
      [...mockTokens].reverse().find((t) => t.userId === userId && t.purpose === purpose && !t.used && t.expiresAt > new Date()) ?? null),
    incrementOtpAttempts: jest.fn(async (id: string) => {
      const t = mockTokens.find((x) => x.id === id)!;
      t.attempts += 1;
      return { ...t };
    }),
    consumeOtpToken: jest.fn(async (id: string) => {
      const t = mockTokens.find((x) => x.id === id);
      if (!t || t.used || t.expiresAt <= new Date()) return false;
      t.used = true;
      return true;
    }),
  },
}));
const mockSent: string[] = [];
jest.mock('../../services/sms.service', () => ({
  smsService: { sendOTP: jest.fn(async (_p: string, code: string) => { mockSent.push(code); return { success: true }; }) },
}));
jest.mock('../../services/email.service', () => ({ emailService: {} }));
jest.mock('../../services/auth-challenge.service', () => ({ consumeGoogleChallenge: jest.fn() }));
jest.mock('../../config/logger', () => ({ logInfo: jest.fn(), logWarn: jest.fn(), logError: jest.fn() }));

/* eslint-disable @typescript-eslint/no-var-requires */
const { generateNumericOtp, hashOtp, otpMatches, legacyHashOtp } = require('../../lib/otp');
const auth = require('../../services/auth.service');
const { logInfo, logWarn, logError } = require('../../config/logger');

beforeEach(() => {
  mockTokens.length = 0;
  mockSent.length = 0;
  jest.clearAllMocks();
});

describe('OTP primitives', () => {
  it('always produces exactly 6 digits, including leading zeros', () => {
    for (let i = 0; i < 2000; i++) expect(generateNumericOtp()).toMatch(/^\d{6}$/);
  });

  it('uses the whole range (rough uniformity check on the first digit)', () => {
    const counts = new Array(10).fill(0);
    for (let i = 0; i < 20000; i++) counts[Number(generateNumericOtp()[0])]++;
    for (const c of counts) expect(c).toBeGreaterThan(1600); // expected 2000 each
  });

  it('does not use Math.random', () => {
    const spy = jest.spyOn(Math, 'random');
    generateNumericOtp();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('hash is keyed: a different secret gives a different hash', () => {
    expect(hashOtp('123456', 'a'.repeat(32))).not.toBe(hashOtp('123456', 'b'.repeat(32)));
  });

  it('matches only the right code and rejects non-numeric input', () => {
    const s = 'k'.repeat(32);
    const h = hashOtp('012345', s);
    expect(otpMatches('012345', h, s)).toBe(true);
    expect(otpMatches('012346', h, s)).toBe(false);
    expect(otpMatches('12345a', h, s)).toBe(false);
    expect(otpMatches(undefined as any, h, s)).toBe(false);
  });

  it('accepts codes issued before the upgrade (legacy unkeyed hash)', () => {
    expect(otpMatches('654321', legacyHashOtp('654321'), 'k'.repeat(32))).toBe(true);
  });
});

describe('phone OTP flow', () => {
  it('stores only a keyed hash and never logs the code', async () => {
    await auth.sendPhoneVerification('u1');
    const code = mockSent[0]!;
    expect(mockTokens[0]!.code).not.toContain(code);
    expect(mockTokens[0]!.code).toHaveLength(64);
    const logged = JSON.stringify([logInfo.mock.calls, logWarn.mock.calls, logError.mock.calls]);
    expect(logged).not.toContain(code);
  });

  it('verifies once; a second use of the same code fails', async () => {
    await auth.sendPhoneVerification('u1');
    const code = mockSent[0]!;
    await expect(auth.verifyPhone('u1', code)).resolves.toBeUndefined();
    await expect(auth.verifyPhone('u1', code)).rejects.toThrow(/not found or expired/);
  });

  it('concurrent correct submissions: only one succeeds', async () => {
    await auth.sendPhoneVerification('u1');
    const code = mockSent[0]!;
    const results = await Promise.allSettled([1, 2, 3, 4, 5].map(() => auth.verifyPhone('u1', code)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('locks after 5 wrong attempts, even if the 6th is correct', async () => {
    await auth.sendPhoneVerification('u1');
    const code = mockSent[0]!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await expect(auth.verifyPhone('u1', wrong)).rejects.toThrow(/Invalid OTP/);
    await expect(auth.verifyPhone('u1', code)).rejects.toThrow(/Too many wrong attempts/);
  });

  it('rejects an expired code', async () => {
    await auth.sendPhoneVerification('u1');
    mockTokens[0]!.expiresAt = new Date(Date.now() - 1000);
    await expect(auth.verifyPhone('u1', mockSent[0]!)).rejects.toThrow(/not found or expired/);
  });

  it('enforces a resend cooldown', async () => {
    await auth.sendPhoneVerification('u1');
    await expect(auth.sendPhoneVerification('u1')).rejects.toThrow(/wait/);
    expect(mockSent).toHaveLength(1);
  });

  it('forgot-password hides the cooldown (no account enumeration)', async () => {
    await auth.forgotPassword('01000000000');
    await expect(auth.forgotPassword('01000000000')).resolves.toBeUndefined();
    expect(mockSent).toHaveLength(1);
  });
});
