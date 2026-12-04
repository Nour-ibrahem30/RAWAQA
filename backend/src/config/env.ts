import { z } from 'zod';
import dotenv from 'dotenv';

// Load backend/.env for local development. Test setup files set
// RAWAQA_SKIP_DOTENV so tests never inherit a developer's .env (or a real DB URL).
if (!process.env.RAWAQA_SKIP_DOTENV) dotenv.config();

// Define the schema for environment variables
const envSchema = z.object({
  // Node Environment
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().min(1).max(65535).default(10000),

  // Database
  DATABASE_URL: z.string().default('postgresql://postgres:postgres@localhost:5432/rawaqa?schema=public'),
  DATABASE_URL_TEST: z.string().optional(),
  // DNS & Resolver Configuration
  DNS_SERVERS: z.string().optional(),
  DNS_FALLBACK_ENABLED: z.string().transform((val) => val === 'true').default('false'),
  DNS_FALLBACK_SERVERS: z.string().default('1.1.1.1,8.8.8.8'),
  DNS_RESOLVER_STRATEGY: z.enum(['system', 'fallback', 'public']).default('system'),

  // JWT
  JWT_ACCESS_SECRET: z.string().min(32).default('rawaqa-jwt-access-secret-default-key-32-chars-minimum'),
  JWT_REFRESH_SECRET: z.string().min(32).default('rawaqa-jwt-refresh-secret-default-key-32-chars-minimum'),
  // Format <n>[s|m|h|d] only, so JWT exp, session expiry and cookie maxAge agree (F-19).
  JWT_ACCESS_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/, 'use <number>[s|m|h|d], e.g. 15m').default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/, 'use <number>[s|m|h|d], e.g. 7d').default('7d'),

  // Bcrypt
  BCRYPT_ROUNDS: z.coerce.number().min(8).max(15).default(10),

  // Session
  MAX_ACTIVE_SESSIONS_PER_USER: z.coerce.number().positive().default(5),
  SESSION_INACTIVITY_TIMEOUT: z.string().default('30d'),

  // Cookies
  COOKIE_DOMAIN: z.string().optional(),
  COOKIE_SECURE: z.string().transform((val) => val === 'true').default('false'),
  COOKIE_SAME_SITE: z.enum(['strict', 'lax', 'none']).default('lax'),

  // CORS
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  CORS_CREDENTIALS: z.string().transform((val) => val === 'true').default('true'),

  // Rate Limiting
  RATE_LIMIT_WINDOW_MS: z.coerce.number().positive().default(900000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().positive().default(1000),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().positive().default(900000),
  AUTH_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().positive().default(20),

  // Email (SMTP)
  SMTP_HOST:   z.string().optional(),
  SMTP_PORT:   z.coerce.number().min(1).default(587),
  SMTP_SECURE: z.string().transform((v) => v === 'true').default('false'),
  SMTP_USER:   z.string().optional(),
  SMTP_PASS:   z.string().optional(),
  SMTP_FROM:   z.string().optional(),

  // Odoo
  ODOO_URL: z.string().optional(),
  ODOO_DB: z.string().optional(),
  ODOO_USERNAME: z.string().optional(),
  ODOO_PASSWORD: z.string().optional(),
  ODOO_TIMEOUT: z.coerce.number().positive().default(30000),
  ODOO_MAX_RETRIES: z.coerce.number().positive().default(3),
  ODOO_RETRY_DELAY: z.coerce.number().positive().default(1000),
  ODOO_SYNC_ENABLED: z.string().transform((val) => val === 'true').default('false'),
  ODOO_SYNC_INTERVAL_HOURS: z.coerce.number().positive().default(6),

  // SMS
  SMS_PROVIDER: z.enum(['twilio', 'victorylink', 'vonage', 'mock']).default('mock'),
  SMS_ENABLED: z.string().transform((val) => val === 'true').default('false'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_PHONE_NUMBER: z.string().optional(),
  VONAGE_API_KEY: z.string().optional(),
  VONAGE_API_SECRET: z.string().optional(),
  VONAGE_FROM_NUMBER: z.string().optional(),
  SMS_TEST_NUMBER: z.string().optional(),
  SMS_MAX_RETRIES: z.string().transform(Number).pipe(z.number().positive()).default('3'),
  SMS_RETRY_DELAY: z.string().transform(Number).pipe(z.number().positive()).default('2000'),

  // Workers
  ENABLE_WORKERS: z.string().transform((val) => val === 'true').default('true'),
  
  // Outbox Worker (Node poller). FX-02: OUTBOX_WORKER_ENABLED is a Node-only
  // OFF switch; the poller also requires JOBS_DISPATCH_ENABLED=true, which is
  // the master switch for every runtime (see jobs/dispatch-policy.ts).
  OUTBOX_WORKER_ENABLED: z.string().transform((val) => val === 'true').default('true'),
  OUTBOX_WORKER_INTERVAL_MS: z.string().transform(Number).pipe(z.number().positive()).default('5000'),
  OUTBOX_WORKER_LEASE_DURATION_MS: z.string().transform(Number).pipe(z.number().positive()).default('60000'),
  OUTBOX_WORKER_MAX_ATTEMPTS: z.string().transform(Number).pipe(z.number().positive()).default('10'),
  OUTBOX_WORKER_BATCH_SIZE: z.string().transform(Number).pipe(z.number().positive()).default('10'),
  // Jobs activation (F-13, FX-02). No runtime claims, processes or sends outbox
  // events until this is exactly "true" (anything else = disabled), and none
  // leases events created before OUTBOX_DISPATCH_NOT_BEFORE (ISO timestamp):
  // the historical backlog stays untouched until reviewed.
  JOBS_DISPATCH_ENABLED: z.string().transform((val) => val === 'true').default('false'),
  OUTBOX_DISPATCH_NOT_BEFORE: z.string().datetime({ offset: true }).optional(),
  // Customer notifications older than this are recorded as skipped_stale, never sent.
  OUTBOX_NOTIFY_MAX_AGE_HOURS: z.coerce.number().positive().default(48),

  // Reconciliation
  RECONCILIATION_ENABLED: z.string().transform((val) => val === 'true').default('false'),
  RECONCILIATION_CRON: z.string().default('0 2 * * *'),
  RECONCILIATION_AUTO_CORRECT_THRESHOLD_MINUTES: z.string().transform(Number).pipe(z.number().positive()).default('5'),
  RECONCILIATION_ALERT_EMAIL: z.string().email().optional(),

  // Logging
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'http', 'verbose', 'debug']).default('info'),
  LOG_FILE_ENABLED: z.string().transform((val) => val === 'true').default('true'),
  LOG_ROTATION_MAX_SIZE: z.string().default('20m'),
  LOG_ROTATION_MAX_FILES: z.string().default('14d'),

  // Idempotency
  IDEMPOTENCY_TTL_HOURS: z.string().transform(Number).pipe(z.number().positive()).default('24'),
  IDEMPOTENCY_PROCESSING_TIMEOUT_MS: z.string().transform(Number).pipe(z.number().positive()).default('120000'),

  // Cart
  CART_GUEST_SESSION_EXPIRY_DAYS: z.string().transform(Number).pipe(z.number().positive()).default('7'),
  CART_ITEM_MAX_QUANTITY: z.string().transform(Number).pipe(z.number().positive()).default('99'),

  // Order
  ORDER_AUTO_CANCEL_UNPAID_HOURS: z.string().transform(Number).pipe(z.number().positive()).default('24'),
  ORDER_PENDING_ALERT_HOURS: z.string().transform(Number).pipe(z.number().positive()).default('48'),

  // File Uploads
  UPLOAD_MAX_FILE_SIZE: z.string().transform(Number).pipe(z.number().positive()).default('5242880'),
  UPLOAD_ALLOWED_TYPES: z.string().default('image/jpeg,image/png,image/webp'),
  UPLOAD_DESTINATION: z.string().default('uploads/products'),

  // Client URLs
  CLIENT_URL: z.string().url().default('http://localhost:3000'),
  CLIENT_URL_AR: z.string().url().default('http://localhost:3000/ar'),
  CLIENT_URL_EN: z.string().url().default('http://localhost:3000/en'),

  // Server URL (for webhooks)
  SERVER_URL: z.string().url().optional(),

  // Admin
  ADMIN_EMAIL: z.string().email().default('admin@rawaqa.com'),
  ADMIN_PASSWORD: z.string().min(8).optional(),
  EXPORT_PASSWORD: z.string().optional(),
  SEED_SECRET: z.string().optional(),

  // Google Sign-In: OAuth client ID(s) the backend accepts as ID-token audience (comma-separated).
  // Must equal the frontend NEXT_PUBLIC_GOOGLE_CLIENT_ID. Google sign-in fails closed if unset.
  GOOGLE_CLIENT_ID: z.string().optional(),
  // Require the OIDC nonce challenge for Google sign-in (replay + login-CSRF protection).
  // Key for hashing OTP codes at rest (falls back to JWT_REFRESH_SECRET).
  OTP_HASH_SECRET: z.string().min(32).optional(),
  GOOGLE_NONCE_REQUIRED: z.string().transform((val) => val !== 'false').default('true'),

  // Image storage provider for NEW uploads: 'cloudinary' (default) or 'r2'.
  STORAGE_PROVIDER: z.enum(['cloudinary', 'r2']).default('cloudinary'),
  // Cloudflare R2 (S3 API). Backend-only secrets: R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY.
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  // Public base URL of the bucket (custom domain or r2.dev), no trailing slash.
  R2_PUBLIC_BASE_URL: z.string().url().optional(),

  // Cloudinary (file uploads)
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY:    z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
  CLOUDINARY_FOLDER:     z.string().default('rawaqa/products'),
  CLOUDINARY_ENABLED:    z.string().transform((val) => val === 'true').default('false'),

  // Security
  HELMET_CSP_ENABLED: z.string().transform((val) => val === 'true').default('true'),
  TRUST_PROXY: z.string().transform((val) => val === 'true').default('true'),

  // Monitoring
  SENTRY_DSN: z.string().optional(),
  SENTRY_ENVIRONMENT: z.string().default('development'),
  HEALTH_CHECK_ENABLED: z.string().transform((val) => val === 'true').default('true'),

  // Performance
  CACHE_ENABLED: z.string().transform((val) => val === 'true').default('false'),
  CACHE_TTL_SECONDS: z.string().transform(Number).pipe(z.number().positive()).default('300'),

  // Feature Flags
  FEATURE_GUEST_CHECKOUT: z.string().transform((val) => val === 'true').default('false'),
  FEATURE_REVIEWS: z.string().transform((val) => val === 'true').default('true'),
  FEATURE_WISHLIST: z.string().transform((val) => val === 'true').default('true'),
  FEATURE_REFERRAL: z.string().transform((val) => val === 'true').default('false'),

  // Kashier Payment Gateway
  KASHIER_SECRET_KEY: z.string().optional(),
  KASHIER_PAYMENT_API_KEY: z.string().optional(),
  KASHIER_MERCHANT_ID: z.string().optional(),
  KASHIER_MODE: z.enum(['test', 'live']).default('test'),
  MAX_PAYMENT_ATTEMPTS: z.coerce.number().positive().default(5),
  KASHIER_SESSION_TIMEOUT_MINUTES: z.coerce.number().positive().default(30),
});

