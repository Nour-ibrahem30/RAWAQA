# RAWAQA Production Deployment Runbook

**Document Version:** 1.0  
**Created:** 2026-12-19  
**Last Updated:** 2026-12-19  

---

## Overview

This runbook provides step-by-step procedures for deploying RAWAQA to production. Follow the sequence exactly - order matters for maintaining system integrity.

**Deployment Architecture:**
```
Vercel (Frontend) ──▶ Cloudflare Workers (API) ──▶ Neon PostgreSQL
                                │
                                ├──▶ Cloudflare Queues ──▶ Jobs Worker
                                ├──▶ Cloudinary (Images)
                                └──▶ Kashier (Payments)
```

---

## Pre-Deployment Checklist

### 1. Code Verification (Requires Shell)

```bash
# Backend
cd backend
npm ci
npm run test:unit        # All tests must pass
npm run test:integration # All tests must pass
npm run cf:typecheck     # No TypeScript errors
npm run cf:check         # API Worker bundle valid
npm run cf:jobs:check    # Jobs Worker bundle valid

# Frontend  
cd frontend
npm ci
npm run test             # All tests must pass
npm run build            # Production build succeeds
npm run lint             # No critical lint errors
```

**Gate:** Do not proceed if any verification fails.

### 2. Git Status Verification

```bash
cd /path/to/rawaqa
git status               # Working tree should be clean
git branch               # Verify on correct branch
git log --oneline -5     # Verify HEAD commit
```

### 3. Environment Preparation

**Generate production secrets:**
```bash
# Generate 64-character random secrets
node -e "console.log('JWT_ACCESS_SECRET=' + require('crypto').randomBytes(32).toString('base64url'))"
node -e "console.log('JWT_REFRESH_SECRET=' + require('crypto').randomBytes(32).toString('base64url'))"
```

**Save these securely** - you'll need them in deployment steps.

### 4. External Service Verification

| Service | Verification | Status |
|---------|--------------|--------|
| Neon | Dashboard accessible, database online | ☐ |
| Cloudflare | Account accessible, Workers enabled | ☐ |
| Vercel | Project accessible, deployments enabled | ☐ |
| Cloudinary | Credentials valid | ☐ |
| Kashier | Test credentials configured (if enabling payments) | ☐ |
| SMTP | Credentials valid, test email sent | ☐ |

---

## Deployment Procedure

### Phase 1: Database Preparation

**Time Estimate:** 15-30 minutes

#### Step 1.1: Create Database Backup

```bash
# Using Neon CLI or Dashboard
neon branch create --name backup-$(date +%Y%m%d) --parent main

# Or using pg_dump if direct access available
pg_dump -Fc -h $HOST -U $USER -d $DATABASE > backup_$(date +%Y%m%d_%H%M%S).dump
```

**Verification:** Confirm backup branch/file exists before proceeding.

#### Step 1.2: Check Migration Status

```bash
cd backend

# Check current migration state
DATABASE_URL=$PRODUCTION_DATABASE_URL npx prisma migrate status
```

**Expected Output:** Either "up to date" or list of pending migrations.

#### Step 1.3: Apply Migrations (If Needed)

```bash
# Dry run first
DATABASE_URL=$PRODUCTION_DATABASE_URL npx prisma migrate diff \
  --from-config-datasource --to-schema prisma/schema.prisma --script

# If dry run looks correct, apply
DATABASE_URL=$PRODUCTION_DATABASE_URL npx prisma migrate deploy
```

**Gate:** Verify migrations applied successfully before proceeding.

#### Step 1.4: Verify Schema State

```bash
# Should show no drift (or only expected color column)
DATABASE_URL=$PRODUCTION_DATABASE_URL npx prisma migrate diff \
  --from-config-datasource --to-schema prisma/schema.prisma --script
```

---

### Phase 2: Backend Deployment (API Worker)

**Time Estimate:** 10-15 minutes

#### Step 2.1: Set Production Secrets

```bash
cd backend

# Required secrets
wrangler secret put DATABASE_URL
# Paste the production Neon connection string

wrangler secret put JWT_ACCESS_SECRET
# Paste the generated secret (minimum 32 chars)

wrangler secret put JWT_REFRESH_SECRET  
# Paste the generated secret (different from above)

# Optional secrets (if enabling features)
wrangler secret put SMTP_HOST
wrangler secret put SMTP_PORT
wrangler secret put SMTP_USER
wrangler secret put SMTP_PASS
wrangler secret put SMTP_FROM

wrangler secret put KASHIER_SECRET_KEY
wrangler secret put KASHIER_PAYMENT_API_KEY

wrangler secret put SENTRY_DSN
```

