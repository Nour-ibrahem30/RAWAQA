# RAWAQA Production Readiness Plan

**Document Version:** 1.0  
**Created:** 2026-12-19  
**Last Updated:** 2026-12-19  
**Status:** DRAFT - PENDING VERIFICATION  

---

## Executive Summary

RAWAQA is an Egyptian e-commerce platform for bean bags, currently at **STAGING READY WITH DOCUMENTED LIMITATIONS**. This plan details the work required to reach **PRODUCTION READY — VERIFIED WITH EVIDENCE** status.

### Current Readiness Assessment

| Component | Status | Blocking Issues |
|-----------|--------|-----------------|
| Backend API Worker | ⚠️ Ready | Migration drift, secrets not deployed |
| Jobs Worker | ⚠️ Ready | Not deployed, dispatch disabled |
| Frontend | ✅ Ready | None |
| Database (Neon) | ⚠️ Ready | Migration drift reconciliation needed |
| Payments (Kashier) | ⚠️ Ready | Credentials not configured |
| Email (SMTP) | ❌ Not Ready | Provider not selected |
| Error Monitoring (Sentry) | ❌ Optional | DSN not configured |

### Critical Blockers (P0)

1. **Migration Drift** - `products.color` TEXT vs `colors` TEXT[] mismatch
2. **Missing Tables** - 5 tables in schema not in init migration (may be in separate migrations)
3. **Jobs Worker** - Not deployed, `JOBS_DISPATCH_ENABLED=false`
4. **Production Secrets** - JWT secrets, SMTP, Kashier credentials not set

---

## Phase 1: Pre-Production Preparation (No Deployment)

### 1.1 Code Verification [REQUIRES SHELL]

Tasks requiring shell execution (blocked until shell works):

```bash
# Backend verification
cd backend
npm run test:unit          # Verify FX-01 (15 tests) + FX-02 (22 tests)
npm run test:integration   # Verify database operations
npm run cf:typecheck       # Verify Worker compatibility
npm run cf:check           # Verify API Worker bundles
npm run cf:jobs:check      # Verify Jobs Worker bundles

# Frontend verification
cd frontend
npm run test               # Vitest unit tests
npm run build              # Production build
npm run lint               # ESLint check
```

### 1.2 Database Migration Reconciliation

**Current State (from code review):**

Schema defines:
```prisma
colors String[] @default([])
```

Init migration has:
```sql
"color" TEXT
```

**Reconciliation Strategy:**

1. **Query production database** to determine actual schema state
2. **Create reconciliation migration** (if needed):
   ```sql
   -- Add colors array column
   ALTER TABLE products ADD COLUMN IF NOT EXISTS "colors" TEXT[] DEFAULT '{}';
   
   -- Migrate existing color data
   UPDATE products SET "colors" = CASE 
     WHEN "color" IS NOT NULL AND "color" != '' THEN ARRAY["color"]
     ELSE '{}'
   END WHERE "colors" = '{}';
   
   -- Keep old column for safety (remove in separate migration later)
   ```

3. **Verify categories.imageAlt** exists:
   ```sql
   ALTER TABLE categories ADD COLUMN IF NOT EXISTS "imageAlt" TEXT;
   ```

4. **Backup before ANY migration:**
   - Neon branch point-in-time
   - Products table CSV export
   - Full pg_dump

### 1.3 Security Secrets Generation

Generate unique production secrets (DO NOT commit):

```bash
# Generate 64-character random secrets
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Required secrets:
| Secret | Location | Notes |
|--------|----------|-------|
| `JWT_ACCESS_SECRET` | Cloudflare Worker | Minimum 32 chars, unique |
| `JWT_REFRESH_SECRET` | Cloudflare Worker | Different from access secret |
| `DATABASE_URL` | Cloudflare Worker | Neon pooled connection string |
| `SMTP_PASS` | Cloudflare Worker | From email provider |
| `KASHIER_SECRET_KEY` | Cloudflare Worker | From Kashier dashboard |
| `KASHIER_PAYMENT_API_KEY` | Cloudflare Worker | From Kashier dashboard |

---

## Phase 2: Staging Deployment

### 2.1 Database Staging Setup

1. Create Neon staging branch from production:
   ```bash
   neon branch create --name staging --parent main
   ```

2. Apply migrations to staging:
   ```bash
   cd backend
   DATABASE_URL=$STAGING_DATABASE_URL npx prisma migrate deploy
   ```

3. Verify schema matches:
   ```bash
   npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma
   ```

### 2.2 Workers Staging Deployment

1. Deploy API Worker:
   ```bash
   cd backend
   npm run cf:deploy  # Uses wrangler.toml
   ```

2. Create staging queues:
   ```bash
   wrangler queues create rawaqa-jobs-staging
   wrangler queues create rawaqa-jobs-dlq-staging
   ```

3. Deploy Jobs Worker:
   ```bash
   npm run cf:jobs:deploy  # Uses wrangler.jobs.toml
   ```

4. Set staging secrets:
   ```bash
   wrangler secret put DATABASE_URL --env staging
   wrangler secret put JWT_ACCESS_SECRET --env staging
   wrangler secret put JWT_REFRESH_SECRET --env staging
   ```

### 2.3 Staging Verification Checklist

- [ ] Health endpoint returns 200: `GET /health`
- [ ] Database connectivity: `GET /health/ready`
- [ ] Auth flow: Register → Login → Refresh → Logout
- [ ] Product listing: `GET /api/products`
- [ ] Cart operations: Add → Update → Remove
- [ ] Order creation (COD): Complete checkout flow
- [ ] Google OAuth (if configured): Sign-in flow

---

## Phase 3: Integration Testing

### 3.1 Kashier Payment Integration

**Prerequisites:**
- Kashier test account created
- Webhook URL registered: `https://[worker-url]/api/webhooks/kashier`
- Test credentials set in Worker secrets

