# RAWAQA Rollback and Recovery Procedures

**Document Version:** 1.0  
**Created:** 2026-12-19  
**Last Updated:** 2026-12-19  

---

## Overview

This document provides procedures for rolling back failed deployments and recovering from various failure scenarios.

### Recovery Time Objectives (RTO)

| Scenario | RTO Target | RPO Target |
|----------|------------|------------|
| Worker crash | < 1 minute | 0 (no data loss) |
| Bad deployment | < 15 minutes | 0 (no data loss) |
| Database issue | < 30 minutes | < 5 minutes |
| Full system failure | < 1 hour | < 5 minutes |

---

## Rollback Decision Criteria

### When to Rollback

**Immediate Rollback (Do Not Investigate First):**
- 500 errors > 10% of requests for > 2 minutes
- Payment processing completely broken
- Authentication completely broken
- Database connection failures > 50%

**Investigate First, Then Decide:**
- 500 errors 1-10% of requests
- Specific feature broken (non-critical)
- Performance degradation (latency > 2x normal)
- Intermittent errors

### Who Can Authorize Rollback

| Scenario | Authorization Required |
|----------|----------------------|
| Automated health check failure | Automatic (no approval needed) |
| Developer-initiated (staging) | None |
| Developer-initiated (production) | Team lead or on-call engineer |
| Database rollback | CTO or engineering lead |
| Full system recovery | CTO or engineering lead |

---

## Cloudflare Workers Rollback

### Procedure: Rollback API Worker

**Time Estimate:** 2-5 minutes

```bash
cd backend

# Step 1: List recent deployments
wrangler deployments list

# Output example:
# ID          Created At           State
# abc123      2024-12-19 10:30    ACTIVE
# def456      2024-12-19 09:00    SUPERSEDED
# ghi789      2024-12-18 15:00    SUPERSEDED

# Step 2: Rollback to previous version
wrangler rollback

# Or rollback to specific deployment
wrangler rollback --deployment-id def456
```

**Verification:**
```bash
# Check health immediately
curl -s https://noisy-sun-5690.nouribrahem207.workers.dev/health
# Expected: {"status":"ok"}

# Check database connectivity
curl -s https://noisy-sun-5690.nouribrahem207.workers.dev/health/ready
# Expected: {"status":"ready","database":"connected"}
```

### Procedure: Rollback Jobs Worker

**Time Estimate:** 2-5 minutes

```bash
cd backend

# List Jobs Worker deployments
wrangler deployments list --config wrangler.jobs.toml

# Rollback
wrangler rollback --config wrangler.jobs.toml
```

### Emergency: Disable Worker Completely

**Use Only If:** Rollback doesn't fix the issue and service is causing harm

```bash
# Disable API Worker (makes all API calls fail)
wrangler disable noisy-sun-5690

# To re-enable later
wrangler enable noisy-sun-5690
```

**Impact:** Frontend will show API errors. Use as absolute last resort.

---

## Database Rollback

### Option 1: Neon Point-in-Time Recovery (PITR)

**Time Estimate:** 5-15 minutes

**Best For:** Bad migration, data corruption, accidental deletion

```bash
# Step 1: Create recovery branch from timestamp BEFORE the issue
neon branch create \
  --name recovery-$(date +%Y%m%d-%H%M%S) \
  --parent main \
  --point-in-time "2024-12-19T10:00:00Z"

# Step 2: Get the new branch's connection string from Neon dashboard
# It will be: postgresql://...@ep-xxx-pooler.../neondb

# Step 3: Update Workers to use recovery branch
wrangler secret put DATABASE_URL
# Paste the new connection string

# Step 4: Redeploy Workers to pick up new secret
npm run cf:deploy
npm run cf:jobs:deploy  # If jobs enabled
```

**Verification:**
```bash
curl -s https://noisy-sun-5690.nouribrahem207.workers.dev/health/ready
```

### Option 2: Restore from pg_dump Backup

**Time Estimate:** 15-45 minutes (depends on database size)

**Best For:** Complete database restoration needed

```bash
# Step 1: Create a new Neon branch (or use existing recovery branch)
neon branch create --name restored-$(date +%Y%m%d)

# Step 2: Restore from backup
pg_restore -h $RECOVERY_HOST -U $USER -d $DATABASE backup.dump

# Step 3: Update Workers connection string (same as Option 1)
wrangler secret put DATABASE_URL
npm run cf:deploy
```

### Option 3: Revert Migration (Prisma)

**Time Estimate:** 5-10 minutes

**Best For:** Bad migration that hasn't been fully applied

```bash
cd backend

# Check migration status
DATABASE_URL=$PRODUCTION_DATABASE_URL npx prisma migrate status

# If migration is marked as failed, resolve:
DATABASE_URL=$PRODUCTION_DATABASE_URL npx prisma migrate resolve --rolled-back "migration_name"

# Then redeploy previous code version
git checkout previous-commit
npm run cf:deploy
```

**Warning:** Prisma doesn't have automatic down migrations. Manual SQL may be required.

---

## Frontend Rollback

### Procedure: Vercel Rollback

**Time Estimate:** 2-5 minutes

**Via Dashboard:**
1. Go to Vercel Project → Deployments
2. Find the last known good deployment
3. Click "..." menu → "Promote to Production"

**Via CLI:**
```bash
# List deployments
vercel ls rawaqa

# Promote specific deployment to production
vercel promote [deployment-url] --yes
```

### Procedure: Rollback via Git

```bash
# Find last known good commit
git log --oneline

# Revert to that commit
git revert HEAD --no-commit  # If only reverting latest
# OR
git reset --hard [good-commit-hash]  # Nuclear option

# Push to trigger redeploy
git push origin main --force  # Only if reset was used
# OR
git push origin main  # If revert was used
```

