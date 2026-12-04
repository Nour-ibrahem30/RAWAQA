# RAWAQA Production Integration Register

**Document Version:** 1.0  
**Created:** 2026-12-19  
**Last Updated:** 2026-12-19  

---

## Integration Summary

| # | Service | Provider | Status | Required for MVP | Criticality |
|---|---------|----------|--------|------------------|-------------|
| 1 | Database | Neon PostgreSQL | ✅ Active | Yes | 🔴 Critical |
| 2 | API Backend | Cloudflare Workers | ✅ Active | Yes | 🔴 Critical |
| 3 | Background Jobs | Cloudflare Queues | ⚠️ Ready, OFF | No (COD works) | 🟡 Medium |
| 4 | Object Storage | Cloudflare R2 | ⚠️ Ready, OFF | No (Cloudinary) | 🟢 Low |
| 5 | Frontend Hosting | Vercel | ✅ Active | Yes | 🔴 Critical |
| 6 | Image CDN | Cloudinary | ✅ Active | Yes | 🔴 Critical |
| 7 | Payments | Kashier | ⚠️ Ready | No (COD works) | 🟡 Medium |
| 8 | Google OAuth | Google Cloud | ⚠️ Ready | No | 🟢 Low |
| 9 | Error Monitoring | Sentry | ⚠️ Optional | No | 🟢 Low |
| 10 | Email | SMTP (TBD) | ❌ Not Ready | Yes (verification) | 🟡 Medium |
| 11 | SMS | Vonage | ❌ Disabled | No | 🟢 Low |
| 12 | ERP | Odoo | ❌ Disabled | No | 🟢 Low |

---

## Detailed Integration Specifications

### 1. Neon PostgreSQL

**Purpose:** Primary database for all application data

**Current Configuration:**
- Host: `ep-jolly-sea-b5ktggpj-pooler.c-7.us-east-2.aws.neon.tech`
- Driver: `@neondatabase/serverless` (Workers), `pg` (Node.js)
- Pooling: Neon pooler (required for Workers)

**Environment Variables:**
```env
DATABASE_URL="postgresql://[user]:[pass]@ep-xxx-pooler.xxx.neon.tech/neondb?sslmode=require"
DATABASE_URL_UNPOOLED="postgresql://[user]:[pass]@ep-xxx.xxx.neon.tech/neondb?sslmode=require"
```

**Health Check:** `GET /health/ready` → Database connectivity test

**Documentation:** https://neon.tech/docs

---

### 2. Cloudflare Workers (API)

**Purpose:** Backend API hosting

**Worker Configuration:**
- Name: `noisy-sun-5690`
- Config: `backend/wrangler.toml`
- Compatibility date: `2025-04-14`
- Node.js compatibility: Enabled

**Bindings:**
| Type | Name | Description |
|------|------|-------------|
| Hyperdrive | `HYPERDRIVE` | Database connection pooling |
| R2 | `IMAGE_BUCKET` | Image storage (when enabled) |
| Queue Producer | `JOBS_QUEUE` | Background job dispatch |

**Secrets Required:**
```bash
wrangler secret put DATABASE_URL
wrangler secret put JWT_ACCESS_SECRET
wrangler secret put JWT_REFRESH_SECRET
wrangler secret put SMTP_HOST
wrangler secret put SMTP_PORT
wrangler secret put SMTP_USER
wrangler secret put SMTP_PASS
wrangler secret put KASHIER_SECRET_KEY
wrangler secret put KASHIER_PAYMENT_API_KEY
```

**Deployment:**
```bash
npm run cf:deploy
```

**Documentation:** https://developers.cloudflare.com/workers/

---

### 3. Cloudflare Queues (Background Jobs)

**Purpose:** Asynchronous job processing (order notifications, emails, retries)

**Queue Configuration:**
| Queue | Purpose | Config File |
|-------|---------|-------------|
| `rawaqa-jobs` | Main job queue | `wrangler.jobs.toml` |
| `rawaqa-jobs-dlq` | Dead letter queue | `wrangler.jobs.toml` |
| `rawaqa-jobs-staging` | Staging queue | `wrangler.jobs.toml` |
| `rawaqa-jobs-dlq-staging` | Staging DLQ | `wrangler.jobs.toml` |

**Consumer Configuration:**
- Worker: `rawaqa-jobs`
- Max batch size: 10
- Max retries: 5
- Visibility timeout: 300s

**Setup Commands:**
```bash
wrangler queues create rawaqa-jobs
wrangler queues create rawaqa-jobs-dlq
npm run cf:jobs:deploy
```

**Activation:**
```env
JOBS_DISPATCH_ENABLED="true"  # Set in wrangler.toml or secrets
```

**Documentation:** https://developers.cloudflare.com/queues/

---

### 4. Cloudflare R2 (Object Storage)

**Purpose:** Image storage (migration target from Cloudinary)

**Current Status:** Configured but not active (`STORAGE_PROVIDER=cloudinary`)

