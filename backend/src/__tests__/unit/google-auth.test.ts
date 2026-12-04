/**
 * google-auth.test.ts — Google ID token verification and sign-in behaviour
 *
 * Deterministic: no network. Google's JWKS endpoint is replaced by a mocked
 * global `fetch` that serves a locally generated RSA key. Tokens are signed with
 * that key (valid) or with a different key (forged). The user repository is mocked.
 */
import { generateKeyPairSync, createSign, KeyObject } from 'crypto';
import jwt from 'jsonwebtoken';

process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
process.env.JWT_ACCESS_SECRET = 'unit-test-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'unit-test-refresh-secret-0123456789abcdef';

jest.mock('../../repositories/user.repository', () => ({
  userRepository: {
    findByGoogleId: jest.fn(),
    findByEmail: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    createRefreshSession: jest.fn(),
    linkGoogleIdentity: jest.fn(),
    findById: jest.fn(),
    revokeAllUserSessions: jest.fn(),
  },
}));
jest.mock('../../services/auth-challenge.service', () => ({
  consumeGoogleChallenge: jest.fn(),
  createGoogleChallenge: jest.fn(),
  GOOGLE_BINDING_COOKIE: 'rawaqa_g_bind',
  GOOGLE_CHALLENGE_TTL_MS: 300000,
}));
jest.mock('../../services/sms.service', () => ({ smsService: {} }));
jest.mock('../../services/email.service', () => ({ emailService: {} }));
jest.mock('../../config/logger', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
  logWarn: jest.fn(),
}));

/* eslint-disable @typescript-eslint/no-var-requires */
const { userRepository } = require('../../repositories/user.repository');
const { logError, logInfo, logWarn } = require('../../config/logger');
const { env } = require('../../config/env');
const { googleAuth } = require('../../services/auth.service');
const { consumeGoogleChallenge } = require('../../services/auth-challenge.service');
const {
  verifyGoogleIdToken,
  resetGoogleKeyCache,
  GOOGLE_JWKS_URL,
  GoogleTokenError,
} = require('../../lib/google-id-token');

const CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
const KID = 'test-key-1';

const makeKeyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const good = makeKeyPair();
const attacker = makeKeyPair();

const jwksFor = (publicKey: KeyObject) => ({
  keys: [{ ...(publicKey.export({ format: 'jwk' }) as object), kid: KID, alg: 'RS256', use: 'sig' }],
});

const now = () => Math.floor(Date.now() / 1000);

const baseClaims = () => ({
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  sub: 'google-sub-123',
  email: 'Customer@Example.com',
  email_verified: true,
  given_name: 'Sara',
  family_name: 'Ali',
  nonce: 'nonce-abc',
  iat: now() - 10,
  exp: now() + 3600,
});

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

// Manual RS256 signing so claims such as iat can be omitted exactly as written.
const sign = (
  claims: Record<string, unknown>,
  privateKey: KeyObject = good.privateKey,
  header: Record<string, unknown> = {}
): string => {
  const signingInput = `${b64url({ alg: 'RS256', typ: 'JWT', kid: KID, ...header })}.${b64url(claims)}`;
  const signature = createSign('RSA-SHA256').update(signingInput).sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
};

const mockJwks = (publicKey: KeyObject = good.publicKey) =>
  jest.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(JSON.stringify(jwksFor(publicKey)), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
      })
  );

let fetchSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  resetGoogleKeyCache();
  fetchSpy = mockJwks();
  env.GOOGLE_CLIENT_ID = CLIENT_ID;
  env.GOOGLE_NONCE_REQUIRED = true;
  consumeGoogleChallenge.mockResolvedValue(true);
});
afterEach(() => fetchSpy.mockRestore());

const expectRejected = async (token: string, message?: RegExp) => {
  const p = verifyGoogleIdToken(token, { clientIds: [CLIENT_ID] });
  await expect(p).rejects.toBeInstanceOf(GoogleTokenError);
  if (message) await expect(verifyGoogleIdToken(token, { clientIds: [CLIENT_ID] })).rejects.toThrow(message);
};