// Insecure built-in defaults that must never be used in production runtime.
export const DEFAULT_ACCESS_SECRET   = 'rawaqa-jwt-access-secret-default-key-32-chars-minimum';
export const DEFAULT_REFRESH_SECRET  = 'rawaqa-jwt-refresh-secret-default-key-32-chars-minimum';
const DEFAULT_DATABASE_URL    = 'postgresql://postgres:postgres@localhost:5432/rawaqa?schema=public';

type ParsedEnv = z.infer<typeof envSchema>;
type EnvSource = Record<string, string | undefined>;

/** Thrown when configuration is invalid in a way that must stop the process. */
export class EnvValidationError extends Error {
  constructor(message: string, public readonly issues: string[]) {
    // Issues carry variable names and reasons only, never values.
    super(`${message}: ${issues.join('; ')}`);
    this.name = 'EnvValidationError';
  }
}

// Cloudflare Workers identify themselves with this navigator.userAgent.
const runningOnWorkers = (): boolean => {
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  return nav?.userAgent === 'Cloudflare-Workers';
};

/**
 * Production must never run with built-in secrets or a defaulted database URL.
 * Values are checked against the RAW source so a schema default cannot satisfy
 * the requirement.
 */
const productionProblems = (parsed: ParsedEnv, source: EnvSource): string[] => {
  const problems: string[] = [];
  const access = source.JWT_ACCESS_SECRET;
  const refresh = source.JWT_REFRESH_SECRET;
  if (!access || access === DEFAULT_ACCESS_SECRET) problems.push('JWT_ACCESS_SECRET: missing or the public default');
  if (!refresh || refresh === DEFAULT_REFRESH_SECRET) problems.push('JWT_REFRESH_SECRET: missing or the public default');
  if (access && refresh && access === refresh) problems.push('JWT_ACCESS_SECRET/JWT_REFRESH_SECRET: must differ');
  if (!source.DATABASE_URL || parsed.DATABASE_URL === DEFAULT_DATABASE_URL) problems.push('DATABASE_URL: missing or the local default');

  // Kashier (only when configured): public webhook base URL (F-09) and
  // test/live key isolation (F-25). Kashier secret keys are prefixed
  // ksk_test_ / ksk_live_ (developers.kashier.io/docs/get-started/api-keys).
  const kashierConfigured = !!(source.KASHIER_PAYMENT_API_KEY || source.KASHIER_SECRET_KEY);
  if (kashierConfigured) {
    let serverOk = false;
    try {
      const u = new URL(source.SERVER_URL ?? '');
      serverOk = u.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    } catch {
      serverOk = false;
    }
    if (!serverOk) problems.push('SERVER_URL: required public https URL when Kashier is configured (webhook target)');
    if (!source.KASHIER_PAYMENT_API_KEY) problems.push('KASHIER_PAYMENT_API_KEY: missing (webhook signatures cannot be verified)');
    const sk = source.KASHIER_SECRET_KEY ?? '';
    const mode = parsed.KASHIER_MODE;
    if (sk.startsWith('ksk_test_') && mode === 'live') problems.push('KASHIER_SECRET_KEY: test key used with KASHIER_MODE=live');
    if (sk.startsWith('ksk_live_') && mode === 'test') problems.push('KASHIER_SECRET_KEY: live key used with KASHIER_MODE=test');
    if (!source.KASHIER_MODE) problems.push('KASHIER_MODE: must be set explicitly (test|live) when Kashier is configured');
  }
  return problems;
};

