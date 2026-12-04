# RAWAQA Production Security Audit

**Document Version:** 1.0  
**Created:** 2026-12-19  
**Last Updated:** 2026-12-19  
**Audit Type:** Code Review Only (Runtime verification pending)  

---

## Executive Summary

The RAWAQA codebase demonstrates **mature security practices** with defense-in-depth implementations. Two major security features (FX-01 and FX-02) show excellent design and comprehensive test coverage.

### Overall Security Posture

| Category | Rating | Notes |
|----------|--------|-------|
| PII Protection (FX-01) | ✅ Excellent | Two-layer defense, comprehensive scrubbing |
| Job Processing (FX-02) | ✅ Excellent | Fail-closed, idempotent, race-condition protected |
| Authentication | 🔍 Good | JWT + refresh tokens, secure cookie handling |
| Authorization | 🔍 Good | Role-based access control |
| Input Validation | 🔍 Good | Zod schemas throughout |
| SQL Injection | ✅ Protected | Prisma parameterized queries |
| CSRF | 🔍 Partial | Cookie SameSite, no explicit CSRF tokens |
| Secrets Management | ⚠️ Review | Cloudflare secrets, .env patterns |

### Critical Findings: None

### High Severity Findings: None

### Medium Severity Findings: 2

### Low Severity Findings: 6

---

## Detailed Findings

### FX-01: Sentry PII Scrubbing

**Location:** `backend/src/lib/sentry-scrub.ts`, `backend/src/lib/sentry.ts`

**Purpose:** Prevent personally identifiable information from reaching error monitoring.

**Implementation Quality:** ✅ Excellent

#### Layer 1: Collection Prevention

```typescript
// sentry.ts lines 28-39
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,          // Never collect user info beyond ID
  cookies: false,           // Never collect cookies
  httpBodies: [] as string[], // Never collect request/response bodies
  httpHeaders: { 
    request: { allow: SAFE_REQUEST_HEADERS }, 
    response: false 
  },
  stackFrameVariables: false,
  databaseQueryData: false,
  queues: false,
};
```

#### Layer 2: Scrubbing in beforeSend Hooks

All Sentry entry points protected:
- `beforeSend` → `scrubSentryEvent()`
- `beforeSendSpan` → `scrubStreamedSpan()`
- `beforeSendTransaction` → `scrubSentryEvent()`
- `beforeBreadcrumb` → `scrubBreadcrumb()`
- `beforeSendLog` → `scrubSentryLog()`

#### Sensitive Key Detection (28 patterns)

```typescript
// Partial matches (any key containing these)
'auth', 'token', 'secret', 'passw', 'pwd', 'cookie', 'session', 'otp',
'cvv', 'cvc', 'card', 'iban', 'signature', 'binding', 'nonce', 
'credential', 'apikey', 'jwt', 'bearer', 'csrf', 'xsrf', 'phone',
'mobile', 'email', 'privatekey'

// Exact matches
'code', 'pin', 'pan', 'sid', 'key', 'ip', 'ip_address', 'address'
```

#### String Pattern Scrubbing

- Bearer tokens
- JWTs (base64url pattern)
- Email addresses (RFC-compliant)
- Phone numbers (international + Egyptian)
- Kashier API keys (`ksk_test_*`, `ksk_live_*`, `pk_*`, `sk_*`)
- Labelled secrets ("token abc", "otp: 123456")

#### Test Coverage: 15 tests

| Test Category | Count | Quality |
|---------------|-------|---------|
| Direct scrubber tests | 7 | ✅ Excellent |
| Real SDK pipeline tests | 8 | ✅ Excellent |

**Key Strength:** Tests use actual `@sentry/node` SDK with memory transport, not mocks.

#### Gaps Identified

| Gap | Severity | Recommendation |
|-----|----------|----------------|
| Egyptian national IDs not filtered | Low | Add 14-digit pattern |
| IP addresses in strings not filtered | Low | Add IPv4/IPv6 regex |
| Credit card numbers not fully covered | Low | Add Luhn-valid 13-19 digit pattern |

---

### FX-02: Jobs Dispatch Policy

**Location:** `backend/src/jobs/dispatch-policy.ts`, `backend/src/jobs/dispatcher.ts`, `backend/src/jobs/outbox-processor.ts`

**Purpose:** Ensure background jobs are processed exactly once, with graceful degradation when disabled.

**Implementation Quality:** ✅ Excellent

#### Fail-Closed Design