describe('verifyGoogleIdToken', () => {
  it('1. accepts a valid, correctly signed token and returns its claims', async () => {
    const claims = await verifyGoogleIdToken(sign(baseClaims()), { clientIds: [CLIENT_ID] });
    expect(claims.sub).toBe('google-sub-123');
    expect(claims.email_verified).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(GOOGLE_JWKS_URL, expect.anything());
  });

  it('accepts the bare "accounts.google.com" issuer', async () => {
    await expect(
      verifyGoogleIdToken(sign({ ...baseClaims(), iss: 'accounts.google.com' }), { clientIds: [CLIENT_ID] })
    ).resolves.toBeDefined();
  });

  it('2. rejects a token signed with a different key (invalid signature)', async () => {
    await expectRejected(sign(baseClaims(), attacker.privateKey), /signature/i);
  });

  it('2b. rejects a valid token whose payload was tampered with after signing', async () => {
    const [h, , s] = sign(baseClaims()).split('.');
    const tampered = `${h}.${b64url({ ...baseClaims(), email: 'victim@example.com' })}.${s}`;
    await expectRejected(tampered, /signature/i);
  });

  it('2c. rejects a forged, unsigned token that only claims to come from Google (the original ISSUE-01 attack)', async () => {
    const forged = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(baseClaims())}.`;
    await expectRejected(forged);
    const forgedWithJunkSig = `${b64url({ alg: 'RS256', kid: KID })}.${b64url(baseClaims())}.AAAA`;
    await expectRejected(forgedWithJunkSig, /signature/i);
  });

  it('2d. rejects algorithm confusion (HS256, none)', async () => {
    const hs = jwt.sign(baseClaims(), 'secret', { algorithm: 'HS256', noTimestamp: true, header: { alg: 'HS256', kid: KID } as any });
    await expectRejected(hs, /algorithm/i);
  });

  it('3. rejects an expired token', async () => {
    await expectRejected(sign({ ...baseClaims(), iat: now() - 7200, exp: now() - 3600 }), /expired/i);
  });

  it('4. rejects a token issued for a different audience (another application)', async () => {
    await expectRejected(sign({ ...baseClaims(), aud: 'someone-elses-client.apps.googleusercontent.com' }), /audience/i);
  });

  it('5. rejects a wrong issuer', async () => {
    await expectRejected(sign({ ...baseClaims(), iss: 'https://evil.example.com' }), /issuer/i);
  });

  it('6. rejects malformed tokens', async () => {
    for (const bad of ['', 'abc', 'a.b', 'a.b.c.d', '..', 'a..c', '###.###.###', 'x'.repeat(9000)]) {
      await expect(verifyGoogleIdToken(bad, { clientIds: [CLIENT_ID] })).rejects.toBeInstanceOf(GoogleTokenError);
    }
    await expect(verifyGoogleIdToken(undefined as any, { clientIds: [CLIENT_ID] })).rejects.toBeInstanceOf(GoogleTokenError);
  });

  it('7. rejects tokens that miss required claims', async () => {
    for (const drop of ['sub', 'email', 'exp', 'iat', 'iss', 'aud']) {
      const claims: Record<string, unknown> = baseClaims();
      delete claims[drop];
      await expect(verifyGoogleIdToken(sign(claims), { clientIds: [CLIENT_ID] })).rejects.toBeInstanceOf(GoogleTokenError);
    }
  });

  it('7b. rejects a token without a key id', async () => {
    const signingInput = `${b64url({ alg: 'RS256' })}.${b64url(baseClaims())}`;
    const sig = createSign('RSA-SHA256').update(signingInput).sign(good.privateKey).toString('base64url');
    await expectRejected(`${signingInput}.${sig}`, /key id/i);
  });

  it('8. rejects an unverified email (false, "false", missing)', async () => {
    for (const value of [false, 'false', 'true', 1, undefined, null]) {
      const claims: Record<string, unknown> = { ...baseClaims(), email_verified: value };
      if (value === undefined) delete claims.email_verified;
      await expectRejected(sign(claims), /not verified/i);
    }
  });

  it('9. fails closed when the Google key service is unavailable', async () => {
    fetchSpy.mockRestore();
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    await expectRejected(sign(baseClaims()), /unavailable/i);

    resetGoogleKeyCache();
    fetchSpy.mockRestore();
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('boom', { status: 503 }));
    await expectRejected(sign(baseClaims()), /unavailable/i);

    resetGoogleKeyCache();
    fetchSpy.mockRestore();
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('not json', { status: 200 }));
    await expectRejected(sign(baseClaims()), /invalid response/i);
  });

  it('9b. rejects a token whose key id is unknown', async () => {
    await expectRejected(sign(baseClaims(), good.privateKey, { kid: 'unknown-kid' }), /unknown signing key/i);
  });

  it('9c. fails closed when no client ID is configured', async () => {
    await expect(verifyGoogleIdToken(sign(baseClaims()), { clientIds: [] })).rejects.toThrow(/not configured/i);
    await expect(verifyGoogleIdToken(sign(baseClaims()), { clientIds: ['  '] })).rejects.toThrow(/not configured/i);
  });

  it('caches Google keys between verifications', async () => {
    await verifyGoogleIdToken(sign(baseClaims()), { clientIds: [CLIENT_ID] });
    await verifyGoogleIdToken(sign(baseClaims()), { clientIds: [CLIENT_ID] });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('googleAuth (sign-in flow)', () => {
  const storedUser = (over: Record<string, unknown> = {}) => ({
    id: 'user-1',
    email: 'customer@example.com',
    firstName: 'Sara',
    lastName: 'Ali',
    role: 'customer',
    isActive: true,
    isEmailVerified: true,
    googleId: null,
    ...over,
  });

  const noSessionOrAccountCreated = () => {
    expect(userRepository.create).not.toHaveBeenCalled();
    expect(userRepository.update).not.toHaveBeenCalled();
    expect(userRepository.createRefreshSession).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    userRepository.findByGoogleId.mockResolvedValue(null);
    userRepository.findByEmail.mockResolvedValue(null);
    userRepository.create.mockImplementation(async (d: any) => storedUser({ ...d, id: 'new-user' }));
    userRepository.update.mockImplementation(async (id: string, d: any) => storedUser({ id, ...d }));
    userRepository.createRefreshSession.mockResolvedValue({});
    userRepository.linkGoogleIdentity.mockResolvedValue(true);
    userRepository.revokeAllUserSessions.mockResolvedValue(undefined);
  });

  it('1. valid token creates a new verified customer and a session', async () => {
    const res = await googleAuth(sign(baseClaims()), { ip: '1.2.3.4' });
    expect(userRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'customer@example.com', googleId: 'google-sub-123', role: 'customer', isEmailVerified: true })
    );
    expect(userRepository.createRefreshSession).toHaveBeenCalledTimes(1);
    expect(res.accessToken).toEqual(expect.any(String));
    expect(res.refreshToken).toEqual(expect.any(String));
    expect(res.user.role).toBe('customer');
  });

  it('never assigns a privileged role from token claims', async () => {
    await googleAuth(sign({ ...baseClaims(), role: 'super_admin', roles: ['admin'] }));
    expect(userRepository.create.mock.calls[0][0].role).toBe('customer');
  });

  it('existing user matched by Google subject signs in without creating an account', async () => {
    userRepository.findByGoogleId.mockResolvedValue(storedUser({ googleId: 'google-sub-123' }));
    const res = await googleAuth(sign(baseClaims()));
    expect(userRepository.create).not.toHaveBeenCalled();
    expect(res.user.id).toBe('user-1');
    expect(userRepository.createRefreshSession).toHaveBeenCalledTimes(1);
  });

  // ── F-07 account-linking policy (replaces the old test 10, which asserted the
  //    vulnerable behaviour: auto-linking an UNVERIFIED local account on a
  //    domain Google is not authoritative for) ──────────────────────────────
  it('10. F-07: does NOT auto-link a local account when Google is not authoritative for the email', async () => {
    userRepository.findByEmail.mockResolvedValue(storedUser({ isEmailVerified: false }));
    await expect(googleAuth(sign(baseClaims()))).rejects.toMatchObject({ code: 'GOOGLE_LINK_REQUIRED' });
    expect(userRepository.linkGoogleIdentity).not.toHaveBeenCalled();
    noSessionOrAccountCreated();
  });

  it('10a. F-07: not authoritative even if the local email is verified -> explicit link required', async () => {
    userRepository.findByEmail.mockResolvedValue(storedUser({ isEmailVerified: true }));
    await expect(googleAuth(sign(baseClaims()))).rejects.toMatchObject({ code: 'GOOGLE_LINK_REQUIRED' });
    expect(userRepository.linkGoogleIdentity).not.toHaveBeenCalled();
  });

  it('10c. F-07: gmail.com + verified local account links without touching password or sessions', async () => {
    const gmail = 'customer@gmail.com';
    userRepository.findByEmail.mockResolvedValue(storedUser({ email: gmail, isEmailVerified: true }));
    userRepository.findById.mockResolvedValue(storedUser({ email: gmail, googleId: 'google-sub-123' }));
    await googleAuth(sign({ ...baseClaims(), email: gmail }));
    expect(userRepository.linkGoogleIdentity).toHaveBeenCalledWith('user-1', 'google-sub-123', { clearPassword: false });
    expect(userRepository.revokeAllUserSessions).not.toHaveBeenCalled();
    expect(userRepository.create).not.toHaveBeenCalled();
    const updates = userRepository.update.mock.calls[0][1];
    expect(updates).not.toHaveProperty('role');
    expect(updates).not.toHaveProperty('email');
  });

  it('10d. F-07: authoritative Workspace (hd) + UNVERIFIED local account: link, clear password, revoke sessions', async () => {
    const ws = 'owner@company.example';
    userRepository.findByEmail.mockResolvedValue(storedUser({ email: ws, isEmailVerified: false }));
    userRepository.findById.mockResolvedValue(storedUser({ email: ws, googleId: 'google-sub-123' }));
    await googleAuth(sign({ ...baseClaims(), email: ws, hd: 'company.example' }));
    expect(userRepository.linkGoogleIdentity).toHaveBeenCalledWith('user-1', 'google-sub-123', { clearPassword: true });
    expect(userRepository.revokeAllUserSessions).toHaveBeenCalledWith('user-1');
  });

  it('10e. F-07: a concurrent link that loses the race is a conflict and creates no session', async () => {
    const gmail = 'customer@gmail.com';
    userRepository.findByEmail.mockResolvedValue(storedUser({ email: gmail, isEmailVerified: true }));
    userRepository.linkGoogleIdentity.mockResolvedValue(false);
    await expect(googleAuth(sign({ ...baseClaims(), email: gmail }))).rejects.toThrow(/conflict/);
    expect(userRepository.createRefreshSession).not.toHaveBeenCalled();
  });

  it('10f. F-07: concurrent first sign-in (unique violation on create) reuses the row created by the winner', async () => {
    const dup: any = new Error('Unique constraint failed'); dup.code = 'P2002';
    userRepository.create.mockRejectedValue(dup);
    userRepository.findByGoogleId.mockResolvedValueOnce(null).mockResolvedValueOnce(storedUser({ id: 'winner', googleId: 'google-sub-123' }));
    const res = await googleAuth(sign(baseClaims()));
    expect(res.user.id).toBe('winner');
    expect(userRepository.createRefreshSession).toHaveBeenCalledTimes(1);
  });

  it('10b. rejects when the email belongs to an account linked to a different Google subject', async () => {
    userRepository.findByEmail.mockResolvedValue(storedUser({ googleId: 'another-google-sub' }));
    await expect(googleAuth(sign(baseClaims()))).rejects.toThrow(/Invalid Google account/);
    noSessionOrAccountCreated();
  });

  it('rejects a deactivated account', async () => {
    userRepository.findByGoogleId.mockResolvedValue(storedUser({ googleId: 'google-sub-123', isActive: false }));
    await expect(googleAuth(sign(baseClaims()))).rejects.toThrow(/deactivated/i);
    expect(userRepository.createRefreshSession).not.toHaveBeenCalled();
  });

  describe('invalid credentials never create accounts or sessions', () => {
    const cases: Array<[string, () => string]> = [
      ['invalid signature', () => sign(baseClaims(), attacker.privateKey)],
      ['expired token', () => sign({ ...baseClaims(), iat: now() - 7200, exp: now() - 3600 })],
      ['wrong audience', () => sign({ ...baseClaims(), aud: 'other-app' })],
      ['wrong issuer', () => sign({ ...baseClaims(), iss: 'https://evil.example.com' })],
      ['malformed token', () => 'not-a-jwt'],
      ['missing sub', () => { const c: any = baseClaims(); delete c.sub; return sign(c); }],
      ['missing email', () => { const c: any = baseClaims(); delete c.email; return sign(c); }],
      ['unverified email', () => sign({ ...baseClaims(), email_verified: false })],
      ['string "false" email_verified', () => sign({ ...baseClaims(), email_verified: 'false' })],
      ['unsigned forged token (alg none)', () => `${b64url({ alg: 'none' })}.${b64url(baseClaims())}.`],
      ['access token style credential', () => 'ya29.a0AfH6SMBx-fake-access-token'],
    ];
    it.each(cases)('%s', async (_name, make) => {
      await expect(googleAuth(make())).rejects.toThrow(/Invalid or expired Google token/);
      noSessionOrAccountCreated();
    });
  });

  it('9. Google key service failure rejects the login and creates nothing', async () => {
    resetGoogleKeyCache();
    fetchSpy.mockRestore();
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    await expect(googleAuth(sign(baseClaims()))).rejects.toThrow(/Invalid or expired Google token/);
    noSessionOrAccountCreated();
  });

  it('fails closed when GOOGLE_CLIENT_ID is not configured', async () => {
    env.GOOGLE_CLIENT_ID = undefined;
    await expect(googleAuth(sign(baseClaims()))).rejects.toThrow(/not configured/i);
    noSessionOrAccountCreated();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('requires a credential', async () => {
    await expect(googleAuth('')).rejects.toThrow(/required/i);
    noSessionOrAccountCreated();
  });

  it('only contacts Google\'s JWKS endpoint (no tokeninfo / userinfo fallbacks)', async () => {
    await googleAuth(sign(baseClaims())).catch(() => undefined);
    await googleAuth('ya29.fake').catch(() => undefined);
    for (const call of fetchSpy.mock.calls) {
      expect(call[0]).toBe(GOOGLE_JWKS_URL);
    }
  });

  it('never logs the credential', async () => {
    const good1 = sign(baseClaims());
    const bad1 = sign(baseClaims(), attacker.privateKey);
    await googleAuth(good1);
    await googleAuth(bad1).catch(() => undefined);
    const logged = JSON.stringify([...logError.mock.calls, ...logInfo.mock.calls, ...logWarn.mock.calls], (_k, v) =>
      v instanceof Error ? { message: v.message, stack: v.stack } : v
    );
    expect(logged).not.toContain(good1);
    expect(logged).not.toContain(bad1);
    expect(logged).not.toContain(good1.split('.')[1]);
    expect(logged).not.toContain(bad1.split('.')[2]);
  });
});

describe('nonce validation in the verifier', () => {
  it('accepts a matching expected nonce', async () => {
    await expect(
      verifyGoogleIdToken(sign(baseClaims()), { clientIds: [CLIENT_ID], expectedNonce: 'nonce-abc' })
    ).resolves.toBeDefined();
  });

  it('rejects a different nonce', async () => {
    await expect(
      verifyGoogleIdToken(sign(baseClaims()), { clientIds: [CLIENT_ID], expectedNonce: 'other' })
    ).rejects.toThrow(/Invalid token nonce/);
  });

  it('rejects a token without nonce when one is expected', async () => {
    const c: any = baseClaims();
    delete c.nonce;
    await expect(
      verifyGoogleIdToken(sign(c), { clientIds: [CLIENT_ID], expectedNonce: 'nonce-abc' })
    ).rejects.toThrow(/Missing token nonce/);
  });
});

describe('Google signing key rotation', () => {
  const rotated = makeKeyPair();
  const ROTATED_KID = 'test-key-2';
  const signRotated = (claims: Record<string, unknown>) => sign(claims, rotated.privateKey, { kid: ROTATED_KID });
  const serve = (keys: Array<{ pub: KeyObject; kid: string }>) =>
    jest.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            keys: keys.map((k) => ({ ...(k.pub.export({ format: 'jwk' }) as object), kid: k.kid, alg: 'RS256', use: 'sig' })),
          }),
          { status: 200, headers: { 'cache-control': 'public, max-age=3600' } }
        )
    );

  afterEach(() => jest.restoreAllMocks());

  it('refetches keys for an unknown kid after the minimum interval and accepts the rotated key', async () => {
    fetchSpy.mockRestore();
    fetchSpy = serve([{ pub: good.publicKey, kid: KID }]);
    const t0 = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(t0);
    await verifyGoogleIdToken(sign(baseClaims()), { clientIds: [CLIENT_ID] });

    // Google rotates: the new key is published
    fetchSpy.mockRestore();
    fetchSpy = serve([{ pub: good.publicKey, kid: KID }, { pub: rotated.publicKey, kid: ROTATED_KID }]);

    // Within 60 s an unknown kid is NOT refetched (protects against kid flooding)
    nowSpy.mockReturnValue(t0 + 30_000);
    await expect(verifyGoogleIdToken(signRotated(baseClaims()), { clientIds: [CLIENT_ID] })).rejects.toThrow(/Unknown signing key/);
    expect(fetchSpy).not.toHaveBeenCalled();

    // After 60 s it refetches once and accepts the rotated key
    nowSpy.mockReturnValue(t0 + 61_000);
    await expect(verifyGoogleIdToken(signRotated(baseClaims()), { clientIds: [CLIENT_ID] })).resolves.toBeDefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('drops retired keys once the cache expires', async () => {
    fetchSpy.mockRestore();
    fetchSpy = serve([{ pub: good.publicKey, kid: KID }]);
    const t0 = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(t0);
    await verifyGoogleIdToken(sign(baseClaims()), { clientIds: [CLIENT_ID] });

    fetchSpy.mockRestore();
    fetchSpy = serve([{ pub: rotated.publicKey, kid: ROTATED_KID }]);
    nowSpy.mockReturnValue(t0 + 3_601_000); // past max-age=3600
    await expect(verifyGoogleIdToken(sign(baseClaims()), { clientIds: [CLIENT_ID] })).rejects.toThrow(/Unknown signing key/);
  });
});

describe('googleAuth nonce / replay protection', () => {
  beforeEach(() => {
    userRepository.findByGoogleId.mockResolvedValue(null);
    userRepository.findByEmail.mockResolvedValue(null);
    userRepository.create.mockImplementation(async (d: any) => ({ id: 'u1', role: 'customer', isActive: true, ...d }));
    userRepository.update.mockImplementation(async (id: string, d: any) => ({ id, role: 'customer', isActive: true, email: 'customer@example.com', ...d }));
    userRepository.createRefreshSession.mockResolvedValue({});
  });

  const nothingCreated = () => {
    expect(userRepository.create).not.toHaveBeenCalled();
    expect(userRepository.createRefreshSession).not.toHaveBeenCalled();
  };

  it('passes the token nonce and the browser binding to the challenge store', async () => {
    await googleAuth(sign(baseClaims()), undefined, { bindingSecret: 'bind-1' });
    expect(consumeGoogleChallenge).toHaveBeenCalledWith('nonce-abc', 'bind-1');
  });

  it('rejects a token without nonce', async () => {
    const c: any = baseClaims();
    delete c.nonce;
    await expect(googleAuth(sign(c), undefined, { bindingSecret: 'bind-1' })).rejects.toThrow(/Invalid or expired Google token/);
    expect(consumeGoogleChallenge).not.toHaveBeenCalled();
    nothingCreated();
  });

  it('rejects an unknown or expired nonce', async () => {
    consumeGoogleChallenge.mockResolvedValue(false);
    await expect(googleAuth(sign(baseClaims()), undefined, { bindingSecret: 'bind-1' })).rejects.toThrow(/Invalid or expired Google token/);
    nothingCreated();
  });

  it('rejects a reused nonce (second redemption of the same token)', async () => {
    consumeGoogleChallenge.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const token = sign(baseClaims());
    await googleAuth(token, undefined, { bindingSecret: 'bind-1' });
    jest.clearAllMocks();
    consumeGoogleChallenge.mockResolvedValue(false);
    await expect(googleAuth(token, undefined, { bindingSecret: 'bind-1' })).rejects.toThrow(/Invalid or expired Google token/);
    nothingCreated();
  });

  it('rejects when the binding cookie is missing (login CSRF / token from another browser)', async () => {
    consumeGoogleChallenge.mockImplementation(async (_n: string, b: string) => b === 'bind-1');
    await expect(googleAuth(sign(baseClaims()), undefined, {})).rejects.toThrow(/Invalid or expired Google token/);
    await expect(googleAuth(sign(baseClaims()), undefined, { bindingSecret: 'attacker' })).rejects.toThrow(/Invalid or expired Google token/);
    nothingCreated();
  });

  it('does not consult the challenge store for a token that fails verification', async () => {
    await expect(googleAuth(sign(baseClaims(), attacker.privateKey), undefined, { bindingSecret: 'bind-1' })).rejects.toThrow();
    expect(consumeGoogleChallenge).not.toHaveBeenCalled();
  });

  it('can be disabled explicitly for a staged rollout', async () => {
    env.GOOGLE_NONCE_REQUIRED = false;
    const c: any = baseClaims();
    delete c.nonce;
    await expect(googleAuth(sign(c))).resolves.toBeDefined();
    expect(consumeGoogleChallenge).not.toHaveBeenCalled();
  });

  it('propagates a session creation failure and returns no tokens', async () => {
    userRepository.createRefreshSession.mockRejectedValue(new Error('db down'));
    await expect(googleAuth(sign(baseClaims()), undefined, { bindingSecret: 'bind-1' })).rejects.toThrow('db down');
  });
});

describe('googleLogin controller', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { googleLogin } = require('../../controllers/auth.controller');

  const mockRes = () => {
    const res: any = { cookies: [] as string[], cleared: [] as string[] };
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    res.cookie = jest.fn((name: string) => { res.cookies.push(name); return res; });
    res.clearCookie = jest.fn((name: string) => { res.cleared.push(name); return res; });
    res.setHeader = jest.fn();
    return res;
  };
  const mockReq = (credential: unknown, cookie?: string) => ({
    body: { credential },
    cookies: cookie ? { rawaqa_g_bind: cookie } : {},
    headers: {},
    ip: '1.2.3.4',
    socket: {},
  });

  beforeEach(() => {
    userRepository.findByGoogleId.mockResolvedValue(null);
    userRepository.findByEmail.mockResolvedValue(null);
    userRepository.create.mockImplementation(async (d: any) => ({ id: 'u1', role: 'customer', isActive: true, ...d }));
    userRepository.update.mockImplementation(async (id: string, d: any) => ({ id, role: 'customer', isActive: true, email: 'customer@example.com', ...d }));
    userRepository.createRefreshSession.mockResolvedValue({});
  });

  it('sets auth cookies and clears the binding cookie on success', async () => {
    const res = mockRes();
    await googleLogin(mockReq(sign(baseClaims()), 'bind-1'), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.cookies).toEqual(['accessToken', 'refreshToken']);
    expect(res.cleared).toContain('rawaqa_g_bind');
  });

  it.each([
    ['invalid signature', () => sign(baseClaims(), attacker.privateKey)],
    ['malformed token', () => 'x.y'],
  ])('%s: 401, no auth cookies, binding cookie cleared', async (_n, make) => {
    const res = mockRes();
    await googleLogin(mockReq(make(), 'bind-1'), res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.cookies).toEqual([]);
    expect(res.cleared).toContain('rawaqa_g_bind');
  });

  it('reused nonce: 401 and no auth cookies', async () => {
    consumeGoogleChallenge.mockResolvedValue(false);
    const res = mockRes();
    await googleLogin(mockReq(sign(baseClaims()), 'bind-1'), res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.cookies).toEqual([]);
  });

  it('session creation failure: 500 and no auth cookies', async () => {
    userRepository.createRefreshSession.mockRejectedValue(new Error('db down'));
    const res = mockRes();
    await googleLogin(mockReq(sign(baseClaims()), 'bind-1'), res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.cookies).toEqual([]);
  });

  it('missing configuration: 401', async () => {
    env.GOOGLE_CLIENT_ID = undefined;
    const res = mockRes();
    await googleLogin(mockReq(sign(baseClaims()), 'bind-1'), res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.cookies).toEqual([]);
  });

  it('missing credential: 400', async () => {
    const res = mockRes();
    await googleLogin(mockReq(undefined, 'bind-1'), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('googleNonce + header binding', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { googleNonce, googleLogin } = require('../../controllers/auth.controller');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createGoogleChallenge } = require('../../services/auth-challenge.service');
  const mkRes = () => {
    const res: any = { cookies: [] as any[] };
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    res.cookie = jest.fn((name: string, _v: string, opts: any) => { res.cookies.push({ name, opts }); return res; });
    res.clearCookie = jest.fn(() => res);
    res.setHeader = jest.fn();
    return res;
  };

  it('issues a nonce, sets an httpOnly binding cookie and disables caching', async () => {
    createGoogleChallenge.mockResolvedValue({ nonce: 'n1', bindingSecret: 'b1', expiresAt: new Date(Date.now() + 300000) });
    const res = mkRes();
    await googleNonce({}, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ nonce: 'n1', binding: 'b1' });
    expect(res.cookies[0]).toMatchObject({ name: 'rawaqa_g_bind', opts: expect.objectContaining({ httpOnly: true, maxAge: 300000 }) });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('accepts the binding from the X-Google-Binding header when the cookie is blocked', async () => {
    userRepository.findByGoogleId.mockResolvedValue(null);
    userRepository.findByEmail.mockResolvedValue(null);
    userRepository.create.mockImplementation(async (d: any) => ({ id: 'u1', role: 'customer', isActive: true, ...d }));
    userRepository.update.mockImplementation(async (id: string, d: any) => ({ id, role: 'customer', isActive: true, email: 'customer@example.com', ...d }));
    userRepository.createRefreshSession.mockResolvedValue({});
    const res = mkRes();
    await googleLogin({ body: { credential: sign(baseClaims()) }, cookies: {}, headers: { 'x-google-binding': 'hdr-bind' }, ip: '1.1.1.1', socket: {} }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(consumeGoogleChallenge).toHaveBeenCalledWith('nonce-abc', 'hdr-bind');
  });

  it('nonce endpoint failure returns 500 without a cookie', async () => {
    createGoogleChallenge.mockRejectedValue(new Error('db down'));
    const res = mkRes();
    await googleNonce({}, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.cookies).toHaveLength(0);
  });
});