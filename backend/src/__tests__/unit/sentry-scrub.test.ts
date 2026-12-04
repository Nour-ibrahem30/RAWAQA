/**
 * FX-01: backend Sentry data protection.
 *
 * Part A tests the scrubber directly. Part B runs the REAL @sentry/node SDK,
 * initialised by the real initSentry() with the production options; the only
 * test seam is an in-memory transport injected around Sentry.init, so no event
 * can leave the process. All data is synthetic.
 */
export {}; // Make this file an ES module to avoid TS2451 scope conflicts
const envelopes: any[] = [];
const memoryTransport = () => ({
  send: async (envelope: unknown) => {
    envelopes.push(envelope);
    return {};
  },
  flush: async () => true,
});
jest.mock('@sentry/node', () => {
  const actual = jest.requireActual('@sentry/node');
  return {
    ...actual,
    init: (opts: Record<string, unknown>) => actual.init({ ...opts, transport: memoryTransport }),
  };
});

/* eslint-disable @typescript-eslint/no-var-requires */
const { env } = require('../../config/env');
const { scrubSentryEvent, scrubBreadcrumb, FILTERED } = require('../../lib/sentry-scrub');

const SECRETS = [
  'synthetic-token-abc123',
  'session=synthetic-session',
  'synthetic-session',
  'synthetic-set-cookie',
  'Hunter2-synthetic',
  'synthetic-refresh-xyz',
  '493817',
  'customer.synthetic@example.com',
  '+201001234567',
  '01001234567',
  '4111111111111111',
  'synthetic-query-secret',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c3ludGhldGljLXNpZ25hdHVyZQ',
  'ksk_test_syntheticsecret',
];

// Named references used near capture calls. The SDK sends ±5 source lines
// around each stack frame (frameContextLines), so literals written next to a
// capture call would appear in the event as SOURCE CODE, not runtime data.
// Using constants defined here keeps the assertions about runtime data honest.
const S = {
  token: SECRETS[0]!,
  cookie: SECRETS[1]!,
  session: SECRETS[2]!,
  password: SECRETS[4]!,
  refresh: SECRETS[5]!,
  otp: SECRETS[6]!,
  email: SECRETS[7]!,
  phoneIntl: SECRETS[8]!,
  phoneLocal: SECRETS[9]!,
  card: SECRETS[10]!,
  query: SECRETS[11]!,
  kashierKey: SECRETS[13]!,
};

const expectNoSecrets = (payload: unknown) => {
  const json = JSON.stringify(payload);
  for (const s of SECRETS) expect(json).not.toContain(s);
};

const dirtyEvent = () => ({
  event_id: 'abc',
  level: 'error',
  message: 'Login failed for customer.synthetic@example.com with Bearer synthetic-token-abc123',
  request: {
    method: 'POST',
    url: 'https://api.example.invalid/api/auth/login?token=synthetic-query-secret&page=2',
    query_string: 'token=synthetic-query-secret&page=2',
    headers: {
      Authorization: 'Bearer synthetic-token-abc123',
      COOKIE: 'session=synthetic-session',
      'Set-Cookie': 'refreshToken=synthetic-set-cookie',
      'X-Auth-Token': 'synthetic-token-abc123',
      'Content-Type': 'application/json',
      'User-Agent': 'jest',
      'X-Request-Id': 'req-1',
    },
    cookies: { session: 'synthetic-session' },
    data: { email: 'customer.synthetic@example.com', password: 'Hunter2-synthetic' },
    env: { REMOTE_ADDR: '10.0.0.1' },
  },
  user: { id: 'u-1', email: 'customer.synthetic@example.com', ip_address: '10.0.0.1', username: 'x' },
  extra: {
    body: { password: 'Hunter2-synthetic', refreshToken: 'synthetic-refresh-xyz', otp: '493817' },
    payment: { order: { card: { number: '4111111111111111', cvv: '123' }, amount: 150 } },
    contact: { phone: '+201001234567', note: 'call 01001234567' },
    jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c3ludGhldGljLXNpZ25hdHVyZQ',
    kashier: { secret: 'ksk_test_syntheticsecret' },
  },
  tags: { route: '/api/auth/login', status_code: '500' },
  breadcrumbs: [{ category: 'http', data: { url: '/x?otp=493817', method: 'POST', status_code: 401 } }],
});

