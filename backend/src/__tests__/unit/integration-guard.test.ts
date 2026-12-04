/**
 * TDD regression tests for the integration test safety guard.
 *
 * These tests verify that integrationEnv.ts correctly:
 * - Rejects remote/production hosts (including unapproved Neon endpoints)
 * - Rejects loopback URLs with non-test database names
 * - Rejects malformed or missing URLs
 * - Rejects non-postgres protocols
 * - Accepts only rawaqa_test or rawaqa_ci databases on approved hosts
 * - Accepts approved Neon test project endpoints (via APPROVED_NEON_TEST_ENDPOINT env)
 * - Normalizes IPv6 bracket notation
 * - Is fail-closed: rejects Neon if no endpoint is explicitly approved
 *
 * No database connection is needed; the guard asserts before importing Prisma.
 * Uses jest.isolateModules for reliable module reset between tests.
 */
export {}; // ES module

// Test Neon endpoint for verification (not a real endpoint)
const TEST_NEON_ENDPOINT = 'ep-test-endpoint-12345.us-east-2.aws.neon.tech';

describe('Integration test safety guard', () => {
  // Preserve original environment
  const originalEnv = { ...process.env };

  // Helper to load the guard fresh using jest.isolateModules
  const loadGuardIsolated = (): void => {
    jest.isolateModules(() => {
      require('../setup/integrationEnv');
    });
  };

  beforeEach(() => {
    // Reset to original env before each test
    jest.resetModules();
    process.env = { ...originalEnv };
    // Clear approved endpoint by default (fail-closed)
    delete process.env.APPROVED_NEON_TEST_ENDPOINT;
    delete process.env.APPROVED_NEON_PROJECT_ID;
  });

  afterAll(() => {
    // Restore original environment
    process.env = originalEnv;
  });

  describe('rejects missing or malformed URLs', () => {
    // Note: The test for 'DATABASE_URL_TEST not set' is challenging because
    // integrationEnv.ts now loads .env.test.local which may set DATABASE_URL_TEST.
    // This is by design for integration test convenience. The guard still works
    // correctly when no .env.test.local exists (e.g., in CI before setup).
    it('rejects when DATABASE_URL_TEST is not set (skipped when .env.test.local exists)', () => {
      // Skip if .env.test.local would set DATABASE_URL_TEST
      const fs = require('fs');
      if (fs.existsSync('.env.test.local')) {
        console.log('Skipping test: .env.test.local exists, DATABASE_URL_TEST will be loaded');
        return;
      }
      delete process.env.DATABASE_URL_TEST;
      expect(() => loadGuardIsolated()).toThrow('Integration tests need DATABASE_URL_TEST');
    });

    it('rejects empty DATABASE_URL_TEST', () => {
      process.env.DATABASE_URL_TEST = '';
      expect(() => loadGuardIsolated()).toThrow('Integration tests need DATABASE_URL_TEST');
    });

    it('rejects malformed URL', () => {
      process.env.DATABASE_URL_TEST = 'not-a-valid-url';
      expect(() => loadGuardIsolated()).toThrow('DATABASE_URL_TEST is not a valid URL');
    });

    it('rejects URL without protocol', () => {
      process.env.DATABASE_URL_TEST = '127.0.0.1:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).toThrow('DATABASE_URL_TEST is not a valid URL');
    });
  });

  describe('rejects non-postgres protocols', () => {
    it('rejects mysql protocol', () => {
      process.env.DATABASE_URL_TEST = 'mysql://user:pass@localhost:3306/rawaqa_test';
      expect(() => loadGuardIsolated()).toThrow(/must use postgresql:\/\/ protocol/);
    });

    it('rejects http protocol', () => {
      process.env.DATABASE_URL_TEST = 'http://localhost:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).toThrow(/must use postgresql:\/\/ protocol/);
    });

    it('accepts postgresql: protocol', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).not.toThrow();
    });

    it('accepts postgres: protocol', () => {
      process.env.DATABASE_URL_TEST = 'postgres://user:pass@localhost:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).not.toThrow();
    });
  });

  describe('rejects remote/production hosts', () => {
    it('rejects unapproved Neon production host with helpful error', () => {
      // Even with APPROVED_NEON_TEST_ENDPOINT set (from .env.test.local), 
      // a different Neon endpoint should be rejected
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@ep-cool-moon-123456.us-east-2.aws.neon.tech:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).toThrow(/Only the approved test endpoint is allowed|No Neon endpoint is approved/);
    });

    it('rejects Neon endpoint when a different endpoint is approved', () => {
      process.env.APPROVED_NEON_TEST_ENDPOINT = TEST_NEON_ENDPOINT;
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@ep-cool-moon-123456.us-east-2.aws.neon.tech:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).toThrow(/Only the approved test endpoint is allowed/);
    });

    it('rejects any non-loopback, non-approved host', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@db.example.com:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).toThrow(/Refusing to run destructive integration tests against host/);
    });

    it('rejects IP addresses that are not loopback', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@192.168.1.100:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).toThrow(/Refusing to run destructive integration tests against host/);
    });

    it('rejects other Neon endpoints that are not the approved test project', () => {
      process.env.APPROVED_NEON_TEST_ENDPOINT = TEST_NEON_ENDPOINT;
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@ep-some-other-endpoint.us-east-2.aws.neon.tech:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).toThrow(/Only the approved test endpoint is allowed/);
    });
  });

  describe('rejects loopback URLs with non-test database names', () => {
    it('rejects localhost with production database name "rawaqa"', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/rawaqa';
      expect(() => loadGuardIsolated()).toThrow(/database name must be "rawaqa_test" or "rawaqa_ci"/);
    });

    it('rejects 127.0.0.1 with production database name', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@127.0.0.1:5432/rawaqa';
      expect(() => loadGuardIsolated()).toThrow(/database name must be "rawaqa_test" or "rawaqa_ci"/);
    });

    it('rejects localhost with arbitrary database name', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/mydb';
      expect(() => loadGuardIsolated()).toThrow(/database name must be "rawaqa_test" or "rawaqa_ci"/);
    });

    it('rejects ::1 with production database name', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@[::1]:5432/rawaqa';
      expect(() => loadGuardIsolated()).toThrow(/database name must be "rawaqa_test" or "rawaqa_ci"/);
    });

    it('rejects CI postgres host with non-test database', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@postgres:5432/production';
      expect(() => loadGuardIsolated()).toThrow(/database name must be "rawaqa_test" or "rawaqa_ci"/);
    });

    it('rejects approved Neon endpoint with wrong database name', () => {
      process.env.APPROVED_NEON_TEST_ENDPOINT = TEST_NEON_ENDPOINT;
      process.env.DATABASE_URL_TEST = `postgresql://user:pass@${TEST_NEON_ENDPOINT}:5432/production_db`;
      expect(() => loadGuardIsolated()).toThrow(/database name must be "rawaqa_test" or "rawaqa_ci"/);
    });
  });

  describe('accepts valid test database configurations', () => {
    it('accepts localhost with rawaqa_test database', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).not.toThrow();
    });

    it('accepts localhost with rawaqa_ci database (CI config)', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/rawaqa_ci';
      expect(() => loadGuardIsolated()).not.toThrow();
    });

    it('accepts 127.0.0.1 with rawaqa_test database', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@127.0.0.1:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).not.toThrow();
    });

    it('accepts ::1 (IPv6 loopback) with rawaqa_test database', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@[::1]:5432/rawaqa_test';
      expect(() => loadGuardIsolated()).not.toThrow();
    });

    it('accepts CI postgres host with rawaqa_ci database', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://postgres:postgres@postgres:5432/rawaqa_ci';
      expect(() => loadGuardIsolated()).not.toThrow();
    });

    it('accepts approved Neon test endpoint with rawaqa_test database', () => {
      process.env.APPROVED_NEON_TEST_ENDPOINT = TEST_NEON_ENDPOINT;
      process.env.DATABASE_URL_TEST = `postgresql://user:pass@${TEST_NEON_ENDPOINT}:5432/rawaqa_test`;
      expect(() => loadGuardIsolated()).not.toThrow();
    });

    it('accepts the approved Neon test endpoint with rawaqa_ci database', () => {
      process.env.APPROVED_NEON_TEST_ENDPOINT = TEST_NEON_ENDPOINT;
      process.env.DATABASE_URL_TEST = `postgresql://user:pass@${TEST_NEON_ENDPOINT}:5432/rawaqa_ci`;
      expect(() => loadGuardIsolated()).not.toThrow();
    });
  });

  describe('sets required environment variables on acceptance', () => {
    it('sets DATABASE_URL to DATABASE_URL_TEST value', () => {
      const testUrl = 'postgresql://user:pass@localhost:5432/rawaqa_test';
      process.env.DATABASE_URL_TEST = testUrl;
      loadGuardIsolated();
      expect(process.env.DATABASE_URL).toBe(testUrl);
    });

    it('sets NODE_ENV to test', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/rawaqa_test';
      loadGuardIsolated();
      expect(process.env.NODE_ENV).toBe('test');
    });

    it('sets RAWAQA_SKIP_DOTENV to prevent loading .env', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/rawaqa_test';
      loadGuardIsolated();
      expect(process.env.RAWAQA_SKIP_DOTENV).toBe('1');
    });

    it('disables SMS', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/rawaqa_test';
      loadGuardIsolated();
      expect(process.env.SMS_ENABLED).toBe('false');
    });

    it('disables workers', () => {
      process.env.DATABASE_URL_TEST = 'postgresql://user:pass@localhost:5432/rawaqa_test';
      loadGuardIsolated();
      expect(process.env.ENABLE_WORKERS).toBe('false');
    });
  });
});