#### Step 2.2: Deploy API Worker

```bash
cd backend
npm run cf:deploy
```

**Expected Output:**
```
Uploaded rawaqa-api (1.23 sec)
Published rawaqa-api (0.42 sec)
  https://noisy-sun-5690.nouribrahem207.workers.dev
```

#### Step 2.3: Verify API Worker Health

```bash
# Basic health
curl -s https://noisy-sun-5690.nouribrahem207.workers.dev/health
# Expected: {"status":"ok"}

# Database connectivity
curl -s https://noisy-sun-5690.nouribrahem207.workers.dev/health/ready
# Expected: {"status":"ready","database":"connected"}
```

**Gate:** Both health checks must return success before proceeding.

---

### Phase 3: Jobs Worker Deployment (Optional)

**Time Estimate:** 15-20 minutes

**Skip this phase if not enabling background jobs yet.**

#### Step 3.1: Create Queues

```bash
# Production queues
wrangler queues create rawaqa-jobs
wrangler queues create rawaqa-jobs-dlq

# Verify creation
wrangler queues list
```

#### Step 3.2: Set Jobs Worker Secrets

```bash
cd backend

# Same secrets as API Worker (use wrangler.jobs.toml context)
wrangler secret put DATABASE_URL --config wrangler.jobs.toml
wrangler secret put JWT_ACCESS_SECRET --config wrangler.jobs.toml
wrangler secret put JWT_REFRESH_SECRET --config wrangler.jobs.toml
wrangler secret put SMTP_HOST --config wrangler.jobs.toml
wrangler secret put SMTP_PORT --config wrangler.jobs.toml
wrangler secret put SMTP_USER --config wrangler.jobs.toml
wrangler secret put SMTP_PASS --config wrangler.jobs.toml
```

#### Step 3.3: Deploy Jobs Worker

```bash
npm run cf:jobs:deploy
```

#### Step 3.4: Enable Dispatch

**In wrangler.toml**, change:
```toml
JOBS_DISPATCH_ENABLED = "true"
```

Then redeploy API Worker:
```bash
npm run cf:deploy
```

#### Step 3.5: Verify Jobs Processing

```bash
# Monitor queue consumer logs
wrangler tail rawaqa-jobs

# In another terminal, trigger a test job (e.g., complete a test order)
```

---

### Phase 4: Frontend Deployment

**Time Estimate:** 5-10 minutes (automatic via Git)

#### Step 4.1: Set Environment Variables (Vercel Dashboard)

Navigate to Vercel Project → Settings → Environment Variables:

| Variable | Value | Environment |
|----------|-------|-------------|
| `NEXT_PUBLIC_API_URL` | `https://noisy-sun-5690.nouribrahem207.workers.dev/api` | Production |
| `NEXT_PUBLIC_SITE_URL` | `https://rawaqa-ruby.vercel.app` | Production |
| `NEXT_PUBLIC_IMAGE_STORAGE` | `cloudinary` | Production |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | `[your-google-client-id]` | Production (if enabling) |

#### Step 4.2: Trigger Deployment

**Option A: Git Push (Automatic)**
```bash
git push origin main
```

**Option B: Manual Redeploy (Vercel Dashboard)**
- Navigate to Deployments
- Click "Redeploy" on latest

#### Step 4.3: Verify Frontend

```bash
# Homepage loads
curl -s -o /dev/null -w "%{http_code}" https://rawaqa-ruby.vercel.app
# Expected: 200

# Check in browser
# - Homepage renders
# - Products load
# - Language switching works
```

---

### Phase 5: Post-Deployment Verification

**Time Estimate:** 15-30 minutes

#### Step 5.1: Smoke Test Checklist

