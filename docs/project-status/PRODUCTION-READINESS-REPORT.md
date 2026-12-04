# Production readiness report

## Verdict: **2. STAGING READY WITH DOCUMENTED LIMITATIONS**

This is not a production candidate yet. The required production evidence (verdict 3 or 4) has not been obtained: none of the provider integrations has been exercised for real.

## Production gate checklist
| Requirement | Status | Evidence / blocker |
|---|---|---|
| Critical/high security findings resolved | **Yes in code** (F-01, F-02, NEW-01, NEW-03, NEW-05) | Integration tests. NEW-06 (rate limits not global) is open, Medium. |
| Payment and inventory consistency verified | **Yes locally** (real PostgreSQL, concurrency tests) | Not verified against live Kashier traffic. |
| Correct webhook URL and delivery confirmed | **No** | `SERVER_URL` is set and validated; Kashier delivery not observed (F-09). |
| Amount and currency confirmed | **No** | F-10 needs one Kashier TEST payment. A mismatch fails safe. |
| Database migration compatibility verified | **Partly** | Fresh-DB history verified; Neon production schema not compared (F-21). |
| Background jobs safe from duplicate and stale delivery | **Yes locally** | F-11/F-12/F-13 integration tests. |
| No unresolved backlog risk | **Gated, not resolved** | Dispatch is off until the backlog report is run and a cutoff is approved. |
| External integrations verified | **No** | Kashier, SMTP on Workers, Sentry, Google, Vonage, Odoo, R2. |
| No unresolved critical/high dependencies without an exception | **Yes** | 0 critical; 2 high with documented exceptions. |
| Production build and tests pass | **Yes** | Backend 292 unit + 44 integration, frontend 32 + build. |
| Security-sensitive config validated | **Yes** | Fail-closed `env.ts`. |
| Recovery and monitoring procedures documented | **Partly** | Blockers doc and background-jobs runbook. No alerting on `RefundRequired` beyond log and optional email. |

## What staging needs (in order)
1. Cloudflare secrets: JWT (2), DATABASE_URL pointing to a **Neon branch**, Kashier test keys + `KASHIER_MODE=test`.
2. Apply the two new migrations to the Neon branch, then run `prisma migrate diff`.
3. Deploy the API Worker. Deploy the jobs Worker with `JOBS_DISPATCH_ENABLED=false`.
4. One Kashier TEST payment, which answers F-09 and F-10.
5. SMTP test send to an internal mailbox and a CPU-time reading, which answer F-14.
6. Sentry test errors (F-24); Google sign-in matrix (F-07).
7. Backlog report, then a cutoff decision, then enable dispatch on staging.

## Remaining risks
- **Security**: per-isolate rate limiting (NEW-06); zod memory advisory mitigated by the 1 MB body limit; access tokens are still exposed to an active XSS within the page lifetime, as with any SPA bearer token.
- **Business**: manual refunds; no returns workflow; a late payment without stock leaves a customer charged until someone refunds them.
- **Data**: production drift unknown until the Neon comparison; legacy `products.color` retained.
- **Infrastructure**: SMTP on Workers and the Free-plan CPU limit (10 ms) are unmeasured; the dev PC cannot run workerd locally.
- **Operational**: fail-closed config means a bad secret stops the API, so the deployment runbook must include a config check; CI has not yet run on GitHub.

## Cost notes (no purchase recommended without measurement)
- Vercel Pro is required by the Hobby terms for a commercial store.
- Workers Paid only if the measured CPU time exceeds 10 ms.
- Everything else stays on free tiers until usage data exists. Kashier charges per transaction only.