/**
 * Parse and validate configuration. FAIL CLOSED:
 *  - production (or NODE_ENV itself invalid, or NODE_ENV unset on Workers): any
 *    validation error or insecure secret throws EnvValidationError. Nothing
 *    falls back to defaults.
 *  - development/test: only the invalid keys are dropped (they take their
 *    schema default) and a warning is printed. NODE_ENV and every valid value
 *    are preserved, so a typo can never switch the security mode.
 */
export const parseEnv = (source: EnvSource = process.env): ParsedEnv => {
  const rawNodeEnv = source.NODE_ENV;
  if (rawNodeEnv === undefined && runningOnWorkers()) {
    throw new EnvValidationError('FATAL: NODE_ENV must be set explicitly on Cloudflare Workers', ['NODE_ENV: missing']);
  }

  const result = envSchema.safeParse(source);
  let parsed: ParsedEnv;

  if (result.success) {
    parsed = result.data;
  } else {
    const issues = result.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`);
    const nodeEnvInvalid = result.error.errors.some((e) => e.path[0] === 'NODE_ENV');
    if (rawNodeEnv === 'production' || nodeEnvInvalid) {
      throw new EnvValidationError(`FATAL: invalid configuration (${issues.length} issue(s)); refusing to start`, issues);
    }
    console.warn('⚠️ Environment variable validation warning (invalid keys ignored, other settings kept):');
    issues.forEach((i) => console.warn(`  - ${i}`));
    const cleaned: EnvSource = { ...source };
    for (const e of result.error.errors) {
      const key = e.path[0];
      if (typeof key === 'string') delete cleaned[key];
    }
    parsed = envSchema.parse(cleaned);
  }

  if (parsed.NODE_ENV === 'production') {
    const problems = productionProblems(parsed, source);
    if (problems.length > 0) {
      throw new EnvValidationError(`FATAL: insecure or missing production configuration; refusing to start`, problems);
    }
  }
  return parsed;
};

const loadEnv = (): ParsedEnv => {
  try {
    return parseEnv();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      // Names and reasons only; never values.
      console.error(`🚨 ${error.message}\n  - ${error.issues.join('\n  - ')}`);
    }
    throw error;
  }
};

// Export validated environment variables (throws at import on fatal config).
export const env = loadEnv();

// Type export for IDE autocomplete
export type Env = ParsedEnv;
