# RAWAQA Production Readiness: Owner Action Checklist

**Last Updated:** 2026-12-04  
**Current Status:** NOT PRODUCTION READY

---

## Immediate Actions (Before Any Deployment)

### 1. Free Disk Space ⚠️ CRITICAL

Your development machine has **0 GB free disk space**. This blocks all npm operations.

```powershell
# Check current space
Get-PSDrive C | Select-Object Free

# Clear npm cache
npm cache clean --force

# Find large files to delete
Get-ChildItem -Path "C:\Users\$env:USERNAME" -Recurse -File | 
  Sort-Object Length -Descending | 
  Select-Object -First 20 FullName, @{N='Size(MB)';E={[math]::Round($_.Length/1MB,2)}}
```

**Target:** At least 2 GB free

### 2. Run Full Verification Suite

After freeing disk space:

```powershell
# Backend
cd c:\Users\nouri\Desktop\Client\RAWAQA\backend
npm ci
npm run test:unit        # Should: 340 tests pass
npm run test:integration # Requires: DATABASE_URL_TEST
npm run cf:check
npm run cf:jobs:check

# Frontend
cd c:\Users\nouri\Desktop\Client\RAWAQA\frontend
npm ci
npm run test            # Should: 32 tests pass
npm run build
```

### 3. Generate JWT Secrets

```powershell
# Generate secure random secrets
node -e "console.log('JWT_ACCESS_SECRET:', require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('JWT_REFRESH_SECRET:', require('crypto').randomBytes(32).toString('hex'))"

# Store secrets in Cloudflare Workers
cd c:\Users\nouri\Desktop\Client\RAWAQA\backend
npx wrangler secret put JWT_ACCESS_SECRET
npx wrangler secret put JWT_REFRESH_SECRET
```

### 4. Create Cloudflare Queues

```powershell
cd c:\Users\nouri\Desktop\Client\RAWAQA\backend

# Production queues
npx wrangler queues create rawaqa-jobs
npx wrangler queues create rawaqa-jobs-dlq

# Staging queues (optional)
npx wrangler queues create rawaqa-jobs-staging
npx wrangler queues create rawaqa-jobs-dlq-staging
```

---

## Service Setup Checklist

### Required Services

| # | Service | Action | Time | Status |
|---|---------|--------|------|--------|
| 1 | **Neon** | Create project, get DATABASE_URL | 5 min | ⬜ |
| 2 | **Cloudflare** | Set DATABASE_URL secret | 5 min | ⬜ |
| 3 | **Cloudflare** | Set JWT secrets (above) | 5 min | ⬜ |
| 4 | **Cloudflare** | Create queues (above) | 5 min | ⬜ |
| 5 | **Vercel** | Connect GitHub repo | 15 min | ⬜ |
| 6 | **Vercel** | Set NEXT_PUBLIC_API_URL | 5 min | ⬜ |

### For Online Payments (Optional at Launch)

| # | Service | Action | Time | Status |
|---|---------|--------|------|--------|
| 7 | **Kashier** | Register merchant account | 1 hour | ⬜ |
| 8 | **Kashier** | Complete KYC | 1-5 days | ⬜ |
| 9 | **Kashier** | Get test keys | 10 min | ⬜ |
| 10 | **Cloudflare** | Set KASHIER_* secrets | 10 min | ⬜ |
| 11 | **Cloudflare** | Set KASHIER_MODE=test | 5 min | ⬜ |
| 12 | | Test payment flow | 30 min | ⬜ |
| 13 | **Kashier** | Switch to live mode | 1-5 days | ⬜ |

### For Email Notifications

| # | Service | Action | Time | Status |
|---|---------|--------|------|--------|
| 14 | **SendGrid/Mailgun** | Create account | 10 min | ⬜ |
| 15 | | Get API credentials | 5 min | ⬜ |
| 16 | **Cloudflare** | Set SMTP_* secrets | 10 min | ⬜ |
| 17 | | Send test email | 10 min | ⬜ |

### For Social Login

| # | Service | Action | Time | Status |
|---|---------|--------|------|--------|
| 18 | **Google Cloud** | Create OAuth consent screen | 20 min | ⬜ |
| 19 | | Create OAuth credentials | 10 min | ⬜ |
| 20 | **Cloudflare** | Set GOOGLE_* secrets | 5 min | ⬜ |
| 21 | | Test Google sign-in | 15 min | ⬜ |

---

## Deployment Sequence

### Stage 1: Staging Deployment

```powershell
# 1. Deploy API Worker to staging
cd c:\Users\nouri\Desktop\Client\RAWAQA\backend
npm run cf:deploy  # or: npx wrangler deploy --env staging

# 2. Deploy Jobs Worker (dispatch OFF)
npm run cf:jobs:deploy  # or: npx wrangler deploy --config wrangler.jobs.toml --env staging

# 3. Apply migrations to staging database
npx prisma migrate deploy

# 4. Test health endpoint
curl https://noisy-sun-5690.nouribrahem207.workers.dev/health

# 5. Run one test payment (Kashier test mode)
# Use test card: 4111111111111111
```

### Stage 2: Production Deployment

Only after staging verification:

```powershell
# 1. Set production DATABASE_URL
npx wrangler secret put DATABASE_URL

# 2. Apply migrations to production
DATABASE_URL="<production_url>" npx prisma migrate deploy

# 3. Deploy API Worker
npx wrangler deploy

# 4. Deploy Jobs Worker (dispatch still OFF)
npx wrangler deploy --config wrangler.jobs.toml

# 5. Verify health
curl https://<production-domain>/health/ready

# 6. Enable jobs (after backlog review)
# Set OUTBOX_DISPATCH_NOT_BEFORE and JOBS_DISPATCH_ENABLED=true
```

---

## Verification Evidence to Collect

Before declaring production ready, capture:

| Evidence | Command | Status |
|----------|---------|--------|
| Unit test output | `npm run test:unit 2>&1 > test-unit.log` | ⬜ |
| Integration test output | `npm run test:integration 2>&1 > test-int.log` | ⬜ |
| TypeScript check | `npm run cf:typecheck 2>&1 > typecheck.log` | ⬜ |
| Worker dry-run | `npm run cf:check 2>&1 > worker-check.log` | ⬜ |
| Jobs Worker dry-run | `npm run cf:jobs:check 2>&1 > jobs-check.log` | ⬜ |
| Migration diff | `npx prisma migrate diff --from-url=... --to-schema=prisma/schema.prisma` | ⬜ |
| Health endpoint | `curl https://<domain>/health/ready` | ⬜ |
| Kashier test payment | Transaction ID from webhook | ⬜ |
| Email test | Delivery confirmation | ⬜ |

---

## Cost Summary

### Minimum Viable (Free Tier)
- Neon Free: $0
- Workers Free: $0
- Queues Free: $0
- Vercel Hobby: $0
- **Total: $0/month** + payment fees

### Early Production (~500 orders/month)
- Neon Launch: $19
- Workers Paid: $5
- **Total: $24/month** + ~$135 payment fees

### Growth Phase (~5000 orders/month)
- Neon Scale: $69
- Workers Paid: $5
- Vercel Pro: $20
- Sentry Team: $26
- **Total: ~$150/month** + ~$1,500 payment fees

---

## Support Contacts

| Service | Support URL |
|---------|-------------|
| Neon | https://neon.tech/docs |
| Cloudflare | https://developers.cloudflare.com/workers/ |
| Kashier | https://kashier.io/contact |
| Vercel | https://vercel.com/help |

---

**Document Prepared By:** Kiro AI  
**Purpose:** Step-by-step owner actions for production deployment