// ─────────────────────────────────────────────────────────────────────────────
describe('FX-01 A: scrubSentryEvent', () => {
  it('removes every synthetic secret and PII value', () => {
    expectNoSecrets(scrubSentryEvent(dirtyEvent()));
  });

  it('keeps safe diagnostic context', () => {
    const out: any = scrubSentryEvent(dirtyEvent());
    expect(out.request.method).toBe('POST');
    expect(out.request.url).toBe(`https://api.example.invalid/api/auth/login?token=${FILTERED}&page=2`);
    expect(out.request.query_string).toBe(`token=${FILTERED}&page=2`);
    expect(out.request.headers).toEqual({ 'Content-Type': 'application/json', 'User-Agent': 'jest', 'X-Request-Id': 'req-1' });
    expect(out.tags).toEqual({ route: '/api/auth/login', status_code: '500' });
    expect(out.extra.payment.order.amount).toBe(150);
    expect(out.breadcrumbs[0].data).toMatchObject({ method: 'POST', status_code: 401 });
    expect(out.user).toEqual({ id: 'u-1' });
  });

  it('drops request bodies, cookies and env entirely', () => {
    const out: any = scrubSentryEvent(dirtyEvent());
    expect(out.request).not.toHaveProperty('data');
    expect(out.request).not.toHaveProperty('cookies');
    expect(out.request).not.toHaveProperty('env');
  });

  it('matches header names case-insensitively (allowlist)', () => {
    const out: any = scrubSentryEvent({ request: { headers: { aUtHoRiZaTiOn: 'Bearer synthetic-token-abc123', 'CONTENT-TYPE': 'a' } } });
    expect(out.request.headers).toEqual({ 'CONTENT-TYPE': 'a' });
  });

  it('handles array-form query_string', () => {
    const out: any = scrubSentryEvent({ request: { query_string: [['token', 'synthetic-query-secret'], ['page', '2']] } });
    expect(out.request.query_string).toEqual([['token', FILTERED], ['page', '2']]);
  });

  it('does not mutate the input object', () => {
    const input = dirtyEvent();
    const snapshot = JSON.stringify(input);
    scrubSentryEvent(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('never throws on missing, malformed or circular metadata', () => {
    const circular: any = { a: 1 };
    circular.self = circular;
    for (const e of [{}, { request: null }, { request: 'x' }, { user: 5 }, { breadcrumbs: 'x' }, { extra: circular }, { request: { headers: 7, query_string: 3 } }]) {
      expect(() => scrubSentryEvent(e)).not.toThrow();
    }
    expect(JSON.stringify(scrubSentryEvent({ extra: circular }))).toContain('[Circular]');
  });

  it('scrubs breadcrumbs on their own', () => {
    expectNoSecrets(scrubBreadcrumb({ message: 'sent to customer.synthetic@example.com', data: { url: '/v?token=synthetic-query-secret', otp: '493817' } }));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('FX-01 B: real @sentry/node pipeline with the production options', () => {
  const Sentry = jest.requireActual('@sentry/node');
  const sentryConfig = require('../../config/sentry');

  beforeAll(() => {
    (env as any).SENTRY_DSN = 'https://publickey@o0.ingest.example.invalid/1';
    sentryConfig.initSentry();
  });
  afterAll(async () => {
    await Sentry.close(1000);
    (env as any).SENTRY_DSN = '';
  });
  beforeEach(() => {
    envelopes.length = 0;
  });

  /** Every envelope item as { type, payload } (events, spans, ...). */
  const capturedItems = () =>
    envelopes.flatMap((e: any) => (e?.[1] ?? []).map((item: any) => ({ type: item?.[0]?.type, payload: item?.[1] })));
  const capturedEvents = () => capturedItems().filter((i) => i.type === 'event').map((i) => i.payload);

  it('the production options are actually wired into the client', () => {
    const opts = Sentry.getClient()?.getOptions();
    expect(opts.dataCollection).toMatchObject({ userInfo: false, cookies: false, httpBodies: [], stackFrameVariables: false, databaseQueryData: false, queues: false });
    for (const hook of ['beforeSend', 'beforeSendSpan', 'beforeSendTransaction', 'beforeSendLog', 'beforeBreadcrumb']) {
      expect(typeof opts[hook]).toBe('function');
    }
  });

  it('captureException with request data, user, contexts and breadcrumbs: nothing sensitive is transmitted', async () => {
    const normalizedRequest = {
      method: 'POST',
      url: `https://api.example.invalid/api/auth/refresh?token=${S.query}`,
      query_string: `token=${S.query}`,
      headers: { authorization: `Bearer ${S.token}`, cookie: S.cookie, 'content-type': 'application/json' },
      cookies: { session: S.session },
      data: JSON.stringify({ password: S.password, otp: S.otp }),
    };
    const payment = { card: { number: S.card }, phone: S.phoneIntl };
    const crumb = { category: 'auth', message: `otp sent to ${S.phoneLocal}`, data: { otp: S.otp } };
    const user = { id: 'u-1', email: S.email, ip_address: '10.0.0.1' };
    const error = new Error(`Refresh failed for ${S.email}`);
    Sentry.withIsolationScope((scope: any) => {
      scope.setSDKProcessingMetadata({ normalizedRequest });
      scope.setUser(user);
      scope.setContext('payment', payment);
      scope.setExtra('refreshToken', S.refresh);
      scope.addBreadcrumb(crumb);
      Sentry.captureException(error);
    });
    await Sentry.flush(2000);
    const errorEvent = capturedEvents().find((e: any) => e.exception);
    expect(errorEvent).toBeDefined();
    expectNoSecrets(capturedItems());
    // Safe diagnostics survive the pipeline
    expect(errorEvent.request?.method).toBe('POST');
    expect(errorEvent.request?.headers).toEqual({ 'content-type': 'application/json' });
    expect(errorEvent.user).toEqual({ id: 'u-1' });
    expect(errorEvent.exception.values[0].type).toBe('Error');
    expect(errorEvent.extra?.refreshToken).toBe(FILTERED);
  });

  it('captureMessage (manual event) is scrubbed too', async () => {
    const msg = `webhook for ${S.email}, key ${S.kashierKey}`;
    Sentry.captureMessage(msg);
    await Sentry.flush(2000);
    expect(capturedEvents().length).toBeGreaterThan(0);
    expectNoSecrets(capturedItems());
  });

  it('streamed spans (v11 default; beforeSendSpan) are scrubbed', async () => {
    const attrs = {
      'url.full': `https://api.example.invalid/api/auth/login?token=${S.query}`,
      'http.request.header.authorization': `Bearer ${S.token}`,
      'user.email': S.email,
      'http.request.method': 'POST',
    };
    Sentry.startSpan({ name: 'POST /api/auth/login', op: 'http.server', forceTransaction: true }, (span: any) => {
      span.setAttributes(attrs);
    });
    await Sentry.flush(2000);
    const spans = capturedItems().filter((i) => i.type === 'span' || i.type === 'transaction');
    expect(spans.length).toBeGreaterThan(0);
    expectNoSecrets(capturedItems());
    // The safe attribute is still there
    expect(JSON.stringify(spans)).toContain('POST');
  });

  it('Sentry Logs (separate "log" item type, beforeSendLog) are scrubbed', async () => {
    const line = `password reset for ${S.email}, token ${S.token}`;
    const attrs = { phone: S.phoneIntl, otp: S.otp, route: '/api/auth/reset' };
    Sentry.logger.info(line, attrs);
    await Sentry.flush(2000);
    const logs = capturedItems().filter((i) => i.type === 'log');
    expect(logs.length).toBeGreaterThan(0);
    expectNoSecrets(capturedItems());
    expect(JSON.stringify(logs)).toContain('/api/auth/reset'); // safe attribute kept
  });

  it('setSentryUser sends only the opaque id', async () => {
    const email = S.email;
    Sentry.withIsolationScope(() => {
      sentryConfig.setSentryUser('u-9', email);
      Sentry.captureException(new Error('x'));
    });
    await Sentry.flush(2000);
    const ev = capturedEvents().find((e: any) => e.exception);
    expect(ev.user).toEqual({ id: 'u-9' });
    expectNoSecrets(capturedItems());
  });

  it('a real Express request that throws: the error handler path transmits no secrets', async () => {
    const express = require('express');
    const request = require('supertest');
    const app = express();
    app.use(express.json());
    const message = `boom for ${S.email}`;
    app.post('/boom', () => {
      throw new Error(message);
    });
    app.use(sentryConfig.sentryErrorHandler());
    app.use((_err: unknown, _req: unknown, res: any, _next: unknown) => res.status(500).json({ error: 'x' }));
    const body = { password: S.password, otp: S.otp, email: S.email };
    const res = await request(app)
      .post(`/boom?token=${S.query}`)
      .set('Authorization', `Bearer ${S.token}`)
      .set('Cookie', S.cookie)
      .send(body);
    expect(res.status).toBe(500); // application behaviour unchanged
    await Sentry.flush(2000);
    const ev = capturedEvents().find((e: any) => e.exception);
    expect(ev).toBeDefined();
    expectNoSecrets(capturedItems());
  });
});
