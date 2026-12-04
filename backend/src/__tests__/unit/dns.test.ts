import dns from 'dns';
import {
  configureDns,
  getDnsDiagnostic,
  resetDnsMetrics,
  setMongoHostsAllowlist,
  extractMongoHostsFromUri,
  isAllowlistedMongoHost,
  isQualifyingDnsError,
  normalizeHostname,
  restoreOriginalDns,
} from '../../config/dns';

describe('Scoped MongoDB DNS Resilience & Fallback Module', () => {
  const MONGO_HOST = 'ac-j3gihdl-shard-00-00.uvte5na.mongodb.net';
  const MONGO_URI = `mongodb://user:secret@${MONGO_HOST}:27017,ac-j3gihdl-shard-00-01.uvte5na.mongodb.net:27017/test?replicaSet=rs0`;
  const NON_MONGO_HOST = 'api.paymob.com';

  beforeEach(() => {
    resetDnsMetrics();
    configureDns({
      strategy: 'system',
      fallbackEnabled: false,
      fallbackServers: ['1.1.1.1', '8.8.8.8'],
      mongoHosts: [MONGO_HOST],
    });
  });

  afterAll(() => {
    restoreOriginalDns();
  });

  // ─── Test 1: URI Host Extraction & Exact Allowlist ──────────────────────────
  describe('URI Host Extraction & Allowlist Scoping', () => {
    it('extracts replica-set hostnames accurately without exposing credentials', () => {
      const extracted = extractMongoHostsFromUri(MONGO_URI);
      expect(extracted).toEqual([
        'ac-j3gihdl-shard-00-00.uvte5na.mongodb.net',
        'ac-j3gihdl-shard-00-01.uvte5na.mongodb.net',
      ]);
      expect(JSON.stringify(extracted)).not.toContain('user');
      expect(JSON.stringify(extracted)).not.toContain('secret');
    });

    it('normalizes hostnames (case insensitive, trim, strips trailing dots)', () => {
      expect(normalizeHostname('  AC-Shard-00.MongoDB.net. ')).toBe('ac-shard-00.mongodb.net');
    });

    it('strictly accepts allowlisted MongoDB hosts and rejects non-allowlisted hosts', () => {
      const allowlist = new Set([MONGO_HOST]);
      expect(isAllowlistedMongoHost(MONGO_HOST, allowlist)).toBe(true);
      expect(isAllowlistedMongoHost(MONGO_HOST.toUpperCase(), allowlist)).toBe(true);
      expect(isAllowlistedMongoHost(NON_MONGO_HOST, allowlist)).toBe(false);
      expect(isAllowlistedMongoHost('o12345.ingest.sentry.io', allowlist)).toBe(false);
    });

    it('rejects suffix attacks (e.g. evil-mongodb.net)', () => {
      const allowlist = new Set([MONGO_HOST]);
      expect(isAllowlistedMongoHost('evil-mongodb.net', allowlist)).toBe(false);
      expect(isAllowlistedMongoHost(`prefix-${MONGO_HOST}`, allowlist)).toBe(false);
      expect(isAllowlistedMongoHost('other.mongodb.net', allowlist)).toBe(false);
    });

    it('updates allowlist dynamically via setMongoHostsAllowlist', () => {
      setMongoHostsAllowlist(['dynamic-host.mongodb.net']);
      expect(isAllowlistedMongoHost('dynamic-host.mongodb.net')).toBe(true);
      expect(isAllowlistedMongoHost(MONGO_HOST)).toBe(false);
    });
  });

  // ─── Test 2: Qualifying DNS Error Detection ─────────────────────────────────
  describe('Qualifying DNS Errors', () => {
    it('identifies transient errors: EAI_AGAIN, ETIMEOUT, ENOTFOUND', () => {
      expect(isQualifyingDnsError({ code: 'EAI_AGAIN' })).toBe(true);
      expect(isQualifyingDnsError({ code: 'ETIMEOUT' })).toBe(true);
      expect(isQualifyingDnsError({ code: 'ENOTFOUND' })).toBe(true);
      expect(isQualifyingDnsError(new Error('getaddrinfo EAI_AGAIN host.com'))).toBe(true);
    });

    it('does not treat non-DNS / auth errors as qualifying DNS errors', () => {
      expect(isQualifyingDnsError({ code: 'ECONNREFUSED_APP' })).toBe(false);
      expect(isQualifyingDnsError({ code: 'AUTH_FAILED' })).toBe(false);
      expect(isQualifyingDnsError(null)).toBe(false);
    });
  });

  // ─── Test 3: System Mode (Default) ──────────────────────────────────────────
  describe('Strategy: system (Default)', () => {
    it('does not attempt fallback when strategy is system, even for MongoDB hosts', async () => {
      configureDns({
        strategy: 'system',
        fallbackEnabled: false,
        mongoHosts: [MONGO_HOST],
      });

      const diag = getDnsDiagnostic();
      expect(diag.strategy).toBe('system');
      expect(diag.fallbackEnabled).toBe(false);
    });
  });

  // ─── Test 4: Non-MongoDB Host Safety ────────────────────────────────────────
  describe('Non-MongoDB Host Safety Isolation', () => {
    it('never invokes fallback for non-allowlisted hostnames', (done) => {
      configureDns({
        strategy: 'fallback',
        fallbackEnabled: true,
        fallbackServers: ['1.1.1.1', '8.8.8.8'],
        mongoHosts: [MONGO_HOST], // only MONGO_HOST is allowlisted
      });

      // Query a non-existent non-MongoDB domain: must fail via native lookup with ENOTFOUND without fallback
      dns.lookup('this-domain-definitely-does-not-exist-123456.invalid', (err) => {
        expect(err).toBeTruthy();
        const diag = getDnsDiagnostic();
        // Fallback attempts MUST be 0 because host was not allowlisted
        expect(diag.metrics.fallbackAttempts).toBe(0);
        expect(diag.metrics.fallbackRecoveries).toBe(0);
        done();
      });
    });
  });

// ─── Test 5: Fallback Resolution (deterministic, no network) ───────────────
  // F-22: these three tests used to resolve a real MongoDB Atlas host that no
  // longer exists (the stack moved to Neon), so they failed with ENOTFOUND on
  // every run. The module itself is still live (server.ts imports it and it
  // allowlists the DATABASE_URL hosts). The system resolver and dns.Resolver
  // are now stubbed BEFORE the module captures them, so the same behaviour
  // (system failure -> fallback recovery, promises parity, family/all) is
  // verified without network access.
  describe('Fallback Resolution for an allowlisted database host (stubbed resolvers)', () => {
    const DB_HOST = 'ep-example-123456.eu-central-1.aws.neon.tech';

    const loadWithStubs = () => {
      const realDns = jest.requireActual('dns');
      const systemLookup = jest.fn((_h: string, _o: any, cb: any) => {
        const err: any = new Error('getaddrinfo EAI_AGAIN');
        err.code = 'EAI_AGAIN';
        (typeof _o === 'function' ? _o : cb)(err);
      });
      const resolve4 = jest.fn((_h: string, cb: any) => cb(null, ['203.0.113.10', '203.0.113.11']));
      const resolve6 = jest.fn((_h: string, cb: any) => cb(null, ['2001:db8::1']));
      class FakeResolver { setServers() { /* no-op */ } resolve4 = resolve4; resolve6 = resolve6; }
      const savedLookup = realDns.lookup;
      const savedResolver = realDns.Resolver;
      let mod: any;
      realDns.lookup = systemLookup;
      realDns.Resolver = FakeResolver;
      jest.isolateModules(() => {
        mod = require('../../config/dns');
      });
      const restore = () => {
        mod.restoreOriginalDns();
        realDns.lookup = savedLookup;
        realDns.Resolver = savedResolver;
      };
      mod.configureDns({ strategy: 'fallback', fallbackEnabled: true, fallbackServers: ['1.1.1.1'], mongoHosts: [DB_HOST] });
      return { mod, realDns, resolve4, restore };
    };

    it('recovers via the fallback resolver when the system resolver fails', (done) => {
      const { mod, realDns, resolve4, restore } = loadWithStubs();
      realDns.lookup(DB_HOST, (err: any, address: any, family: any) => {
        try {
          expect(err).toBeNull();
          expect(address).toBe('203.0.113.10');
          expect(family).toBe(4);
          expect(resolve4).toHaveBeenCalled();
          expect(mod.getDnsDiagnostic().metrics.fallbackRecoveries).toBeGreaterThanOrEqual(1);
          done();
        } catch (e) {
          done(e);
        } finally {
          restore();
        }
      });
    });

    it('supports dns.promises.lookup with exact parity (single and all)', async () => {
      const { realDns, restore } = loadWithStubs();
      try {
        const single = await realDns.promises.lookup(DB_HOST);
        expect(single).toEqual({ address: '203.0.113.10', family: 4 });
        const all = await realDns.promises.lookup(DB_HOST, { all: true });
        expect(all).toEqual([{ address: '203.0.113.10', family: 4 }, { address: '203.0.113.11', family: 4 }]);
      } finally {
        restore();
      }
    });

    it('honours family=6 and all=true via callback', (done) => {
      const { realDns, restore } = loadWithStubs();
      realDns.lookup(DB_HOST, { family: 6, all: true }, (err: any, addresses: any) => {
        try {
          expect(err).toBeNull();
          expect(addresses).toEqual([{ address: '2001:db8::1', family: 6 }]);
          done();
        } catch (e) {
          done(e);
        } finally {
          restore();
        }
      });
    });
  });

  // ─── Test 6: Diagnostics & Secret Redaction ─────────────────────────────────
  describe('DNS Diagnostics', () => {
    it('exposes safe diagnostic metrics and never includes credentials', () => {
      configureDns({
        strategy: 'fallback',
        fallbackEnabled: true,
        fallbackServers: ['1.1.1.1', '8.8.8.8'],
        mongoHosts: [MONGO_HOST],
      });

      const diag = getDnsDiagnostic();
      expect(diag.strategy).toBe('fallback');
      expect(diag.fallbackEnabled).toBe(true);
      expect(diag.fallbackServers).toEqual(['1.1.1.1', '8.8.8.8']);
      expect(diag.mongodbHosts).toContain(MONGO_HOST);
      expect(diag.metrics).toHaveProperty('systemLookups');
      expect(diag.metrics).toHaveProperty('systemFailures');
      expect(diag.metrics).toHaveProperty('fallbackAttempts');
      expect(diag.metrics).toHaveProperty('fallbackRecoveries');
      expect(diag.metrics).toHaveProperty('fallbackFailures');

      const diagJson = JSON.stringify(diag);
      expect(diagJson).not.toContain('password');
      expect(diagJson).not.toContain('secret');
    });
  });

  // ─── Test 7: Error Propagation (No Swallowed Errors) ────────────────────────
  describe('Error Propagation', () => {
    it('propagates the error when both system and fallback resolvers fail', (done) => {
      const fakeMongoHost = 'fake-shard-does-not-exist.uvte5na.mongodb.net';
      configureDns({
        strategy: 'fallback',
        fallbackEnabled: true,
        fallbackServers: ['127.0.0.1'], // deliberately unrouteable fallback to force failure
        mongoHosts: [fakeMongoHost],
      });

      dns.lookup(fakeMongoHost, (err) => {
        // Error MUST NOT be swallowed
        expect(err).toBeTruthy();
        const diag = getDnsDiagnostic();
        expect(diag.metrics.fallbackAttempts).toBeGreaterThanOrEqual(1);
        expect(diag.metrics.fallbackFailures).toBeGreaterThanOrEqual(1);
        expect(diag.lastError).not.toBeNull();
        done();
      });
    });
  });
});