**Configuration:**
```env
R2_ACCOUNT_ID="[cloudflare-account-id]"
R2_ACCESS_KEY_ID="[r2-access-key]"
R2_SECRET_ACCESS_KEY="[r2-secret]"
R2_BUCKET="rawaqa-images"
R2_PUBLIC_BASE_URL="https://images.rawaqa.com"  # Custom domain
STORAGE_PROVIDER="r2"  # Switch from cloudinary
```

**Migration Path:** See `docs/integrations/r2.md`

**Documentation:** https://developers.cloudflare.com/r2/

---

### 5. Vercel (Frontend)

**Purpose:** Next.js frontend hosting

**Project Configuration:**
- Project: `rawaqa-ruby.vercel.app`
- Framework: Next.js 14 (App Router)
- Deployment: Git integration (automatic on push)

**Environment Variables:**
```env
NEXT_PUBLIC_API_URL="https://noisy-sun-5690.nouribrahem207.workers.dev/api"
NEXT_PUBLIC_SITE_URL="https://rawaqa-ruby.vercel.app"
NEXT_PUBLIC_GOOGLE_CLIENT_ID="[google-client-id]"
NEXT_PUBLIC_IMAGE_STORAGE="cloudinary"  # or "r2"
```

**Documentation:** https://vercel.com/docs

---

### 6. Cloudinary (Image CDN)

**Purpose:** Image storage, transformation, and CDN delivery

**Current Configuration:**
- Cloud Name: `dr5welrvq`
- Folder: `rawaqa/products`

**Environment Variables:**
```env
CLOUDINARY_CLOUD_NAME="dr5welrvq"
CLOUDINARY_API_KEY="[api-key]"
CLOUDINARY_API_SECRET="[api-secret]"
CLOUDINARY_ENABLED="true"
CLOUDINARY_FOLDER="rawaqa/products"
```

**Usage Locations:**
- `backend/src/middleware/upload.middleware.ts`
- `backend/src/lib/storage/image-storage.ts`
- `frontend/src/lib/staticProducts.ts` (hardcoded URLs - needs migration)

**Documentation:** https://cloudinary.com/documentation

---

### 7. Kashier (Payments)

**Purpose:** Egyptian payment gateway supporting cards, wallets, and local methods

**Current Status:** Code ready, credentials not configured

**Integration Points:**
- `backend/src/services/kashier.service.ts` - Payment initiation
- `backend/src/routes/webhook.routes.ts` - Webhook handler
- `backend/src/models/payment.model.ts` - Payment records

**Environment Variables:**
```env
KASHIER_MERCHANT_ID="MID-xxx-xxx"
KASHIER_SECRET_KEY="ksk_test_xxx"  # or ksk_live_xxx
KASHIER_PAYMENT_API_KEY="[payment-api-key]"
KASHIER_MODE="test"  # or "live"
SERVER_URL="https://noisy-sun-5690.nouribrahem207.workers.dev"
```

**Webhook URL:** `${SERVER_URL}/api/webhooks/kashier`

**Setup Steps:**
1. Register at https://kashier.io
2. Complete merchant KYC verification
3. Get test credentials from dashboard
4. Register webhook URL in Kashier dashboard
5. Test with test cards
6. Apply for live credentials

**Transaction Fees:** 2.5% + 2 EGP per transaction

**Documentation:** https://docs.kashier.io

---

### 8. Google OAuth

**Purpose:** Social sign-in with Google accounts

**Current Status:** Code ready, needs Google Cloud configuration

**Integration Points:**
- `backend/src/services/auth-challenge.service.ts` - Nonce/binding validation
- `backend/src/routes/auth.routes.ts` - Token verification
- `frontend/src/components/auth/GoogleSignIn.tsx` - Sign-in button

**Environment Variables:**
```env
# Backend
GOOGLE_CLIENT_ID="xxx.apps.googleusercontent.com"
GOOGLE_NONCE_REQUIRED="true"  # Enable after frontend deployed

# Frontend
NEXT_PUBLIC_GOOGLE_CLIENT_ID="xxx.apps.googleusercontent.com"
```

**Setup Steps:**
1. Create project at https://console.cloud.google.com
2. Enable Google Identity API
3. Create OAuth 2.0 Web Application credentials
4. Add authorized JavaScript origins:
   - `https://rawaqa-ruby.vercel.app`
   - `http://localhost:3000` (development)
5. Add authorized redirect URIs:
   - `https://rawaqa-ruby.vercel.app/ar/login`
   - `https://rawaqa-ruby.vercel.app/en/login`

**Rollout Order:**
1. Set `GOOGLE_NONCE_REQUIRED=false`
2. Deploy frontend with Google sign-in
3. Test sign-in flow
4. Set `GOOGLE_NONCE_REQUIRED=true`
5. Test nonce-validated sign-in

**Documentation:** https://developers.google.com/identity

---

### 9. Sentry (Error Monitoring)

**Purpose:** Error tracking and performance monitoring

**Current Status:** Optional, not configured

**Integration Points:**
- `backend/src/lib/sentry.ts` - Backend initialization
- `backend/src/lib/sentry-scrub.ts` - PII scrubbing (FX-01)
- `frontend/sentry.client.config.ts` - Frontend initialization

