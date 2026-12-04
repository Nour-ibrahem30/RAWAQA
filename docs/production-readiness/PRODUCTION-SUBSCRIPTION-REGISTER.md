# RAWAQA Production Subscription Register

**Document Version:** 1.0  
**Created:** 2026-12-19  
**Last Updated:** 2026-12-19  

---

## Subscription Summary

### Monthly Cost Estimates (Corrected)

| Scenario | Infrastructure | Payment Fees | Total |
|----------|---------------|--------------|-------|
| **MVP Launch (Free Tier)** | $0 | 2.5% + 2 EGP/order | **$0 + fees** |
| **Early Production (~500 orders/mo)** | $24 | ~$110-135* | **~$134-159/mo** |
| **Growth (~5000 orders/mo)** | $145-194 | ~$1,250-1,500* | **~$1,395-1,694/mo** |

*Payment fees assume 50-60% online payment rate at 800-1000 EGP avg order value.

### Fee Calculation Formula
```
Payment Fees = Orders × Online% × (OrderValue × 2.5% + 2 EGP)
Example: 500 orders × 50% × (1000 × 0.025 + 2) = 250 × 27 = 6,750 EGP (~$135)
```

---

## Detailed Service Pricing

### 1. Neon PostgreSQL

**Provider URL:** https://neon.tech/pricing

| Tier | Storage | Compute | Branches | Price | Notes |
|------|---------|---------|----------|-------|-------|
| Free | 512 MB | 0.25 vCPU shared | 10 | $0/mo | Good for MVP |
| Launch | 10 GB | 1 vCPU | 500 | $19/mo | Early production |
| Scale | 50 GB | Autoscale (0-4 vCPU) | 500 | $69/mo | Growth phase |
| Business | 500 GB | Autoscale (0-10 vCPU) | 5000 | $700/mo | Enterprise |

**Free Tier Limits:**
- 512 MB storage
- 190 compute hours/month
- 1 project, 10 branches
- 5 GB data transfer

**Recommended:** Start with Free, upgrade to Launch ($19/mo) when exceeding 512 MB

---

### 2. Cloudflare Workers

**Provider URL:** https://developers.cloudflare.com/workers/platform/pricing/

| Plan | Requests Included | CPU Time | Price | Notes |
|------|-------------------|----------|-------|-------|
| Free | 100,000/day | 10ms/request | $0 | Development/low traffic |
| Paid | 10M/month | 30ms avg | $5/mo | Production baseline |
| Paid Overage | +1M requests | - | +$0.30 | Per additional million |

**Additional Costs:**
- Hyperdrive: $5/mo (included in Workers Paid)
- KV Storage: $5/mo for 1GB (not currently used)

**Recommended:** Workers Paid ($5/mo) for production reliability

---

### 3. Cloudflare Queues

**Provider URL:** https://developers.cloudflare.com/queues/platform/pricing/

| Tier | Operations Included | Price |
|------|---------------------|-------|
| Free | 1,000,000/month | $0 |
| Overage | +1M operations | $0.40 |

**Operations Defined:**
- 1 message = 1 operation (send, receive, ack)
- Batch of 10 = 10 operations

**Estimate for 500 orders/mo:**
- ~1,500 queue operations (3 per order)
- Well within free tier

**Recommended:** Free tier sufficient for most use cases

---

### 4. Cloudflare R2

**Provider URL:** https://developers.cloudflare.com/r2/pricing/

| Resource | Free Tier | Paid Rate |
|----------|-----------|-----------|
| Storage | 10 GB | $0.015/GB-month |
| Class A Ops (write) | 1M/month | $4.50/M |
| Class B Ops (read) | 10M/month | $0.36/M |
| Egress | 10 GB/month | **Free** (always) |

**Estimate for 500 orders/mo:**
- ~100 images uploaded/month
- ~500 MB storage/month
- Well within free tier

**Recommended:** Free tier, then ~$5-20/mo at scale

---

### 5. Vercel

**Provider URL:** https://vercel.com/pricing

| Plan | Bandwidth | Build Minutes | Serverless | Price | Notes |
|------|-----------|---------------|------------|-------|-------|
| Hobby | 100 GB | 6000/mo | 100 GB-hrs | $0 | Personal projects |
| Pro | 1 TB | Unlimited | 1000 GB-hrs | $20/mo | Commercial use |
| Enterprise | Custom | Custom | Custom | Custom | Large teams |

**Free Tier Limits:**
- 100 GB bandwidth/month
- 6000 build minutes/month
- 1 concurrent build

**Recommended:** Hobby for MVP, Pro ($20/mo) for production

---

### 6. Cloudinary

**Provider URL:** https://cloudinary.com/pricing