**Test Cases:**
1. **Payment initiation** - Create order, redirect to Kashier
2. **Successful payment** - Complete test card payment
3. **Failed payment** - Use failure test card
4. **Webhook delivery** - Verify status update
5. **Duplicate webhook** - Send same webhook twice, verify idempotency

### 3.2 Background Jobs Testing

**Prerequisites:**
- Jobs Worker deployed
- Queues created
- `JOBS_DISPATCH_ENABLED=true` on staging

**Test Cases:**
1. **OrderPaid dispatch** - Complete payment, verify job queued
2. **Email notification** - Verify order confirmation email sent
3. **Retry behavior** - Force failure, verify retry
4. **DLQ handling** - Exceed retries, verify DLQ entry
5. **Cron jobs** - Verify scheduled jobs execute

### 3.3 Google OAuth Testing

**Prerequisites:**
- Google Cloud project configured
- Client ID set in both backend and frontend
- Authorized origins and redirect URIs configured

**Rollout Order:**
1. Set `GOOGLE_NONCE_REQUIRED=false`
2. Deploy frontend with Google Sign-in
3. Test sign-in flow
4. Set `GOOGLE_NONCE_REQUIRED=true`
5. Test nonce-validated sign-in

---

## Phase 4: Production Deployment

### 4.1 Pre-Deployment Checklist

- [ ] All staging tests pass
- [ ] Database backup taken
- [ ] Rollback plan documented
- [ ] On-call engineer identified
- [ ] Monitoring dashboard ready
- [ ] Customer support notified

### 4.2 Production Deployment Sequence

**Order matters - follow exactly:**

1. **Database** (if migrations pending):
   ```bash
   # Backup first
   pg_dump -Fc ... > backup_$(date +%Y%m%d_%H%M%S).dump
   
   # Apply migrations
   DATABASE_URL=$PRODUCTION_DATABASE_URL npx prisma migrate deploy
   ```

2. **API Worker**:
   ```bash
   cd backend
   npm run cf:deploy
   ```

3. **Jobs Worker** (if enabling background jobs):
   ```bash
   wrangler queues create rawaqa-jobs
   wrangler queues create rawaqa-jobs-dlq
   npm run cf:jobs:deploy
   ```

4. **Frontend** (automatic via Vercel Git integration)

### 4.3 Post-Deployment Verification

```bash
# Health checks
curl https://[production-worker-url]/health
curl https://[production-worker-url]/health/ready

# Smoke tests (manual)
# - Load homepage
# - Browse products
# - Add to cart
# - Attempt checkout (stop before payment)
# - Admin login
```

---

## Phase 5: Post-Launch Monitoring

### 5.1 Sentry Setup (Optional but Recommended)

1. Create Sentry project
2. Set `SENTRY_DSN` in Worker secrets
3. Trigger test error
4. Verify no PII in Sentry dashboard (FX-01 validation)

### 5.2 Monitoring Thresholds

| Metric | Warning | Critical |
|--------|---------|----------|
| Error rate | > 1% | > 5% |
| P95 latency | > 500ms | > 2000ms |
| DLQ depth | > 10 | > 50 |
| DB connection errors | > 1/min | > 10/min |

### 5.3 Alerting Configuration

Recommended alerts:
- New error types in Sentry
- Payment webhook failures
- DLQ growth
- Worker invocation errors (Cloudflare dashboard)

---

## Appendix A: Risk Register

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| Migration drift causes data loss | Medium | High | Backup before migration, test on staging |
| Kashier webhook replay | Low | Medium | Idempotent processing via WebhookEvent table |
| Jobs Worker crash | Low | Medium | DLQ captures failed jobs, Cloudflare auto-restarts |
| Database connection exhaustion | Low | High | Neon pooler, connection limits in env |
| PII leak to Sentry | Low | High | FX-01 scrubbing, verified by tests |

## Appendix B: Rollback Procedures

### Worker Rollback
```bash
# List recent deployments
wrangler deployments list

# Rollback to previous
wrangler rollback
```

### Database Rollback
1. **Point-in-Time Recovery** (Neon):
   - Create branch from timestamp before migration
   - Switch connection strings
   - Redeploy workers

2. **Backup Restore**:
   ```bash
   pg_restore -h $HOST -U $USER -d $DATABASE backup.dump
   ```

## Appendix C: Verification Evidence Requirements

Before claiming PRODUCTION READY, provide evidence for:

| Claim | Required Evidence |
|-------|-------------------|
| Tests pass | Terminal output showing all tests pass |
| Migration safe | Prisma migrate diff showing no unexpected drift |
| Health checks pass | curl output showing 200 responses |
| Payments work | Kashier test transaction ID and webhook log |
| Jobs work | Queue consumer log showing successful dispatch |
| FX-01 effective | Sentry dashboard screenshot with no PII visible |
| FX-02 effective | Log showing dispatch rejection when disabled |

---

**Document Prepared By:** Kiro AI  
**Verification Status:** Code analysis complete. Shell execution pending for test verification.
