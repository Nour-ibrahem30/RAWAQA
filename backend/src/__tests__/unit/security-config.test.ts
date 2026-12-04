/**
 * security-config.test.ts — F-01, F-02, F-15, F-19, NEW-01, NEW-02 regression tests.
 *
 * Deterministic and offline. HTTP behaviour is asserted on real response
 * headers through supertest against the real Express app (no middleware stubs).
 */
import jwt from 'jsonwebtoken';
import request from 'supertest';

const PROD_SECRETS = {
  JWT_ACCESS_SECRET: 'prod-access-secret-0123456789abcdef0123456789',
  JWT_REFRESH_SECRET: 'prod-refresh-secret-0123456789abcdef012345678',
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:9/offline',
};
const DEFAULT_ACCESS = 'rawaqa-jwt-access-secret-default-key-32-chars-minimum';
const DEFAULT_REFRESH = 'rawaqa-jwt-refresh-secret-default-key-32-chars-minimum';

/* eslint-disable @typescript-eslint/no-var-requires */
const loadEnvModule = () => {
  let mod: any;
  jest.isolateModules(() => {
    mod = require('../../config/env');
  });
  return mod;
};

// ─────────────────────────────────────────────────────────────────────────────
describe('F-01 environment validation fails closed', () => {
  const { parseEnv, EnvValidationError } = loadEnvModule();
  const errSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  afterAll(() => errSpy.mockRestore());

  it('production + one invalid variable -> throws (no fallback to defaults)', () => {
    expect(() => parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ADMIN_PASSWORD: 'short' })).toThrow(EnvValidationError);
  });

  it('the previous bypass input no longer yields development mode or the public JWT secret', () => {
    let result: any;
    try {
      result = parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ADMIN_PASSWORD: 'short' });
    } catch (e) {
      result = e;
    }
    expect(result).toBeInstanceOf(EnvValidationError);
    expect(result.issues.join(' ')).toMatch(/ADMIN_PASSWORD/);
    expect(JSON.stringify(result.issues)).not.toContain(PROD_SECRETS.JWT_ACCESS_SECRET); // names only, never values
  });

  it('production with missing JWT secrets -> throws', () => {
    expect(() => parseEnv({ NODE_ENV: 'production', DATABASE_URL: PROD_SECRETS.DATABASE_URL })).toThrow(/insecure or missing/);
  });

  it('production with the public default JWT secrets set explicitly -> throws', () => {
    expect(() =>
      parseEnv({ NODE_ENV: 'production', DATABASE_URL: PROD_SECRETS.DATABASE_URL, JWT_ACCESS_SECRET: DEFAULT_ACCESS, JWT_REFRESH_SECRET: DEFAULT_REFRESH })
    ).toThrow(EnvValidationError);
  });

  it('production with identical access and refresh secrets -> throws', () => {
    expect(() =>
      parseEnv({ NODE_ENV: 'production', DATABASE_URL: PROD_SECRETS.DATABASE_URL, JWT_ACCESS_SECRET: PROD_SECRETS.JWT_ACCESS_SECRET, JWT_REFRESH_SECRET: PROD_SECRETS.JWT_ACCESS_SECRET })
    ).toThrow(/must differ/);
  });

  it('production without DATABASE_URL -> throws', () => {
    const { DATABASE_URL: _omit, ...rest } = PROD_SECRETS;
    expect(() => parseEnv({ NODE_ENV: 'production', ...rest })).toThrow(/DATABASE_URL/);
  });

  it('valid production configuration parses', () => {
    const env = parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, JWT_ACCESS_EXPIRES_IN: '15m', JWT_REFRESH_EXPIRES_IN: '7d' });
    expect(env.NODE_ENV).toBe('production');
    expect(env.JWT_ACCESS_SECRET).toBe(PROD_SECRETS.JWT_ACCESS_SECRET);
  });

  it('an invalid NODE_ENV value is fatal (cannot be silently replaced by "development")', () => {
    expect(() => parseEnv({ NODE_ENV: 'prod', ...PROD_SECRETS })).toThrow(EnvValidationError);
  });

  it('development: an invalid key is dropped but NODE_ENV and all valid values are kept', () => {
    const env = parseEnv({ NODE_ENV: 'development', ADMIN_PASSWORD: 'short', JWT_ACCESS_SECRET: 'dev-access-secret-0123456789abcdef0123', CORS_ORIGIN: 'https://staging.example' });
    expect(env.NODE_ENV).toBe('development');
    expect(env.ADMIN_PASSWORD).toBeUndefined();
    expect(env.JWT_ACCESS_SECRET).toBe('dev-access-secret-0123456789abcdef0123');
    expect(env.CORS_ORIGIN).toBe('https://staging.example');
  });

  describe('F-09 / F-25 Kashier production configuration', () => {
    const K = { KASHIER_PAYMENT_API_KEY: 'pk', KASHIER_MERCHANT_ID: 'MID-1', SERVER_URL: 'https://api.rawaqa.example' };
    it('valid test-mode config parses', () => {
      expect(parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ...K, KASHIER_SECRET_KEY: 'ksk_test_abc', KASHIER_MODE: 'test' }).KASHIER_MODE).toBe('test');
    });
    it('valid live-mode config parses', () => {
      expect(parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ...K, KASHIER_SECRET_KEY: 'ksk_live_abc', KASHIER_MODE: 'live' }).KASHIER_MODE).toBe('live');
    });
    it('test key with live mode is fatal', () => {
      expect(() => parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ...K, KASHIER_SECRET_KEY: 'ksk_test_abc', KASHIER_MODE: 'live' })).toThrow(/test key used with KASHIER_MODE=live/);
    });
    it('live key with test mode is fatal', () => {
      expect(() => parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ...K, KASHIER_SECRET_KEY: 'ksk_live_abc', KASHIER_MODE: 'test' })).toThrow(/live key used with KASHIER_MODE=test/);
    });
    it('missing KASHIER_MODE is fatal when Kashier is configured', () => {
      expect(() => parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ...K, KASHIER_SECRET_KEY: 'ksk_test_abc' })).toThrow(/KASHIER_MODE/);
    });
    it('missing Payment API key is fatal (signatures could not be verified)', () => {
      const { KASHIER_PAYMENT_API_KEY: _k, ...rest } = K;
      expect(() => parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ...rest, KASHIER_SECRET_KEY: 'ksk_test_abc', KASHIER_MODE: 'test' })).toThrow(/KASHIER_PAYMENT_API_KEY/);
    });
    it.each([[undefined], ['http://api.rawaqa.example'], ['https://localhost:4000'], ['not a url']])('SERVER_URL %s is rejected', (url) => {
      expect(() => parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, ...K, SERVER_URL: url as any, KASHIER_SECRET_KEY: 'ksk_test_abc', KASHIER_MODE: 'test' })).toThrow(/SERVER_URL/);
    });
    it('Kashier not configured: no Kashier requirements', () => {
      expect(() => parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS })).not.toThrow();
    });
  });

  it('F-19: token lifetime format is validated so JWT exp and cookie maxAge agree', () => {
    expect(() => parseEnv({ NODE_ENV: 'production', ...PROD_SECRETS, JWT_ACCESS_EXPIRES_IN: '15 minutes' })).toThrow(EnvValidationError);
  });

  it('module import itself throws on fatal production config (the app cannot start)', () => {
    const saved = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_ACCESS_SECRET = PROD_SECRETS.JWT_ACCESS_SECRET;
      process.env.JWT_REFRESH_SECRET = PROD_SECRETS.JWT_REFRESH_SECRET;
      process.env.ADMIN_PASSWORD = 'short';
      const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      // isolateModules yields a separate class instance, so match the message.
      expect(() => loadEnvModule()).toThrow(/FATAL: invalid configuration.*ADMIN_PASSWORD/);
      spy.mockRestore();
    } finally {
      process.env = saved;
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-01 authorization never trusts the token role claim', () => {
  const users: Record<string, any> = {};
  const sessions: Record<string, any> = {};
  let mw: any;
  let signAccess: (p: any) => string;

  beforeAll(() => {
    jest.isolateModules(() => {
      jest.doMock('../../repositories/user.repository', () => ({
        userRepository: {
          findRefreshSession: jest.fn(async (id: string) => sessions[id] ?? null),
          findById: jest.fn(async (id: string) => users[id] ?? null),
        },
      }));
      process.env.JWT_ACCESS_SECRET = 'unit-access-secret-0123456789abcdef0123';
      process.env.JWT_REFRESH_SECRET = 'unit-refresh-secret-0123456789abcdef012';
      mw = require('../../middleware/auth.middleware');
      signAccess = require('../../utils/jwt').generateAccessToken;
    });
  });

  const run = async (token: string, ...chain: any[]) => {
    const req: any = { headers: { authorization: `Bearer ${token}` }, cookies: {} };
    const res: any = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
    for (const fn of chain) {
      let nextCalled = false;
      await fn(req, res, () => { nextCalled = true; });
      if (!nextCalled) return { req, res, passed: false };
    }
    return { req, res, passed: true };
  };

  beforeEach(() => {
    users['u1'] = { id: 'u1', email: 'c@example.com', role: 'customer', isActive: true };
    sessions['s1'] = { sessionId: 's1', userId: 'u1', revoked: false, expiresAt: new Date(Date.now() + 60_000) };
  });

  it('a validly signed token claiming super_admin for a customer gets the DB role and is denied admin routes', async () => {
    const token = signAccess({ userId: 'u1', email: 'c@example.com', role: 'super_admin', sessionId: 's1' });
    const { req, res, passed } = await run(token, mw.authenticate, mw.requireAdmin);
    expect(req.user.role).toBe('customer');
    expect(passed).toBe(false);
    expect(res.statusCode).toBe(403);
  });

  it('a token forged with the PUBLIC default secret is rejected (401)', async () => {
    const forged = jwt.sign({ userId: 'u1', email: 'x', role: 'super_admin', sessionId: 's1' }, DEFAULT_ACCESS, { issuer: 'rawaqa-api', audience: 'rawaqa-client', expiresIn: '5m' });
    const { res, passed } = await run(forged, mw.authenticate);
    expect(passed).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('alg=none tokens are rejected', async () => {
    const none = jwt.sign({ userId: 'u1', role: 'super_admin', sessionId: 's1' }, '', { algorithm: 'none' as any, issuer: 'rawaqa-api', audience: 'rawaqa-client' });
    const { res } = await run(none, mw.authenticate);
    expect(res.statusCode).toBe(401);
  });

  it('a real admin keeps working (role comes from the DB row)', async () => {
    users['u1'].role = 'admin';
    const token = signAccess({ userId: 'u1', email: 'c@example.com', role: 'customer', sessionId: 's1' });
    const { req, passed } = await run(token, mw.authenticate, mw.requireAdmin);
    expect(passed).toBe(true);
    expect(req.user).toEqual({ userId: 'u1', sessionId: 's1', email: 'c@example.com', role: 'admin' });
  });

  it('demotion takes effect immediately, not at token expiry', async () => {
    users['u1'].role = 'admin';
    const token = signAccess({ userId: 'u1', email: 'c@example.com', role: 'admin', sessionId: 's1' });
    users['u1'].role = 'customer';
    const { res, passed } = await run(token, mw.authenticate, mw.requireAdmin);
    expect(passed).toBe(false);
    expect(res.statusCode).toBe(403);
  });

  it('session revocation remains effective', async () => {
    const token = signAccess({ userId: 'u1', email: 'c@example.com', role: 'customer', sessionId: 's1' });
    sessions['s1'].revoked = true;
    const { res, passed } = await run(token, mw.authenticate);
    expect(passed).toBe(false);
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-02 origin policy (pure)', () => {
  const { createOriginPolicy, normalizeOrigin } = require('../../lib/origin-policy');
  const prod = createOriginPolicy({ nodeEnv: 'production', configuredOrigins: 'https://rawaqa-ruby.vercel.app, https://staging.rawaqa.com/' });

  it.each([
    ['https://rawaqa-ruby.vercel.app', true],
    ['https://staging.rawaqa.com', true],
    ['https://rawaqa.com', true],
    ['https://qa-ruby.vercel.app', false],
    ['https://a-ruby.vercel.app', false],
    ['https://ruby.vercel.app', false],
    ['https://vercel.app', false],
    ['https://evil.example', false],
    ['https://evil.rawaqa.com', false],
    ['https://rawaqa.com.evil.example', false],
    ['https://rawaqa-ruby.vercel.app.evil.example', false],
    ['http://rawaqa-ruby.vercel.app', false],
    ['https://rawaqa-ruby.vercel.app:8443', false],
    ['null', false],
    ['', false],
    ['not a url', false],
    ['https://rawaqa-ruby.vercel.app/path', false],
    ['https://user@rawaqa-ruby.vercel.app', false],
    ['javascript:alert(1)', false],
    ['http://localhost:3000', false],
  ])('production: %s -> %s', (origin, allowed) => {
    expect(prod.isAllowed(origin)).toBe(allowed);
  });

  it('localhost is allowed only outside production', () => {
    const dev = createOriginPolicy({ nodeEnv: 'development' });
    expect(dev.isAllowed('http://localhost:3000')).toBe(true);
    expect(dev.isAllowed('http://127.0.0.1:5173')).toBe(true);
    expect(dev.isAllowed('http://localhost.evil.example')).toBe(false);
  });

  it('normalizeOrigin rejects non-canonical forms', () => {
    expect(normalizeOrigin('https://RAWAQA.com')).toBeNull();
    expect(normalizeOrigin('https://rawaqa.com:443')).toBeNull();
    expect(normalizeOrigin('https://rawaqa.com')).toBe('https://rawaqa.com');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-02 / F-15 / NEW-02 real HTTP behaviour (supertest, actual headers)', () => {
  let app: any;
  const ALLOWED = 'https://rawaqa-ruby.vercel.app';

  beforeAll(() => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_ACCESS_SECRET = PROD_SECRETS.JWT_ACCESS_SECRET;
    process.env.JWT_REFRESH_SECRET = PROD_SECRETS.JWT_REFRESH_SECRET;
    process.env.DATABASE_URL = PROD_SECRETS.DATABASE_URL;
    process.env.CORS_ORIGIN = ALLOWED;
    delete process.env.ADMIN_PASSWORD;
    jest.isolateModules(() => {
      app = require('../../app').default;
    });
  });

  it.each([
    ['legitimate', ALLOWED, true],
    ['lookalike qa-ruby', 'https://qa-ruby.vercel.app', false],
    ['lookalike a-ruby', 'https://a-ruby.vercel.app', false],
    ['substring ruby', 'https://ruby.vercel.app', false],
    ['untrusted', 'https://evil.example', false],
    ['unexpected subdomain', 'https://evil.rawaqa.com', false],
    ['null origin', 'null', false],
    ['malformed', 'https://rawaqa-ruby.vercel.app/', false],
  ])('preflight + state-changing request from %s', async (_label, origin, allowed) => {
    const pre = await request(app)
      .options('/api/auth/refresh')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    const post = await request(app).post('/api/auth/refresh').set('Origin', origin).set('Content-Type', 'application/json').send('{}');

    expect(pre.status).toBe(204);
    expect(pre.headers['vary']).toMatch(/Origin/);
    if (allowed) {
      expect(pre.headers['access-control-allow-origin']).toBe(origin);
      expect(pre.headers['access-control-allow-credentials']).toBe('true');
      expect(post.status).not.toBe(403);
    } else {
      expect(pre.headers['access-control-allow-origin']).toBeUndefined();
      expect(pre.headers['access-control-allow-credentials']).toBeUndefined();
      expect(post.status).toBe(403);
      expect(post.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('CSRF: a state-changing request with an untrusted Referer and no Origin is rejected', async () => {
    const res = await request(app).post('/api/auth/refresh').set('Referer', 'https://qa-ruby.vercel.app/x').send({});
    expect(res.status).toBe(403);
  });

  it('CSRF: a browser request that hides Origin/Referer but says Sec-Fetch-Site: cross-site is rejected', async () => {
    const res = await request(app).post('/api/auth/refresh').set('Sec-Fetch-Site', 'cross-site').send({});
    expect(res.status).toBe(403);
  });

  it('non-browser clients without Origin (server-to-server, webhooks) are not blocked and get no CORS headers', async () => {
    const res = await request(app).post('/api/auth/refresh').send({});
    expect(res.status).toBe(401);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('CSRF exemption is limited to health paths (no substring match on "/health")', async () => {
    const res = await request(app).post('/api/auth/refresh?x=/health').set('Origin', 'https://evil.example').send({});
    expect(res.status).toBe(403);
  });

  it('NEW-02: cookie-only refresh (empty JSON body) passes validation (401 for a bad cookie, not 400)', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ALLOWED)
      .set('Cookie', 'refreshToken=not-a-jwt')
      .set('Content-Type', 'application/json')
      .send('{}');
    expect(res.status).toBe(401);
  });

  it('F-15: the public DB diagnostic exposes connectivity only, never the host', async () => {
    for (const path of ['/health/db-diagnostic', '/api/health/db-diagnostic']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty('host');
      expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
      expect(Object.keys(res.body).sort()).toEqual(['configured', 'connected', 'engine', 'timestamp']);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('NEW-01 refresh token hashing', () => {
  const { hashRefreshToken, verifyRefreshTokenHash, isLegacyRefreshHash } = require('../../lib/refresh-token-hash');
  const bcrypt = require('bcryptjs');
  const secret = 'x'.repeat(40);
  const payload = { userId: '6f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f', sessionId: '0b7e6a52-9c1d-4f3e-8a2b-1c2d3e4f5a6b' };
  const opts = { issuer: 'rawaqa-api', audience: 'rawaqa-client', jwtid: payload.sessionId };
  const oldToken = jwt.sign(payload, secret, { ...opts, expiresIn: '7d' });
  const newToken = jwt.sign(payload, secret, { ...opts, expiresIn: '8d' });

  it('documents the original defect: bcrypt accepts the rotated-out token (shared 72-byte prefix)', () => {
    expect(oldToken.slice(0, 72)).toBe(newToken.slice(0, 72));
    expect(bcrypt.compareSync(oldToken, bcrypt.hashSync(newToken, 4))).toBe(true);
  });

  it('the HMAC hash rejects the rotated-out token and accepts the current one', async () => {
    const stored = hashRefreshToken(newToken);
    expect(isLegacyRefreshHash(stored)).toBe(false);
    await expect(verifyRefreshTokenHash(newToken, stored)).resolves.toBe(true);
    await expect(verifyRefreshTokenHash(oldToken, stored)).resolves.toBe(false);
  });

  it('legacy bcrypt hashes are still accepted once (existing sessions survive the upgrade)', async () => {
    const legacy = bcrypt.hashSync(newToken, 4);
    expect(isLegacyRefreshHash(legacy)).toBe(true);
    await expect(verifyRefreshTokenHash(newToken, legacy)).resolves.toBe(true);
  });

  it('empty or malformed stored hashes never verify', async () => {
    await expect(verifyRefreshTokenHash(newToken, '')).resolves.toBe(false);
    await expect(verifyRefreshTokenHash(newToken, 'hmac256:abc')).resolves.toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('F-20 log redaction helpers', () => {
  const { maskEmail, maskPhone } = require('../../lib/redact');
  it('masks email and phone', () => {
    expect(maskEmail('customer@example.com')).toBe('c***@example.com');
    expect(maskPhone('+20 100 123 4567')).toBe('***567');
    expect(maskEmail(undefined)).toBe('[redacted]');
  });
});