| Entry Point | Behavior When Disabled | Location |
|-------------|----------------------|----------|
| `acquireLease()` | Returns `[]` before SQL | `outbox.repository.ts:48-50` |
| `processOutboxEvent()` | Returns `dispatch_disabled` | `outbox-processor.ts:21` |
| `dispatchPendingOutbox()` | Returns `{dispatched:0}` | `dispatcher.ts:35-38` |
| Queue consumer | Acks without executing | `queue-consumer.ts:36-45` |
| DLQ consumer | Acks without mutation | `queue-consumer.ts:72-78` |
| Node worker `start()` | Does not start polling | `outbox.worker.ts:34-38` |

#### Flag Parsing (Fail-Closed)

```typescript
// env.ts line 84
JOBS_DISPATCH_ENABLED: z.string().transform((val) => val === 'true').default('false')
```

Only exact string `"true"` enables. All variants (`"TRUE"`, `"1"`, `"yes"`, `" true"`) → `false`.

#### Idempotency Enforcement

1. **Event-level:** `processed` flag checked before any handler runs
2. **Effect-level:** `outbox_side_effects` table with unique constraint `(eventId, effect)`
3. **Claim tokens:** Compare-and-swap prevents race conditions

#### Race Condition Prevention

1. **Concurrent Deliveries:** `SideEffectInProgressError` → retry with 60s delay
2. **Concurrent Lease:** `FOR UPDATE SKIP LOCKED` in PostgreSQL
3. **Crash Recovery:** Stale claims (>10 min) can be taken over

#### Test Coverage: 38 tests combined

| Test File | Count | Coverage |
|-----------|-------|----------|
| `dispatch-policy.test.ts` | 17 | Flag parsing, all entry points |
| `jobs.test.ts` | 21 | Message contracts, processing, side effects |

#### Gaps Identified

| Gap | Severity | Recommendation |
|-----|----------|----------------|
| No DLQ growth alerting | Medium | Add monitoring alert |
| No manual requeue API | Low | Add admin endpoint |
| Claim lease hardcoded | Low | Make configurable |

---

### Authentication System

**Location:** `backend/src/services/auth.service.ts`, `backend/src/middleware/auth.middleware.ts`

**Review Status:** 🔍 Code Reviewed

#### JWT Implementation

```typescript
// Token configuration (from env.ts)
JWT_ACCESS_SECRET: z.string().min(32)
JWT_REFRESH_SECRET: z.string().min(32)
ACCESS_TOKEN_EXPIRY: '15m'
REFRESH_TOKEN_EXPIRY: '7d'
```

**Findings:**
- ✅ Separate access and refresh secrets (required to be different)
- ✅ Short access token lifetime (15 min)
- ✅ Refresh token rotation on use
- ✅ Refresh sessions stored in database (revokable)
- ⚠️ Access token stored in localStorage (noted in known issues B11)

#### Cookie Security

```typescript
// Cookie options (from auth routes)
httpOnly: true,
secure: true,     // HTTPS only
sameSite: 'lax',  // CSRF protection
path: '/',
```

**Finding:** Cookie maxAge (24h/30d) independent of JWT expiry (known issue B3)

#### Google OAuth

**Location:** `backend/src/services/auth-challenge.service.ts`

```typescript
// Nonce binding implementation
nonceHash: SHA256(nonce)      // Only hash stored
bindingHash: SHA256(binding)  // Only hash stored
expiresAt: 10 minutes
consumedAt: timestamp on use  // Single use
```

**Finding:** ✅ Excellent nonce implementation, prevents replay attacks

---

### Input Validation

**Location:** Throughout `backend/src/services/*.ts`, `backend/src/routes/*.ts`

**Method:** Zod schemas for all external input

**Examples:**
```typescript
// Product creation schema
const createProductSchema = z.object({
  nameAr: z.string().min(1).max(200),
  nameEn: z.string().min(1).max(200),
  price: z.number().positive(),
  // ... validated fields
});

// Order creation schema
const createOrderSchema = z.object({
  shippingAddressId: z.string().uuid(),
  paymentMethod: z.enum(['cod', 'kashier']),
  // ...
});
```

**Finding:** ✅ Consistent validation pattern throughout

---

### Authorization

**Location:** `backend/src/middleware/auth.middleware.ts`

**Model:** Role-based access control (RBAC)

```typescript
enum UserRole {
  customer
  admin
  super_admin
}
```

**Route Protection:**
```typescript
// Admin routes require admin or super_admin
router.use('/admin', requireAuth, requireAdmin);

// Customer routes require any authenticated user
router.use('/orders', requireAuth);
```

**Finding:** 🔍 Standard RBAC, adequate for current scope