**Environment Variables:**
```env
# Backend
SENTRY_DSN="https://xxx@xxx.ingest.sentry.io/xxx"
SENTRY_ENVIRONMENT="production"

# Frontend
NEXT_PUBLIC_SENTRY_DSN="https://xxx@xxx.ingest.sentry.io/xxx"
```

**PII Protection (FX-01):**
- All sensitive keys automatically scrubbed
- Request bodies, cookies disabled
- Only safe headers transmitted
- Email, phone, tokens filtered from strings

**Documentation:** https://docs.sentry.io

---

### 10. SMTP (Email)

**Purpose:** Transactional emails (verification, password reset, order confirmation)

**Current Status:** Code ready, provider not selected

**Integration Points:**
- `backend/src/services/email.service.ts` - Email dispatch
- `backend/src/jobs/handlers/order-paid.handler.ts` - Order notifications

**Environment Variables:**
```env
SMTP_HOST="smtp.provider.com"
SMTP_PORT="587"
SMTP_SECURE="false"  # true for port 465
SMTP_USER="apikey"  # or username
SMTP_PASS="[smtp-password-or-api-key]"
SMTP_FROM="noreply@rawaqa.com"
```

**Recommended Providers:**
| Provider | Free Tier | Paid Plan | Notes |
|----------|-----------|-----------|-------|
| SendGrid | 100/day | $19.95/mo (50K) | Most popular |
| Mailgun | 1000/mo (3mo) | $15/mo (10K) | Good deliverability |
| AWS SES | 62K/mo (from EC2) | $0.10/1K | Cheapest at scale |

**Documentation:** Provider-specific

---

### 11. Vonage (SMS)

**Purpose:** SMS notifications (optional)

**Current Status:** Disabled (`SMS_ENABLED=false`)

**Environment Variables:**
```env
SMS_ENABLED="true"
SMS_PROVIDER="vonage"
VONAGE_API_KEY="[api-key]"
VONAGE_API_SECRET="[api-secret]"
VONAGE_FROM_NUMBER="RAWAQA"  # Requires Egyptian sender ID approval
```

**Cost:** ~$0.0075 per SMS (Egypt)

**Documentation:** https://developer.vonage.com

---

### 12. Odoo (ERP)

**Purpose:** Inventory sync with existing ERP system

**Current Status:** Disabled (`ODOO_SYNC_ENABLED=false`)

**Environment Variables:**
```env
ODOO_SYNC_ENABLED="true"
RECONCILIATION_ENABLED="true"
ODOO_URL="https://[client-odoo-instance]"
ODOO_DB="[database-name]"
ODOO_USERNAME="[service-account]"
ODOO_PASSWORD="[password]"
```

**Integration Points:**
- `backend/src/services/odoo.service.ts` - Odoo API client
- Inventory reconciliation
- Order sync (if enabled)

**Documentation:** https://www.odoo.com/documentation

---

## Integration Dependency Graph

```
┌─────────────────────────────────────────────────────────────────┐
│                         RAWAQA                                   │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐         │
│  │   Vercel    │───▶│  Workers    │───▶│    Neon     │         │
│  │  (Frontend) │    │  (Backend)  │    │ (Database)  │         │
│  └─────────────┘    └──────┬──────┘    └─────────────┘         │
│                            │                                     │
│         ┌─────────────────┼─────────────────┐                   │
│         │                 │                 │                    │
│         ▼                 ▼                 ▼                    │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐              │
│  │  Cloudinary │  │   Queues    │  │   Kashier   │              │
│  │  (Images)   │  │   (Jobs)    │  │  (Payments) │              │
│  └─────────────┘  └──────┬──────┘  └─────────────┘              │
│         │                │                                       │
│         │         ┌──────┴──────┐                                │
│         │         │             │                                │
│         ▼         ▼             ▼                                │
│  ┌─────────────┐  ┌──────┐  ┌──────┐                            │
│  │     R2      │  │ SMTP │  │Sentry│                            │
│  │  (Future)   │  │(Email)│  │(Logs)│                            │
│  └─────────────┘  └──────┘  └──────┘                            │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## Activation Checklist by Phase

### Phase 1: Minimum Viable (COD Only)
- [x] Neon database configured
- [x] Cloudflare Worker deployed
- [ ] JWT secrets set (unique production values)
- [ ] SMTP configured for email verification
- [ ] Cloudinary credentials verified

### Phase 2: Online Payments
- [ ] Kashier merchant account registered
- [ ] KYC verification completed
- [ ] Test credentials configured
- [ ] Webhook URL registered
- [ ] Test payment flow verified
- [ ] Live credentials obtained (separate approval)

### Phase 3: Enhanced Features
- [ ] Google OAuth configured (optional)
- [ ] Sentry error monitoring enabled (optional)
- [ ] Background jobs enabled (`JOBS_DISPATCH_ENABLED=true`)
- [ ] R2 migration completed (cost optimization)

---

**Document Prepared By:** Kiro AI  
**Sources:** Code inspection of `wrangler.toml`, `wrangler.jobs.toml`, `env.ts`, service files