| Plan | Credits | Storage | Bandwidth | Transformations | Price |
|------|---------|---------|-----------|-----------------|-------|
| Free | 25/mo | ~25 GB | ~25 GB | ~25K | $0 |
| Plus | 225/mo | ~225 GB | ~225 GB | ~225K | $89/mo |
| Advanced | 450/mo | ~450 GB | ~450 GB | ~450K | $224/mo |

**Credit System:** 1 credit ≈ 1 GB storage OR 1 GB bandwidth OR 1000 transformations

**Current Usage:** Unknown (requires dashboard access)

**Recommended:** Free tier initially, migrate to R2 for cost savings

---

### 7. Kashier (Payments)

**Provider URL:** https://kashier.io/pricing (Egypt-specific)

| Fee Type | Amount | Notes |
|----------|--------|-------|
| Transaction Fee | 2.5% + 2 EGP | Per successful payment |
| Monthly Fee | $0 | No subscription |
| Setup Fee | $0 | Free registration |
| Chargeback Fee | 100 EGP | Per dispute |
| Refund Fee | None | Original fee not returned |

**Example Calculations:**

| Order Value | Transaction Fee | Net to Merchant |
|-------------|-----------------|-----------------|
| 500 EGP | 14.5 EGP (2.9%) | 485.5 EGP |
| 1,000 EGP | 27 EGP (2.7%) | 973 EGP |
| 2,000 EGP | 52 EGP (2.6%) | 1,948 EGP |

**Monthly Estimate (500 orders, avg 1000 EGP):**
- Total GMV: 500,000 EGP
- Payment fees: ~13,500 EGP (~$270 USD)

---

### 8. Google OAuth

**Provider URL:** https://console.cloud.google.com

| Feature | Price |
|---------|-------|
| OAuth 2.0 | Free |
| Identity Platform | Free (up to 50K MAU) |

**Recommendation:** Free, no cost concerns

---

### 9. Sentry (Error Monitoring)

**Provider URL:** https://sentry.io/pricing

| Plan | Events/Month | Team Size | Price | Notes |
|------|--------------|-----------|-------|-------|
| Developer | 5,000 | 1 | $0 | Side projects |
| Team | 50,000 | Unlimited | $26/mo | Small teams |
| Business | 100,000 | Unlimited | $80/mo | Growing apps |
| Enterprise | Custom | Unlimited | Custom | Large orgs |

**Recommended:** Developer (free) initially, Team ($26/mo) when needed

---

### 10. Email (SMTP)

**Provider Options:**

| Provider | Free Tier | First Paid Tier | Notes |
|----------|-----------|-----------------|-------|
| **SendGrid** | 100/day (forever) | $19.95/mo (50K) | Most popular |
| **Mailgun** | 1,000/mo (3 months) | $15/mo (10K) | Good deliverability |
| **AWS SES** | 62K/mo (from EC2) | $0.10/1K | Cheapest at scale |
| **Postmark** | None | $15/mo (10K) | Best deliverability |
| **Gmail SMTP** | 500/day | N/A | Personal use only |

**Recommended:** SendGrid free tier, then $15-20/mo for production

---

### 11. Vonage (SMS) - Optional

**Provider URL:** https://www.vonage.com/pricing/

| Region | Price per SMS |
|--------|---------------|
| Egypt (MO) | $0.0075 |
| Egypt (MT) | $0.0463 |

**Estimate (500 orders, 2 SMS each):**
- 1,000 SMS × $0.05 = ~$50/mo

**Recommendation:** Disable until needed

---

### 12. Odoo (ERP) - Optional

**Provider URL:** https://www.odoo.com/pricing

If client has existing Odoo:
- No additional cost for API access
- May require service account setup

If new Odoo needed:
| Plan | Price | Notes |
|------|-------|-------|
| Odoo Online | $24.90/user/mo | Hosted |
| Odoo.sh | $72/user/mo | Dev + staging |
| On-premise | License fee | Self-hosted |

**Recommendation:** Use existing client Odoo if available

---

## Cost Projection by Growth Stage

### Stage 1: MVP Launch (Free Tier)

**Monthly Recurring:**
| Service | Plan | Monthly Cost |
|---------|------|--------------|
| Neon | Free | $0 |
| Workers | Free | $0 |
| Queues | Free | $0 |
| R2 | Free | $0 |
| Vercel | Hobby | $0 |
| Cloudinary | Free | $0 |
| Sentry | Developer | $0 |
| Email | SendGrid Free | $0 |
| **Total Fixed** | | **$0** |

**Variable (per order):**
- Kashier: 2.5% + 2 EGP

**Limitations:**
- 512 MB database
- 100K requests/day
- 100 emails/day

---

### Stage 2: Early Production (~500 orders/mo)