| Test | Procedure | Expected Result | Status |
|------|-----------|-----------------|--------|
| Homepage | Load `https://rawaqa-ruby.vercel.app` | Renders without errors | ☐ |
| Product List | Navigate to shop | Products display with images | ☐ |
| Product Detail | Click a product | Full details, images load | ☐ |
| Add to Cart | Add item | Cart updates | ☐ |
| View Cart | Click cart icon | Items displayed correctly | ☐ |
| Registration | Create new account | Success, can login | ☐ |
| Login | Login with account | Success, session established | ☐ |
| Checkout (COD) | Complete COD order | Order confirmation | ☐ |
| Admin Login | Login as admin | Admin dashboard loads | ☐ |
| Order Management | View orders as admin | Orders displayed | ☐ |

#### Step 5.2: Error Monitoring Check (If Sentry Enabled)

1. Trigger a test error:
```bash
curl https://noisy-sun-5690.nouribrahem207.workers.dev/api/debug/error
```

2. Check Sentry dashboard:
   - Error appears
   - No PII visible (FX-01 verification)
   - Stack trace present

#### Step 5.3: Performance Baseline

```bash
# API latency
curl -w "@curl-format.txt" -o /dev/null -s https://noisy-sun-5690.nouribrahem207.workers.dev/health

# Expected: < 200ms first byte
```

---

## Deployment Verification Summary

Before considering deployment complete:

| Checkpoint | Evidence | Verified |
|------------|----------|----------|
| Database migrated | `prisma migrate status` shows "up to date" | ☐ |
| API health | `/health` returns 200 | ☐ |
| Database connected | `/health/ready` returns "connected" | ☐ |
| Frontend loads | Homepage renders | ☐ |
| Smoke tests pass | All checklist items green | ☐ |
| Error monitoring | Test error appears in Sentry (if enabled) | ☐ |
| No PII leakage | Sentry event has no personal data | ☐ |

---

## Deployment Timing

**Recommended Window:** Low-traffic period (early morning or late night Egypt time)

**Estimated Duration:**
- Minimal deployment (API + Frontend): 30-45 minutes
- Full deployment (including Jobs): 60-90 minutes

**Communication:**
- Notify team before starting
- Update status page if available
- Send completion notification

---

## Post-Deployment Monitoring

### First 24 Hours

Monitor these metrics:
- Error rate (Sentry or Cloudflare dashboard)
- API latency (Cloudflare analytics)
- Database connections (Neon dashboard)
- Queue depth (Cloudflare dashboard, if enabled)

### Alert Thresholds

| Metric | Warning | Critical |
|--------|---------|----------|
| Error rate | > 1% | > 5% |
| P95 latency | > 500ms | > 2000ms |
| DB connections | > 80% | > 95% |
| DLQ depth | > 10 | > 50 |

---

## Troubleshooting

### API Worker Won't Start

```bash
# Check deployment logs
wrangler tail noisy-sun-5690

# Verify secrets are set
wrangler secret list
```

**Common causes:**
- Missing required secret
- Invalid DATABASE_URL format
- Prisma client not generated

### Database Connection Fails

```bash
# Test connection directly
psql $DATABASE_URL -c "SELECT 1"
```

**Common causes:**
- IP not allowlisted (Neon → Settings → IP Allow)
- Connection string uses wrong endpoint (use pooler endpoint)
- SSL mode incorrect

### Frontend Shows API Errors

1. Check browser console for CORS errors
2. Verify `NEXT_PUBLIC_API_URL` is correct
3. Check API Worker logs for actual error

**Common causes:**
- Wrong API URL in env
- API Worker not deployed
- CORS headers missing

---

## Appendix: Command Reference

```bash
# Backend deployment
npm run cf:deploy           # Deploy API Worker
npm run cf:jobs:deploy      # Deploy Jobs Worker
npm run cf:check            # Validate API Worker bundle
npm run cf:jobs:check       # Validate Jobs Worker bundle

# Secrets management
wrangler secret put NAME    # Set secret
wrangler secret list        # List secrets (names only)
wrangler secret delete NAME # Remove secret

# Monitoring
wrangler tail WORKER_NAME   # Stream logs
wrangler deployments list   # List deployments

# Database
npx prisma migrate status   # Check migration state
npx prisma migrate deploy   # Apply pending migrations
npx prisma db pull          # Introspect existing DB

# Queues
wrangler queues create NAME # Create queue
wrangler queues list        # List queues
wrangler queues delete NAME # Delete queue
```

---

**Runbook Prepared By:** Kiro AI  
**Last Tested:** Not yet tested (pending shell access)  
**Next Review:** After first production deployment
