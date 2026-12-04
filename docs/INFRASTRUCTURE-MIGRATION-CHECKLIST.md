# RAWAQA Infrastructure Migration Checklist

## Hardcoded Values Requiring Client Replacement

The following values in `backend/wrangler.toml` must be replaced with client-specific infrastructure:

| Line | Current Value | Variable | Description |
|------|--------------|----------|-------------|
| 18 | `noisy-sun-5690` | `name` | Cloudflare Worker name |
| 59-63 | `rawaqa-ruby.vercel.app` | `CORS_ORIGIN`, `CLIENT_URL`, etc. | Frontend domain |
| 68 | `noisy-sun-5690.nouribrahem207.workers.dev` | `SERVER_URL` | Backend API URL |
| 110 | `dr5welrvq` | `CLOUDINARY_CLOUD_NAME` | Cloudinary cloud name |

### Frontend Configuration (`frontend/.env.local`)

| Variable | Current Value | Required Action |
|----------|---------------|-----------------|
| `NEXT_PUBLIC_API_URL` | `https://noisy-sun-5690.nouribrahem207.workers.dev/api` | Replace with client's Worker URL |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | (varies) | Replace with client's Google OAuth client ID |

### Database

| Component | Current | Required |
|-----------|---------|----------|
| Production Database | `ep-shrill-math-83647483.us-east-2.aws.neon.tech` | Confirm client's Neon endpoint |
| Test Database | `ep-jolly-cake-be1qadii.c-9.us-east-2.aws.neon.tech` | Keep for CI/CD or provision new |

---

## Pre-Deployment Checklist

### 1. Cloudflare Account Setup
- [ ] Create Cloudflare account (if not existing)
- [ ] Verify workers.dev subdomain
- [ ] Note account ID for wrangler configuration

### 2. Secrets Configuration
Run these commands with client credentials:

```bash
# Required secrets
wrangler secret put DATABASE_URL
wrangler secret put JWT_ACCESS_SECRET
wrangler secret put JWT_REFRESH_SECRET

# Google OAuth
wrangler secret put GOOGLE_CLIENT_ID

# Kashier Payments
wrangler secret put KASHIER_MERCHANT_ID
wrangler secret put KASHIER_PAYMENT_API_KEY
wrangler secret put KASHIER_SECRET_KEY
wrangler secret put KASHIER_MODE  # "test" or "live"

# Cloudinary
wrangler secret put CLOUDINARY_API_KEY
wrangler secret put CLOUDINARY_API_SECRET

# Optional
wrangler secret put SENTRY_DSN
```

### 3. wrangler.toml Updates
1. Change `name` to client's chosen Worker name
2. Update all `CORS_ORIGIN`, `CLIENT_URL*` to client's frontend domain
3. Update `SERVER_URL` to match the Worker name and subdomain
4. Update `CLOUDINARY_CLOUD_NAME` to client's Cloudinary cloud

### 4. Frontend Environment
1. Create `frontend/.env.production.local`
2. Set `NEXT_PUBLIC_API_URL` to the new Worker URL
3. Set `NEXT_PUBLIC_GOOGLE_CLIENT_ID` to client's Google OAuth client ID

### 5. DNS & Domains (Optional)
- [ ] Configure custom domain for Worker (e.g., `api.rawaqa.com`)
- [ ] Configure custom domain for frontend (e.g., `rawaqa.com`)
- [ ] Update SSL certificates

### 6. Deployment Verification
- [ ] `wrangler deploy --dry-run` succeeds
- [ ] Health endpoints respond after deployment
- [ ] Database connectivity verified
- [ ] Google OAuth login functional
- [ ] Kashier webhook URL accessible

---

## Security Reminders

1. **Never commit secrets** - Use `wrangler secret put`
2. **Rotate JWT secrets** - Generate new 32+ character random strings for production
3. **Verify CORS origins** - Ensure only the production frontend is allowed
4. **Kashier mode match** - `KASHIER_MODE` must match key prefix (`ksk_test_*` or `ksk_live_*`)
5. **Database URL** - Use pooled connection string with SSL

---

## Rollback Plan

If deployment fails:
1. `wrangler rollback` to previous version
2. Check logs: `wrangler tail`
3. Verify secrets: `wrangler secret list`