**Monthly Recurring:**
| Service | Plan | Monthly Cost |
|---------|------|--------------|
| Neon | Launch | $19 |
| Workers | Paid | $5 |
| Queues | Free | $0 |
| R2 | Free | $0 |
| Vercel | Hobby | $0 |
| Cloudinary | Free | $0 |
| Sentry | Developer | $0 |
| Email | SendGrid Free | $0 |
| **Total Fixed** | | **$24** |

**Variable:**
- Kashier (~50% online): ~$125/mo (250 × 500 EGP avg)

---

### Stage 3: Growth (~5,000 orders/mo)

**Monthly Recurring:**
| Service | Plan | Monthly Cost |
|---------|------|--------------|
| Neon | Scale | $69 |
| Workers | Paid | $5-15 |
| Queues | Free | $0 |
| R2 | Paid | $5-20 |
| Vercel | Pro | $20 |
| Cloudinary | Plus or R2 | $0-89 |
| Sentry | Team | $26 |
| Email | SendGrid Basic | $20 |
| **Total Fixed** | | **$145-259** |

**Variable:**
- Kashier (~60% online): ~$1,500/mo (3,000 × 800 EGP avg)

---

## Account Owner Actions Required

### Immediate (Before Production)

| # | Action | Provider | Time Estimate | Notes |
|---|--------|----------|---------------|-------|
| 1 | Generate JWT secrets | Local | 5 min | Use crypto.randomBytes |
| 2 | Set Worker secrets | Cloudflare | 10 min | wrangler secret put |
| 3 | Select email provider | Various | 30 min | Register, get credentials |
| 4 | Configure SMTP | Email provider | 15 min | Verify domain optional |

### Before Online Payments

| # | Action | Provider | Time Estimate | Notes |
|---|--------|----------|---------------|-------|
| 5 | Register Kashier | Kashier | 1 hour | Business registration |
| 6 | Complete KYC | Kashier | 1-5 days | Document verification |
| 7 | Register webhook | Kashier dashboard | 10 min | URL registration |
| 8 | Test payment flow | Kashier | 30 min | Test cards |
| 9 | Apply for live mode | Kashier | 1-5 days | Final approval |

### Optional Enhancements

| # | Action | Provider | Time Estimate | Notes |
|---|--------|----------|---------------|-------|
| 10 | Create Google OAuth | Google Cloud | 30 min | OAuth consent screen |
| 11 | Create Sentry project | Sentry | 15 min | Get DSN |
| 12 | Setup R2 bucket | Cloudflare | 15 min | Custom domain optional |
| 13 | Configure Vonage | Vonage | 1 hour | Egyptian sender ID approval |

---

## Payment Processing Comparison

### Why Kashier for Egypt?

| Factor | Kashier | Stripe | PayPal |
|--------|---------|--------|--------|
| Egypt support | ✅ Native | ⚠️ Limited | ⚠️ Limited |
| Local cards | ✅ Full | ⚠️ Partial | ❌ No |
| Fawry/Aman | ✅ Yes | ❌ No | ❌ No |
| Mobile wallets | ✅ Yes | ⚠️ Partial | ❌ No |
| Fees | 2.5% + 2 EGP | 2.9% + $0.30 | 3.9% + fixed |
| Settlement | Local bank | International | International |
| KYC | Local docs | Egyptian entity difficult | Egyptian entity difficult |

**Conclusion:** Kashier is the optimal choice for Egyptian e-commerce.

---

## Free Tier Adequacy Analysis

### What Can Run Entirely Free

| Service | Free Limit | 500 Orders/mo | 5000 Orders/mo |
|---------|------------|---------------|----------------|
| Neon | 512 MB | ⚠️ Tight | ❌ Exceeded |
| Workers | 100K req/day | ✅ OK | ⚠️ Tight |
| Queues | 1M ops/mo | ✅ OK | ✅ OK |
| R2 | 10 GB | ✅ OK | ✅ OK |
| Vercel | 100 GB bandwidth | ✅ OK | ⚠️ Tight |
| Cloudinary | 25 credits | ⚠️ Tight | ❌ Exceeded |
| Sentry | 5K events | ✅ OK | ⚠️ Tight |
| Email | 100/day | ✅ OK | ⚠️ Tight |

### Recommended Upgrade Path

1. **Day 1 (MVP):** All free tiers
2. **500 orders/mo:** Neon Launch ($19)
3. **1000 orders/mo:** Add Workers Paid ($5)
4. **2000 orders/mo:** Add Vercel Pro ($20), migrate to R2
5. **5000 orders/mo:** Neon Scale ($69), Sentry Team ($26)

---

**Document Prepared By:** Kiro AI  
**Pricing Sources:** Provider websites as of December 2026  
**Disclaimer:** Prices may change. Verify current pricing before purchasing.
