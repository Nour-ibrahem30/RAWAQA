/**
 * Integration-test environment guard (runs before every integration test file).
 *
 * Integration tests run against a REAL PostgreSQL database given by
 * DATABASE_URL_TEST. They TRUNCATE tables, so they refuse to run against
 * anything that is not:
 *   1. A loopback host (localhost, 127.0.0.1, ::1)
 *   2. The CI service host named "postgres"
 *   3. An approved Neon test endpoint (configurable via APPROVED_NEON_TEST_ENDPOINT)
 *
 * Additionally, the database name MUST be exactly "rawaqa_test" or "rawaqa_ci"
 * to prevent accidental execution against production databases.
 *
 * SECURITY: This is a FAIL-CLOSED guard. If APPROVED_NEON_TEST_ENDPOINT is not
 * set, only localhost/CI hosts are allowed. The endpoint must be explicitly
 * approved via environment variable.
 */

// Load .env.test.local for test configuration.
// Unit tests (which mock DATABASE_URL_TEST themselves) set it before running.
// Integration tests need to load from .env.test.local.
import { config } from 'dotenv';
config({ path: '.env.test.local', override: false }); // override: false respects existing env vars

// ═══════════════════════════════════════════════════════════════════════════════
// APPROVED NEON TEST PROJECT — CONFIGURABLE WITH FAIL-CLOSED DEFAULT
// ═══════════════════════════════════════════════════════════════════════════════
// Set APPROVED_NEON_TEST_ENDPOINT in CI/CD or .env.test.local to enable Neon testing.
// If not set, only localhost/CI postgres hosts are allowed (fail-closed).
//
// Example: APPROVED_NEON_TEST_ENDPOINT=ep-jolly-cake-be1qadii.c-9.us-east-2.aws.neon.tech
// ═══════════════════════════════════════════════════════════════════════════════
const APPROVED_NEON_TEST_ENDPOINT = process.env.APPROVED_NEON_TEST_ENDPOINT || null;
const APPROVED_NEON_PROJECT_ID = process.env.APPROVED_NEON_PROJECT_ID || 'not-configured';

const url = process.env.DATABASE_URL_TEST;
if (!url) {
  throw new Error('Integration tests need DATABASE_URL_TEST (a disposable test database).');
}

let parsedUrl: URL;
try {
  parsedUrl = new URL(url);
} catch {
  throw new Error('DATABASE_URL_TEST is not a valid URL');
}

// Reject non-postgres protocols
const protocol = parsedUrl.protocol;
if (protocol !== 'postgresql:' && protocol !== 'postgres:') {
  throw new Error(`DATABASE_URL_TEST must use postgresql:// protocol, got "${protocol}"`);
}

// Normalize hostname: URL.hostname returns brackets for IPv6 (e.g., "[::1]")
const host = parsedUrl.hostname.replace(/^\[|\]$/g, '');

// Allowed hosts: localhost variants, CI postgres, OR the exact approved Neon test endpoint
const allowedLocalHosts = new Set(['127.0.0.1', 'localhost', '::1', 'postgres']);
const isLocalHost = allowedLocalHosts.has(host);
const isApprovedNeonTest = APPROVED_NEON_TEST_ENDPOINT !== null && host === APPROVED_NEON_TEST_ENDPOINT;

if (!isLocalHost && !isApprovedNeonTest) {
  // Provide specific guidance based on what was attempted
  if (host.includes('neon.tech') || host.includes('neon.com')) {
    if (APPROVED_NEON_TEST_ENDPOINT === null) {
      throw new Error(
        `Refusing to run destructive integration tests against Neon host "${host}". ` +
        `No Neon endpoint is approved. Set APPROVED_NEON_TEST_ENDPOINT in your environment ` +
        `to explicitly approve a test database endpoint. This guard prevents accidental production data destruction.`
      );
    }
    throw new Error(
      `Refusing to run destructive integration tests against Neon host "${host}". ` +
      `Only the approved test endpoint is allowed: ${APPROVED_NEON_TEST_ENDPOINT} ` +
      `(project: ${APPROVED_NEON_PROJECT_ID}). This guard prevents accidental production data destruction.`
    );
  }
  throw new Error(
    `Refusing to run destructive integration tests against host "${host}". ` +
    `Use localhost, CI postgres, or set APPROVED_NEON_TEST_ENDPOINT for Neon testing.`
  );
}

// Extract database name from pathname (e.g., "/rawaqa_test" -> "rawaqa_test")
const dbName = parsedUrl.pathname.replace(/^\//, '').split('?')[0] || '';
const ALLOWED_DB_NAMES = new Set(['rawaqa_test', 'rawaqa_ci']);
if (!ALLOWED_DB_NAMES.has(dbName)) {
  throw new Error(
    `Refusing to run destructive integration tests: database name must be "rawaqa_test" or "rawaqa_ci", got "${dbName}". ` +
    `This prevents accidental execution against production databases.`
  );
}

// Log which test environment is being used (helpful for debugging)
if (isApprovedNeonTest) {
  console.log(`[Integration Guard] Using approved Neon test project: ${APPROVED_NEON_PROJECT_ID}`);
}

// Pin BEFORE env.ts runs dotenv, so backend/.env can never supply the real DB.
process.env.DATABASE_URL = url;
process.env.RAWAQA_SKIP_DOTENV = '1';
process.env.NODE_ENV = 'test';
process.env.LOG_FILE_ENABLED = 'false';
process.env.SENTRY_DSN = '';
process.env.SMS_ENABLED = 'false';
process.env.ENABLE_WORKERS = 'false';
process.env.JWT_ACCESS_SECRET = 'integration-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'integration-refresh-secret-0123456789abcdef';