---

## Scenario-Based Recovery

### Scenario 1: API Worker Deployment Broke Something

**Symptoms:**
- 500 errors after deployment
- Features that worked before now fail
- Health check still passes (or partial pass)

**Procedure:**
1. **Confirm the issue is deployment-related:**
   ```bash
   wrangler tail noisy-sun-5690  # Check error logs
   ```

2. **Rollback Worker:**
   ```bash
   wrangler rollback
   ```

3. **Verify recovery:**
   ```bash
   curl -s https://noisy-sun-5690.nouribrahem207.workers.dev/health/ready
   ```

4. **Investigate in staging** before attempting redeploy

---

### Scenario 2: Database Migration Broke Something

**Symptoms:**
- Prisma errors about missing columns/tables
- Data looks wrong or missing
- Queries that worked before now fail

**Procedure:**
1. **Stop the bleeding - rollback Worker to pre-migration version:**
   ```bash
   wrangler rollback
   ```

2. **Assess database state:**
   ```bash
   DATABASE_URL=$PRODUCTION_DATABASE_URL npx prisma migrate status
   ```

3. **Choose recovery path:**
   - If migration partially applied: Neon PITR to before migration
   - If migration fully applied but code is incompatible: Keep DB, rollback code
   - If data corruption: Restore from backup

4. **Execute recovery** (see Database Rollback section above)

---

### Scenario 3: Payment Processing Broken

**Symptoms:**
- Kashier webhooks failing
- Payment status not updating
- Customers charged but orders not confirmed

**Procedure:**
1. **Disable online payments temporarily:**
   ```toml
   # In wrangler.toml, set:
   KASHIER_MODE = "disabled"  # Or remove credentials
   ```
   ```bash
   npm run cf:deploy
   ```

2. **Investigate webhook logs:**
   ```bash
   wrangler tail noisy-sun-5690 | grep -i webhook
   ```

3. **Check Kashier dashboard** for webhook delivery status

4. **If code issue:** Rollback worker
   **If Kashier issue:** Contact Kashier support

5. **Re-enable after fix confirmed**

---

### Scenario 4: Jobs Worker Failing

**Symptoms:**
- Emails not being sent
- Order notifications not processing
- DLQ filling up

**Procedure:**
1. **Check queue depths:**
   ```bash
   wrangler queues info rawaqa-jobs
   wrangler queues info rawaqa-jobs-dlq
   ```

2. **Check Jobs Worker logs:**
   ```bash
   wrangler tail rawaqa-jobs
   ```

3. **If worker is the issue - rollback:**
   ```bash
   wrangler rollback --config wrangler.jobs.toml
   ```

4. **If external service is down (SMTP, Odoo):**
   - Messages will retry automatically
   - Monitor DLQ growth
   - Fix external service or disable that notification type

5. **If DLQ is filling up:**
   - Messages are automatically moved after max retries
   - Investigate root cause before requeuing
   - Use admin API (when available) to requeue after fix

---

### Scenario 5: Complete Outage

**Symptoms:**
- Both API and Frontend down
- Database unreachable
- Multiple simultaneous failures

**Procedure:**
1. **Assess scope:**
   - Check Cloudflare status page
   - Check Neon status page
   - Check Vercel status page

2. **If provider outage:** Wait for provider, communicate to users

3. **If self-inflicted:**
   
   a. **Frontend recovery:**
   ```bash
   vercel promote [last-good-deployment] --yes
   ```
   
   b. **API recovery:**
   ```bash
   wrangler rollback
   ```
   
   c. **Database recovery:**
   ```bash
   neon branch create --name emergency --parent main --point-in-time "..."
   wrangler secret put DATABASE_URL
   npm run cf:deploy
   ```

4. **Post-recovery:**
   - Run full smoke test
   - Check data integrity
   - Review what went wrong

---

## Communication Templates

### Internal Alert

```
🚨 RAWAQA INCIDENT

Time: [timestamp]
Severity: [Critical/High/Medium]
Impact: [What's broken]
Current Status: [Investigating/Mitigating/Resolved]

Actions Taken:
- [List of actions]

Next Steps:
- [What's being done]

ETA: [When we expect resolution]
```

### Customer Communication (If Needed)

```
We're currently experiencing technical difficulties with [feature].

Our team is working to resolve this issue. We expect service to be 
restored within [timeframe].

We apologize for any inconvenience.

For urgent orders, please contact us at [phone/email].
```

---

## Post-Incident Checklist

After any rollback or recovery:

- [ ] Confirm all health checks pass
- [ ] Run smoke test suite
- [ ] Check error monitoring for new issues
- [ ] Check database integrity (if DB was involved)
- [ ] Review queue depths (if jobs involved)
- [ ] Update status page (if one exists)
- [ ] Notify stakeholders of resolution
- [ ] Schedule post-mortem (for significant incidents)
- [ ] Create ticket to fix root cause
- [ ] Update runbook if procedure was inadequate

---

## Emergency Contacts

| Role | Contact | Availability |
|------|---------|--------------|
| On-call Engineer | [TBD] | 24/7 |
| Engineering Lead | [TBD] | Business hours |
| Cloudflare Support | support.cloudflare.com | 24/7 |
| Neon Support | support@neon.tech | Business hours |
| Vercel Support | vercel.com/support | Business hours |
| Kashier Support | [TBD] | Business hours |

---

**Document Prepared By:** Kiro AI  
**Last Reviewed:** 2026-12-19  
**Next Review:** After first incident or monthly