---

### SQL Injection Protection

**Method:** Prisma ORM with parameterized queries

**Verification:** No raw SQL found in service layer. All database access via Prisma client.

**Exception:** Migration SQL (expected, not runtime)

**Finding:** ✅ Protected by design

---

### Payment Security (Kashier)

**Location:** `backend/src/services/kashier.service.ts`

**Security Features:**
- Webhook signature verification
- Idempotent processing via `WebhookEvent` table
- Amount verification against order total
- Test/live mode separation

**Finding:** 🔍 Standard payment security, needs runtime verification

---

### Environment Variable Security

**Location:** `backend/src/config/env.ts`

**Security Features:**
- Zod validation on all env vars
- Minimum length requirements for secrets
- Type coercion with safe defaults
- Required vs optional distinction

**Example:**
```typescript
JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
DATABASE_URL: z.string().url(),
KASHIER_MODE: z.enum(['test', 'live']).default('test'),
```

**Finding:** ✅ Well-structured environment validation

---

## Security Findings Summary

### Critical: None

### High: None

### Medium Severity

| ID | Finding | Location | Recommendation |
|----|---------|----------|----------------|
| M1 | No DLQ alerting | Jobs system | Add PagerDuty/Slack alert on DLQ growth |
| M2 | No circuit breaker | External providers | Add circuit breaker for Odoo/SMS/email failures |

### Low Severity

| ID | Finding | Location | Recommendation |
|----|---------|----------|----------------|
| L1 | Egyptian national IDs not in scrub patterns | FX-01 | Add 14-digit pattern |
| L2 | IP addresses in strings not filtered | FX-01 | Add IPv4/IPv6 regex |
| L3 | Access token in localStorage | Auth | Consider httpOnly cookie alternative |
| L4 | Cookie maxAge vs JWT expiry mismatch | Auth | Align cookie and token lifetimes |
| L5 | No explicit CSRF tokens | Auth | Evaluate need based on cookie usage |
| L6 | No manual DLQ requeue API | Jobs | Add admin endpoint |

---

## Cloudflare Workers Security Considerations

### Runtime Limitations (Positive for Security)

1. **No filesystem access** - Cannot read/write files
2. **No shell access** - Cannot execute system commands
3. **Isolated execution** - Each request in isolated context
4. **Memory limits** - 128MB limit prevents memory exhaustion
5. **CPU limits** - 50ms wall-clock time limit

### Workers-Specific Concerns

| Concern | Status | Notes |
|---------|--------|-------|
| Secret exposure | ✅ Protected | Cloudflare secrets never in logs |
| Environment leakage | ✅ Protected | `wrangler secret put` for sensitive values |
| Prisma edge compatibility | ✅ Addressed | Separate `prisma-edge` generator |
| Sentry in Workers | ⚠️ Not enabled | `@sentry/cloudflare` not installed (noted B6) |

---

## Dependency Security

**Location:** `backend/package.json`, `frontend/package.json`

**Current CI Check:**
```yaml
- run: npm audit --omit=dev --audit-level=critical
```

**Finding:** CI fails on critical vulnerabilities. High-severity exceptions documented in `docs/security/dependency-exceptions.md`.

**Recommendation:** Review exception documentation before production.

---

## Recommendations Priority

### P1 (Before Production)

1. Run full test suite to verify FX-01 and FX-02 work as designed
2. Verify Sentry integration shows no PII (manual check)
3. Generate unique production JWT secrets (minimum 32 chars)
4. Review `docs/security/dependency-exceptions.md`

### P2 (Soon After Launch)

5. Add DLQ growth monitoring/alerting
6. Add circuit breaker for external service failures
7. Consider adding `@sentry/cloudflare` for Workers error tracking

### P3 (Later)

8. Evaluate httpOnly cookie for access token (B11)
9. Add manual DLQ requeue admin endpoint
10. Add Egyptian national ID to scrub patterns

---

## Verification Requirements

Before claiming security audit complete:

| Item | Evidence Required |
|------|-------------------|
| FX-01 effective | Test output showing 15 tests pass |
| FX-02 effective | Test output showing 38 tests pass |
| No PII in Sentry | Screenshot of Sentry dashboard after test error |
| Dependencies clean | `npm audit` output |
| Secrets secured | Confirmation secrets set via `wrangler secret put` |

---

**Audit Performed By:** Kiro AI  
**Audit Method:** Static code analysis  
**Limitations:** No runtime verification, no penetration testing, no dynamic analysis  
**Recommendation:** Conduct runtime security testing before production launch
