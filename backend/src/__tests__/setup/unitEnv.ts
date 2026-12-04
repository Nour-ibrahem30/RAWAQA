/**
 * Unit-test environment guard (runs before every unit test file).
 *
 * env.ts calls dotenv, which would otherwise load backend/.env and could hand
 * unit tests a real (Neon) DATABASE_URL. dotenv never overrides variables that
 * are already set, so pinning DATABASE_URL here keeps unit tests offline: the
 * URL points at the discard port on loopback, so any accidental query fails
 * fast instead of touching a real database.
 */
process.env.DATABASE_URL = 'postgresql://unit:unit@127.0.0.1:9/unit_tests_offline';
process.env.RAWAQA_SKIP_DOTENV = '1';
process.env.NODE_ENV = 'test';
process.env.LOG_FILE_ENABLED = 'false';
process.env.SENTRY_DSN = '';
process.env.SMS_ENABLED = 'false';
process.env.ENABLE_WORKERS = 'false';
