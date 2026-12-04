# Neon Test Branch Proposal

**Project:** RAWAQA E-Commerce Platform  
**Date:** 2026-12-04  
**Status:** AWAITING DEVELOPER APPROVAL

---

## Objective

Enable integration testing against a dedicated Neon test branch without exposing production data or weakening security guards.

---

## Proposed Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Neon Project (RAWAQA)                    │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│   ┌─────────────┐         ┌─────────────────────────┐      │
│   │    main     │ ──────► │   rawaqa_test_branch    │      │
│   │ (production)│ schema  │  (integration testing)  │      │
│   │             │  only   │                         │      │
│   │ Real data   │         │ Synthetic data only     │      │
│   │ Protected   │         │ TRUNCATE allowed        │      │
│   └─────────────┘         └─────────────────────────┘      │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

---

## Security Design

### 1. Schema-Only Branch (Recommended)

Create a **schema-only branch** from production:
- Copies database structure (tables, indexes, constraints)
- **Does NOT copy any production data**
- Tests run against synthetic/seed data only
- Compliant with data protection requirements

### 2. Integration Guard Enhancement

Modify `integrationEnv.ts` to allow a **single, explicitly named** Neon test endpoint:

```typescript
// CURRENT: Allows only localhost/CI hosts
const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1', 'postgres']);

// PROPOSED: Add ONE verified test branch endpoint
const NEON_TEST_BRANCH_HOST = 'ep-<unique-id>.eu-central-1.aws.neon.tech';
const allowedHosts = new Set([
  '127.0.0.1', 'localhost', '::1', 'postgres',
  NEON_TEST_BRANCH_HOST  // Hardcoded, not configurable
]);

// ADDITIONAL: Require database name to be rawaqa_test or rawaqa_ci
const ALLOWED_DB_NAMES = new Set(['rawaqa_test', 'rawaqa_ci']);
```

**Key security properties:**
- Production endpoint (`ep-xxxxx-production.neon.tech`) is REJECTED
- Only the hardcoded test branch endpoint is allowed
- Database name validation still required (`rawaqa_test`)
- Cannot be overridden by environment variables

### 3. Fail-Closed Policy

The guard rejects connections if:
- Protocol is not `postgresql://` or `postgres://`
- Host is not in the explicit allowlist
- Database name is not `rawaqa_test` or `rawaqa_ci`
- Any parsing error occurs

---

## Cost Analysis (Neon Free Plan)

| Resource | Free Plan Limit | Test Branch Usage |
|----------|-----------------|-------------------|
| Branches | 10/project | +1 (test branch) |
| Storage | 1 GB/project | Minimal (schema + seed data ~10MB) |
| Compute | 100 CU-hours/project | ~1-2 CU-hours for test runs |
| Auto-delete | Available | 1 day recommended |

**Estimated cost:** $0 (within Free plan limits)

**Risk mitigation:** Set branch auto-delete to 1 day to prevent accumulation.

---

## Setup Procedure (Requires Developer Action)

### Step 1: Create Schema-Only Branch in Neon Console

1. Go to [Neon Console](https://console.neon.tech)
2. Select the RAWAQA project
3. Navigate to **Branches** → **New branch**
4. Configure:
   - **Parent branch:** `main` (production)
   - **Branch name:** `rawaqa_test_branch`
   - **Schema only:** ✅ Checked (NO DATA COPIED)
   - **Auto-delete:** 7 days (or disable for persistent testing)
5. Click **Create**
6. Copy the connection string (endpoint will be `ep-<unique-id>...`)

### Step 2: Provide Test Branch Endpoint

After creating the branch, provide:
1. The endpoint hostname (e.g., `ep-cool-fire-12345678.eu-central-1.aws.neon.tech`)
2. The database name (should be `neondb` by default; we'll rename or use as-is)
3. Confirm the branch contains NO production data

### Step 3: I Will Update the Integration Guard

Once you provide the endpoint, I will:
1. Add the exact hostname to the integration guard allowlist
2. Ensure database name validation passes
3. Run migrations on the test branch
4. Execute integration tests with synthetic seed data

---

## Alternative: Dedicated Test Project

If branch limits are a concern, an alternative is a **separate Neon project** for testing:

| Approach | Pros | Cons |
|----------|------|------|
| Schema-only branch | Same project, easy schema sync | Uses 1 of 10 branch slots |
| Separate project | Full isolation, unlimited branches | Manual schema sync required |

**Recommendation:** Schema-only branch is simpler and sufficient.

---

## What This Does NOT Do

- ❌ Does not copy production customer data
- ❌ Does not allow connection to production database
- ❌ Does not purchase any subscriptions
- ❌ Does not modify existing production resources
- ❌ Does not weaken localhost testing capability

---

## Approval Checklist

Please confirm:

- [ ] Approve schema-only branch creation from `main`
- [ ] Confirm current Neon plan has available branch slots
- [ ] Provide test branch endpoint after creation
- [ ] Approve integration guard modification for this ONE endpoint

---

## Next Steps After Approval

1. Developer creates schema-only branch in Neon Console
2. Developer provides test branch endpoint
3. I update `integrationEnv.ts` with hardcoded test endpoint
4. Run `npm run db:migrate` on test branch
5. Run `npm run db:seed` with synthetic test data
6. Execute `npm run test:integration`
7. Execute runtime verification
8. Complete final engineering audit
