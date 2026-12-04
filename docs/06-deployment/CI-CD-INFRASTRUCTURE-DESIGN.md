# RAWAQA CI/CD and Infrastructure Design

## Table of Contents
1. [Current State Analysis](#1-current-state-analysis)
2. [Deployment Architecture](#2-deployment-architecture)
3. [GitHub Actions Workflows](#3-github-actions-workflows)
4. [Deployment Runbook](#4-deployment-runbook)
5. [Rollback Runbook](#5-rollback-runbook)
6. [Monitoring and Alerting](#6-monitoring-and-alerting)
7. [Recovery Time Objectives](#7-recovery-time-objectives)

---

## 1. Current State Analysis

### Existing CI/CD

**File**: `.github/workflows/ci.yml`

| Capability | Status | Notes |
|------------|--------|-------|
| PR validation | ✅ Implemented | Typecheck, lint, unit tests, integration tests |
| Schema drift detection | ✅ Implemented | Prisma migration vs schema.prisma diff |
| Worker bundle validation | ✅ Implemented | `wrangler deploy --dry-run` for both workers |
| Dependency audit | ✅ Implemented | `npm audit --audit-level=critical` |
| Frontend validation | ✅ Implemented | Typecheck, lint, unit tests, build |
| Staging deployment | ❌ Missing | Not automated |
| Production deployment | ❌ Missing | Manual only |
| Database migrations | ❌ Missing | No automated migration pipeline |
| Rollback automation | ❌ Missing | No automated rollback |

### Current Infrastructure

| Component | Provider | Configuration |
|-----------|----------|---------------|
| **API Worker** | Cloudflare Workers | `wrangler.toml` → `noisy-sun-5690` |
| **Jobs Worker** | Cloudflare Workers | `wrangler.jobs.toml` → `rawaqa-jobs` |
| **Database** | Neon PostgreSQL | Serverless, WSS connection |
| **Queues** | Cloudflare Queues | `rawaqa-jobs`, `rawaqa-jobs-dlq` |
| **Frontend** | Vercel | Project: `rawaqa` (prj_eoCI05haZo4bHdnHQS3xSYPaTNHP) |
| **Image Storage** | Cloudinary | Current; R2 migration planned |
| **Error Tracking** | Sentry | Both frontend and backend |

### Existing Health Endpoints

| Endpoint | Purpose |
|----------|---------|
| `GET /health` | Standard health (HTTP 200 always, status in body) |
| `GET /health/live` | Liveness probe (runtime responding) |
| `GET /health/ready` | Readiness probe (database connected) |
| `GET /health/db-diagnostic` | Database connectivity check |

---

## 2. Deployment Architecture

### Text-Based Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              GitHub Actions                                  │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  ┌─────────────┐    ┌──────────────┐    ┌──────────────────────────────┐   │
│  │ PR Checks   │───→│ Merge to     │───→│ Staging Deploy               │   │
│  │ (ci.yml)    │    │ main         │    │ (deploy-staging.yml)         │   │
│  └─────────────┘    └──────────────┘    └──────────────────────────────┘   │
│                                                   │                         │
│                                                   ▼                         │
│                                         ┌──────────────────────────────┐   │
│                                         │ Manual Approval Gate         │   │
│                                         │ (GitHub Environment)         │   │
│                                         └──────────────────────────────┘   │
│                                                   │                         │
│                                                   ▼                         │
│                                         ┌──────────────────────────────┐   │
│                                         │ Production Deploy            │   │
│                                         │ (deploy-production.yml)      │   │
│                                         └──────────────────────────────┘   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
                                        │
        ┌───────────────────────────────┼───────────────────────────────┐
        │                               │                               │
        ▼                               ▼                               ▼
┌───────────────┐              ┌───────────────┐              ┌───────────────┐
│ Neon Database │              │  Cloudflare   │              │    Vercel     │
│ (PostgreSQL)  │              │   Workers     │              │  (Frontend)   │
├───────────────┤              ├───────────────┤              ├───────────────┤
│               │              │               │              │               │
│ main branch   │◄────────────►│ API Worker    │              │ Production    │
│ (production)  │              │ noisy-sun-5690│◄────────────►│ rawaqa-ruby.  │
│               │              │               │              │ vercel.app    │
│ staging branch│◄────────────►│ Jobs Worker   │              │               │
│ (staging)     │              │ rawaqa-jobs   │              │ Preview URLs  │
│               │              │               │              │ (per branch)  │
└───────────────┘              ├───────────────┤              └───────────────┘
                               │   Queues      │
                               │ rawaqa-jobs   │
                               │ rawaqa-jobs-  │
                               │ dlq           │
                               └───────────────┘
```

### Deployment Sequence

```
1. Database Migration (if any)
   └─→ Backup → Apply migrations → Validate → Rollback on failure

2. Backend Workers
   └─→ API Worker deploy → Health check → Jobs Worker deploy → Health check

3. Frontend (Vercel)
   └─→ Automatic on merge (Vercel Git Integration)
   └─→ Or manual trigger for production

4. Post-deployment
   └─→ Smoke tests → Sentry release → Notify team
```

---

## 3. GitHub Actions Workflows

### 3.1 PR Checks (Existing - Enhanced)

**File**: `.github/workflows/ci.yml` (exists, minor enhancements recommended)

```yaml
# Current workflow is solid. Recommended additions:
# - Add E2E test job for critical paths
# - Add deployment preview URL comment on PR
```

### 3.2 Database Migration Workflow

**File**: `.github/workflows/db-migrate.yml`

```yaml
name: Database Migration

on:
  workflow_dispatch:
    inputs:
      environment:
        description: 'Target environment'
        required: true
        type: choice
        options:
          - staging
          - production
      dry_run:
        description: 'Dry run (show SQL without applying)'
        required: false
        type: boolean
        default: true

permissions:
  contents: read

concurrency:
  group: db-migrate-${{ inputs.environment }}
  cancel-in-progress: false

jobs:
  migrate:
    name: Apply Migrations (${{ inputs.environment }})
    runs-on: ubuntu-latest
    timeout-minutes: 30
    environment: ${{ inputs.environment }}
    
    defaults:
      run:
        working-directory: backend

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: backend/package-lock.json

      - run: npm ci

      - name: Generate Prisma client
        run: npx prisma generate

      - name: Show pending migrations
        run: npx prisma migrate status
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}

      - name: Create database backup (production only)
        if: inputs.environment == 'production' && inputs.dry_run == false
        run: |
          echo "Creating Neon branch backup..."
          # Neon branches are instant, point-in-time snapshots
          # Backup is handled via Neon Console or API before this workflow
          echo "⚠️  Ensure Neon branch backup was created before proceeding"

      - name: Dry run - Show migration SQL
        if: inputs.dry_run == true
        run: |
          npx prisma migrate diff \
            --from-schema-datasource prisma/schema.prisma \
            --to-migrations prisma/migrations \
            --script || true
          echo "---"
          echo "Pending migrations:"
          ls -la prisma/migrations/ | tail -10
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}

      - name: Apply migrations
        if: inputs.dry_run == false
        run: npx prisma migrate deploy
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}

      - name: Validate schema
        if: inputs.dry_run == false
        run: npx prisma validate
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}

      - name: Post-migration health check
        if: inputs.dry_run == false
        run: |
          # Quick query to verify database is responsive
          npx prisma db execute --stdin <<< "SELECT 1 as health_check;"
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}
```

### 3.3 Staging Deployment Workflow

**File**: `.github/workflows/deploy-staging.yml`

```yaml
name: Deploy to Staging

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  deployments: write

concurrency:
  group: deploy-staging
  cancel-in-progress: false

jobs:
  # Run CI checks first (reuse existing workflow)
  ci:
    uses: ./.github/workflows/ci.yml

  deploy-backend:
    name: Deploy Backend Workers (Staging)
    needs: ci
    runs-on: ubuntu-latest
    timeout-minutes: 20
    environment: staging
    
    defaults:
      run:
        working-directory: backend

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: backend/package-lock.json

      - run: npm ci

      - name: Generate Prisma client (edge)
        run: |
          npx prisma generate
          npx prisma generate --generator client-edge

      - name: Bundle Workers
        run: npm run cf:bundle

      - name: Deploy API Worker (staging)
        run: npx wrangler deploy --no-bundle --env staging
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

      - name: Health check - API Worker
        run: |
          sleep 10
          HEALTH_URL="${{ vars.STAGING_API_URL }}/health/ready"
          for i in {1..5}; do
            STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$HEALTH_URL" || echo "000")
            if [ "$STATUS" = "200" ]; then
              echo "✅ API Worker healthy"
              exit 0
            fi
            echo "Attempt $i: HTTP $STATUS, retrying..."
            sleep 5
          done
          echo "❌ API Worker health check failed"
          exit 1

      - name: Deploy Jobs Worker (staging)
        run: npx wrangler deploy --no-bundle --config wrangler.jobs.toml --env staging
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

  deploy-frontend:
    name: Deploy Frontend (Staging)
    needs: ci
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment: staging
    
    defaults:
      run:
        working-directory: frontend

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: frontend/package-lock.json

      - run: npm ci

      - name: Build frontend
        run: npm run build
        env:
          NEXT_PUBLIC_API_URL: ${{ vars.STAGING_API_URL }}
          NEXT_PUBLIC_SITE_URL: ${{ vars.STAGING_SITE_URL }}

      - name: Deploy to Vercel (Preview)
        run: |
          npx vercel --token ${{ secrets.VERCEL_TOKEN }} \
            --scope ${{ vars.VERCEL_ORG_ID }} \
            --yes
        env:
          VERCEL_ORG_ID: ${{ vars.VERCEL_ORG_ID }}
          VERCEL_PROJECT_ID: ${{ vars.VERCEL_PROJECT_ID }}

  smoke-tests:
    name: Smoke Tests
    needs: [deploy-backend, deploy-frontend]
    runs-on: ubuntu-latest
    timeout-minutes: 10

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Run smoke tests
        run: |
          API_URL="${{ vars.STAGING_API_URL }}"
          
          # Test health endpoints
          echo "Testing /health..."
          curl -f "$API_URL/health" || exit 1
          
          echo "Testing /health/ready..."
          curl -f "$API_URL/health/ready" || exit 1
          
          # Test public API endpoints
          echo "Testing /api/products..."
          curl -f "$API_URL/api/products?limit=1" || exit 1
          
          echo "Testing /api/categories/active..."
          curl -f "$API_URL/api/categories/active" || exit 1
          
          echo "✅ All smoke tests passed"

  notify:
    name: Notify Team
    needs: smoke-tests
    runs-on: ubuntu-latest
    if: always()

    steps:
      - name: Send notification
        run: |
          if [ "${{ needs.smoke-tests.result }}" = "success" ]; then
            echo "✅ Staging deployment successful"
            # Add Slack/Discord notification here
          else
            echo "❌ Staging deployment failed"
            # Add failure notification here
          fi
```

### 3.4 Production Deployment Workflow

**File**: `.github/workflows/deploy-production.yml`

```yaml
name: Deploy to Production

on:
  workflow_dispatch:
    inputs:
      skip_staging_check:
        description: 'Skip staging health check (emergency only)'
        required: false
        type: boolean
        default: false
      migration_required:
        description: 'Database migration required'
        required: false
        type: boolean
        default: false

permissions:
  contents: read
  deployments: write

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  pre-flight:
    name: Pre-flight Checks
    runs-on: ubuntu-latest
    timeout-minutes: 5

    steps:
      - uses: actions/checkout@v4

      - name: Verify staging health
        if: inputs.skip_staging_check == false
        run: |
          STAGING_URL="${{ vars.STAGING_API_URL }}"
          STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$STAGING_URL/health/ready")
          if [ "$STATUS" != "200" ]; then
            echo "❌ Staging is not healthy (HTTP $STATUS). Deploy to staging first."
            exit 1
          fi
          echo "✅ Staging health check passed"

      - name: Check for pending migrations
        run: |
          if [ "${{ inputs.migration_required }}" = "true" ]; then
            echo "⚠️  Migration required - ensure db-migrate workflow was run first"
          fi

  deploy-backend:
    name: Deploy Backend Workers (Production)
    needs: pre-flight
    runs-on: ubuntu-latest
    timeout-minutes: 20
    environment: production  # Requires manual approval
    
    defaults:
      run:
        working-directory: backend

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: backend/package-lock.json

      - run: npm ci

      - name: Generate Prisma clients
        run: |
          npx prisma generate
          npx prisma generate --generator client-edge

      - name: Bundle Workers
        run: npm run cf:bundle

      - name: Get current deployment version
        id: current_version
        run: |
          # Store current version for potential rollback
          VERSION=$(npx wrangler deployments list --json 2>/dev/null | jq -r '.[0].id' || echo "unknown")
          echo "current_version=$VERSION" >> $GITHUB_OUTPUT
          echo "Current production version: $VERSION"
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

      - name: Deploy API Worker (production)
        run: npx wrangler deploy --no-bundle
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

      - name: Health check - API Worker
        id: api_health
        run: |
          sleep 15
          HEALTH_URL="${{ vars.PRODUCTION_API_URL }}/health/ready"
          for i in {1..10}; do
            RESPONSE=$(curl -s "$HEALTH_URL")
            STATUS=$(echo "$RESPONSE" | jq -r '.status // "unknown"')
            DB_STATUS=$(echo "$RESPONSE" | jq -r '.database // "unknown"')
            
            if [ "$STATUS" = "ready" ] && [ "$DB_STATUS" = "connected" ]; then
              echo "✅ API Worker healthy (database connected)"
              exit 0
            fi
            echo "Attempt $i: status=$STATUS, db=$DB_STATUS, retrying..."
            sleep 5
          done
          echo "❌ API Worker health check failed"
          exit 1

      - name: Deploy Jobs Worker (production)
        run: npx wrangler deploy --no-bundle --config wrangler.jobs.toml
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

      - name: Create Sentry release
        run: |
          npx @sentry/cli releases new "backend@${{ github.sha }}"
          npx @sentry/cli releases set-commits "backend@${{ github.sha }}" --auto
          npx @sentry/cli releases finalize "backend@${{ github.sha }}"
          npx @sentry/cli releases deploys "backend@${{ github.sha }}" new -e production
        env:
          SENTRY_AUTH_TOKEN: ${{ secrets.SENTRY_AUTH_TOKEN }}
          SENTRY_ORG: ${{ vars.SENTRY_ORG }}
          SENTRY_PROJECT: ${{ vars.SENTRY_PROJECT_BACKEND }}
        continue-on-error: true

  deploy-frontend:
    name: Deploy Frontend (Production)
    needs: deploy-backend
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment: production
    
    defaults:
      run:
        working-directory: frontend

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: frontend/package-lock.json

      - run: npm ci

      - name: Build frontend
        run: npm run build
        env:
          NEXT_PUBLIC_API_URL: ${{ vars.PRODUCTION_API_URL }}
          NEXT_PUBLIC_SITE_URL: ${{ vars.PRODUCTION_SITE_URL }}
          NEXT_PUBLIC_GOOGLE_CLIENT_ID: ${{ vars.GOOGLE_CLIENT_ID }}

      - name: Deploy to Vercel (Production)
        run: |
          npx vercel --token ${{ secrets.VERCEL_TOKEN }} \
            --scope ${{ vars.VERCEL_ORG_ID }} \
            --prod \
            --yes
        env:
          VERCEL_ORG_ID: ${{ vars.VERCEL_ORG_ID }}
          VERCEL_PROJECT_ID: ${{ vars.VERCEL_PROJECT_ID }}

      - name: Create Sentry release
        run: |
          npx @sentry/cli releases new "frontend@${{ github.sha }}"
          npx @sentry/cli releases set-commits "frontend@${{ github.sha }}" --auto
          npx @sentry/cli releases finalize "frontend@${{ github.sha }}"
          npx @sentry/cli releases deploys "frontend@${{ github.sha }}" new -e production
        env:
          SENTRY_AUTH_TOKEN: ${{ secrets.SENTRY_AUTH_TOKEN }}
          SENTRY_ORG: ${{ vars.SENTRY_ORG }}
          SENTRY_PROJECT: ${{ vars.SENTRY_PROJECT_FRONTEND }}
        continue-on-error: true

  smoke-tests:
    name: Production Smoke Tests
    needs: deploy-frontend
    runs-on: ubuntu-latest
    timeout-minutes: 10

    steps:
      - uses: actions/checkout@v4

      - name: Run smoke tests
        run: |
          API_URL="${{ vars.PRODUCTION_API_URL }}"
          SITE_URL="${{ vars.PRODUCTION_SITE_URL }}"
          
          echo "=== Backend Health ==="
          curl -f "$API_URL/health" || exit 1
          curl -f "$API_URL/health/ready" || exit 1
          
          echo "=== Public API ==="
          curl -f "$API_URL/api/products?limit=1" || exit 1
          curl -f "$API_URL/api/categories/active" || exit 1
          curl -f "$API_URL/api/settings" || exit 1
          
          echo "=== Frontend ==="
          HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$SITE_URL")
          if [ "$HTTP_STATUS" != "200" ]; then
            echo "❌ Frontend returned HTTP $HTTP_STATUS"
            exit 1
          fi
          
          echo "✅ All production smoke tests passed"

  notify:
    name: Notify Team
    needs: smoke-tests
    runs-on: ubuntu-latest
    if: always()

    steps:
      - name: Production deployment notification
        run: |
          if [ "${{ needs.smoke-tests.result }}" = "success" ]; then
            echo "🚀 Production deployment successful"
            echo "Commit: ${{ github.sha }}"
            echo "Deployed by: ${{ github.actor }}"
            # Add Slack/Discord notification
          else
            echo "🚨 Production deployment failed!"
            echo "Check workflow logs for details"
            # Add urgent failure notification
          fi
```

### 3.5 Rollback Workflow

**File**: `.github/workflows/rollback.yml`

```yaml
name: Emergency Rollback

on:
  workflow_dispatch:
    inputs:
      component:
        description: 'Component to rollback'
        required: true
        type: choice
        options:
          - api-worker
          - jobs-worker
          - both-workers
          - database
          - full-system
      target_version:
        description: 'Target deployment ID (leave empty for previous version)'
        required: false
        type: string
      reason:
        description: 'Reason for rollback'
        required: true
        type: string

permissions:
  contents: read

concurrency:
  group: rollback
  cancel-in-progress: false

jobs:
  validate:
    name: Validate Rollback Request
    runs-on: ubuntu-latest
    
    steps:
      - name: Log rollback request
        run: |
          echo "🚨 ROLLBACK REQUESTED"
          echo "Component: ${{ inputs.component }}"
          echo "Target: ${{ inputs.target_version || 'previous version' }}"
          echo "Reason: ${{ inputs.reason }}"
          echo "Requested by: ${{ github.actor }}"
          echo "Timestamp: $(date -u +%Y-%m-%dT%H:%M:%SZ)"

  rollback-workers:
    name: Rollback Workers
    needs: validate
    if: contains(fromJson('["api-worker", "jobs-worker", "both-workers", "full-system"]'), inputs.component)
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment: production
    
    defaults:
      run:
        working-directory: backend

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - run: npm ci

      - name: List recent deployments
        run: |
          echo "=== API Worker Deployments ==="
          npx wrangler deployments list 2>/dev/null || echo "Could not list deployments"
          
          if [ "${{ inputs.component }}" = "jobs-worker" ] || [ "${{ inputs.component }}" = "both-workers" ] || [ "${{ inputs.component }}" = "full-system" ]; then
            echo "=== Jobs Worker Deployments ==="
            npx wrangler deployments list --config wrangler.jobs.toml 2>/dev/null || echo "Could not list deployments"
          fi
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

      - name: Rollback API Worker
        if: inputs.component == 'api-worker' || inputs.component == 'both-workers' || inputs.component == 'full-system'
        run: |
          if [ -n "${{ inputs.target_version }}" ]; then
            echo "Rolling back to version: ${{ inputs.target_version }}"
            npx wrangler rollback "${{ inputs.target_version }}"
          else
            echo "Rolling back to previous version"
            npx wrangler rollback
          fi
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

      - name: Rollback Jobs Worker
        if: inputs.component == 'jobs-worker' || inputs.component == 'both-workers' || inputs.component == 'full-system'
        run: |
          if [ -n "${{ inputs.target_version }}" ]; then
            npx wrangler rollback "${{ inputs.target_version }}" --config wrangler.jobs.toml
          else
            npx wrangler rollback --config wrangler.jobs.toml
          fi
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

      - name: Verify rollback
        run: |
          sleep 10
          HEALTH_URL="${{ vars.PRODUCTION_API_URL }}/health/ready"
          curl -f "$HEALTH_URL" || echo "⚠️  Health check failed after rollback"

  rollback-database:
    name: Rollback Database
    needs: validate
    if: inputs.component == 'database' || inputs.component == 'full-system'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    environment: production

    steps:
      - name: Database rollback instructions
        run: |
          echo "🗄️ DATABASE ROLLBACK"
          echo ""
          echo "Neon provides Point-in-Time Recovery (PITR). To rollback:"
          echo ""
          echo "1. Go to Neon Console: https://console.neon.tech"
          echo "2. Select the RAWAQA project"
          echo "3. Go to Branches → main"
          echo "4. Click 'Restore' and select the target timestamp"
          echo ""
          echo "⚠️  IMPORTANT: Coordinate with the team before database rollback"
          echo "⚠️  Worker rollback may also be needed for schema compatibility"
          echo ""
          echo "Alternative: Create a new branch from a point-in-time for investigation"
          echo "  neon branches create --name rollback-investigation --parent main --time '2024-01-15T10:00:00Z'"

  notify-rollback:
    name: Notify Rollback Complete
    needs: [rollback-workers, rollback-database]
    if: always()
    runs-on: ubuntu-latest

    steps:
      - name: Send rollback notification
        run: |
          echo "🔄 ROLLBACK COMPLETE"
          echo "Component: ${{ inputs.component }}"
          echo "Reason: ${{ inputs.reason }}"
          echo "Performed by: ${{ github.actor }}"
          echo ""
          echo "Workers: ${{ needs.rollback-workers.result || 'skipped' }}"
          echo "Database: ${{ needs.rollback-database.result || 'skipped' }}"
          # Add Slack/Discord notification
```

---

## 4. Deployment Runbook

### Pre-Deployment Checklist

```markdown
## Pre-Deployment Checklist

### 24 Hours Before
- [ ] Review all PRs merged since last deployment
- [ ] Check for database migrations (run `npx prisma migrate status`)
- [ ] Review Sentry for new error patterns
- [ ] Confirm staging has been tested with the changes

### 1 Hour Before
- [ ] Create Neon database branch backup (production)
- [ ] Notify team of upcoming deployment
- [ ] Verify all CI checks pass on main branch
- [ ] Check Cloudflare status page for incidents

### Immediately Before
- [ ] Verify staging health: `curl https://staging-api.rawaqa.com/health/ready`
- [ ] Check current error rate in Sentry
- [ ] Note current deployment version for rollback reference
```

### Deployment Sequence

#### Step 1: Database Migration (if required)

```bash
# 1. Create Neon branch backup
# Go to Neon Console → Project → Branches → Create branch from main

# 2. Run migration workflow (dry-run first)
# GitHub Actions → db-migrate → environment=production, dry_run=true

# 3. Review migration SQL output

# 4. Apply migration
# GitHub Actions → db-migrate → environment=production, dry_run=false

# 5. Verify migration
npx prisma migrate status
```

#### Step 2: Deploy Backend Workers

```bash
# Automated via GitHub Actions, or manual:

# 1. Bundle workers
npm run cf:bundle

# 2. Deploy API worker
npm run cf:deploy

# 3. Wait 15 seconds, verify health
curl https://noisy-sun-5690.nouribrahem207.workers.dev/health/ready

# 4. Deploy Jobs worker
npm run cf:jobs:deploy
```

#### Step 3: Deploy Frontend

```bash
# Automated via Vercel Git Integration on merge to main
# Or manual:
vercel --prod
```

#### Step 4: Post-Deployment Verification

```bash
# Health checks
curl https://api.rawaqa.com/health/ready
curl https://rawaqa-ruby.vercel.app

# Smoke tests
curl https://api.rawaqa.com/api/products?limit=1
curl https://api.rawaqa.com/api/categories/active

# Check Sentry for new errors
# Check Cloudflare analytics for error spikes
```

### Smoke Test Suite

```bash
#!/bin/bash
# smoke-test.sh

API_URL="${1:-https://api.rawaqa.com}"
SITE_URL="${2:-https://rawaqa-ruby.vercel.app}"

echo "🧪 Running smoke tests..."

# Backend health
echo "Testing backend health..."
curl -sf "$API_URL/health" > /dev/null || { echo "❌ /health failed"; exit 1; }
curl -sf "$API_URL/health/ready" > /dev/null || { echo "❌ /health/ready failed"; exit 1; }
curl -sf "$API_URL/health/live" > /dev/null || { echo "❌ /health/live failed"; exit 1; }

# Public API endpoints
echo "Testing public API..."
curl -sf "$API_URL/api/products?limit=1" > /dev/null || { echo "❌ /api/products failed"; exit 1; }
curl -sf "$API_URL/api/categories/active" > /dev/null || { echo "❌ /api/categories failed"; exit 1; }
curl -sf "$API_URL/api/settings" > /dev/null || { echo "❌ /api/settings failed"; exit 1; }
curl -sf "$API_URL/api/reviews/recent" > /dev/null || { echo "❌ /api/reviews failed"; exit 1; }

# Frontend
echo "Testing frontend..."
HTTP_CODE=$(curl -sf -o /dev/null -w "%{http_code}" "$SITE_URL")
[ "$HTTP_CODE" = "200" ] || { echo "❌ Frontend returned $HTTP_CODE"; exit 1; }

echo "✅ All smoke tests passed"
```

---

## 5. Rollback Runbook

### Rollback Decision Criteria

| Condition | Action |
|-----------|--------|
| Error rate > 5% (sustained 5 min) | Immediate rollback |
| Health check failures (> 3 consecutive) | Immediate rollback |
| Payment processing errors | Immediate rollback |
| Database connection failures | Investigate first, then rollback |
| Performance degradation (p99 > 10s) | Assess impact, consider rollback |
| Non-critical feature broken | Fix forward or schedule rollback |

### Worker Rollback (Cloudflare)

```bash
# 1. List recent deployments
npx wrangler deployments list

# 2. Identify target version (or use previous)
# Note the deployment ID, e.g., "abc123-def456-..."

# 3. Rollback API Worker
npx wrangler rollback                      # Previous version
npx wrangler rollback abc123-def456-...    # Specific version

# 4. Rollback Jobs Worker
npx wrangler rollback --config wrangler.jobs.toml

# 5. Verify health
curl https://api.rawaqa.com/health/ready
```

### Database Rollback (Neon PITR)

```markdown
## Neon Point-in-Time Recovery

### Option A: Restore main branch to previous point
1. Go to https://console.neon.tech
2. Select RAWAQA project
3. Navigate to Branches → main
4. Click "Restore from backup"
5. Select timestamp before the bad migration
6. Confirm restore

### Option B: Create investigation branch (safer)
1. neon branches create \
     --name rollback-investigation \
     --parent main \
     --time '2024-01-15T10:00:00Z'
2. Update DATABASE_URL secret to point to new branch
3. Redeploy workers
4. Investigate and fix
5. Merge fix to main when ready

### Post-Rollback
- Notify team
- Document incident
- Identify root cause
- Plan forward fix
```

### Full System Rollback

```markdown
## Full System Rollback Procedure

### Phase 1: Stop the bleeding (< 5 minutes)
1. Rollback API Worker: `npx wrangler rollback`
2. Rollback Jobs Worker: `npx wrangler rollback --config wrangler.jobs.toml`
3. Verify: `curl https://api.rawaqa.com/health/ready`

### Phase 2: Frontend (if needed)
1. Go to Vercel Dashboard → rawaqa project
2. Deployments → Find last known good deployment
3. Click "..." → "Promote to Production"

### Phase 3: Database (if needed, most dangerous)
1. Coordinate with team
2. Create Neon PITR branch
3. Update secrets
4. Redeploy workers with new DATABASE_URL

### Phase 4: Post-incident
1. Document timeline
2. Identify root cause
3. Create fix PR
4. Plan re-deployment
```

---

## 6. Monitoring and Alerting

### Health Endpoints

| Endpoint | Purpose | Expected Response |
|----------|---------|-------------------|
| `/health` | General health | HTTP 200, `{"status": "ok"}` |
| `/health/live` | Liveness | HTTP 200 (runtime alive) |
| `/health/ready` | Readiness | HTTP 200 `{"status": "ready", "database": "connected"}` |
| `/health/db-diagnostic` | DB connectivity | HTTP 200 `{"connected": true}` |

### Recommended Monitoring Stack

```markdown
## Monitoring Components

### Error Tracking: Sentry (already configured)
- Backend: @sentry/node (Node) / Workers integration
- Frontend: @sentry/nextjs
- Alert rules:
  - New error type: Immediate notification
  - Error rate > 1%: Warning
  - Error rate > 5%: Critical
  - Specific errors: Payment failures, auth failures

### Uptime Monitoring: Recommended
- **Better Uptime** or **Pingdom** or **UptimeRobot**
- Monitor endpoints:
  - https://api.rawaqa.com/health/ready (every 1 min)
  - https://rawaqa-ruby.vercel.app (every 1 min)
- Alert channels: Slack, Email, PagerDuty

### Performance Monitoring
- **Cloudflare Analytics** (Workers dashboard)
  - Request count
  - Error rate (4xx, 5xx)
  - CPU time
  - Median/p99 latency
- **Vercel Analytics** (Frontend)
  - Core Web Vitals
  - Page load times

### Database Monitoring: Neon Console
- Connection count
- Query latency
- Storage usage
- Autoscaling events

### Queue Monitoring: Cloudflare Dashboard
- Queue depth (rawaqa-jobs)
- DLQ depth (rawaqa-jobs-dlq)
- Processing rate
```

### Alert Thresholds

| Metric | Warning | Critical | Action |
|--------|---------|----------|--------|
| Error rate (5xx) | > 1% | > 5% | Investigate / Rollback |
| Health check failures | 2 consecutive | 3 consecutive | Auto-rollback |
| p99 latency | > 5s | > 10s | Investigate |
| DLQ depth | > 10 | > 50 | Investigate stuck jobs |
| DB connections | > 80% | > 95% | Scale or investigate leaks |
| CPU time (Workers) | > 30ms avg | > 50ms avg | Optimize or scale |

### Sentry Alert Rules

```javascript
// Recommended Sentry alert configuration

// 1. New Issue Alert
{
  name: "New Backend Error",
  conditions: [{ id: "first_seen_event" }],
  actions: [{ targetType: "team", targetIdentifier: "engineering" }],
  frequency: 5 // minutes
}

// 2. High Error Rate
{
  name: "High Error Rate",
  conditions: [{
    id: "event_frequency",
    value: 100,
    interval: "5m"
  }],
  actions: [{ targetType: "team", targetIdentifier: "engineering" }]
}

// 3. Payment Errors (Critical)
{
  name: "Payment Processing Error",
  conditions: [{
    id: "event_attribute",
    attribute: "transaction",
    match: "contains",
    value: "payment"
  }],
  actions: [{ targetType: "user", targetIdentifier: "oncall" }],
  frequency: 0 // immediate
}
```

---

## 7. Recovery Time Objectives

### RTO/RPO Targets

| Scenario | RTO (Recovery Time) | RPO (Data Loss) | Strategy |
|----------|---------------------|-----------------|----------|
| Worker crash | < 1 minute | 0 | Cloudflare auto-restart |
| Bad deployment | < 15 minutes | 0 | Wrangler rollback |
| Database corruption | < 30 minutes | < 5 minutes | Neon PITR |
| Full system failure | < 1 hour | < 5 minutes | Full rollback procedure |
| Regional outage | < 2 hours | < 5 minutes | Neon failover + multi-region |

### Recovery Procedures by Scenario

#### Scenario 1: Worker Not Responding
- **Detection**: Health check failures, Sentry errors
- **RTO**: < 1 minute
- **Action**: Cloudflare auto-restarts isolates; if persistent, manual redeploy

#### Scenario 2: Bad Code Deployment
- **Detection**: Spike in errors after deployment
- **RTO**: < 15 minutes
- **Action**: 
  1. `npx wrangler rollback`
  2. Verify health
  3. Investigate and fix

#### Scenario 3: Database Migration Failure
- **Detection**: Schema errors, query failures
- **RTO**: < 30 minutes
- **Action**:
  1. Rollback workers to compatible version
  2. Create Neon PITR branch
  3. Point workers to restored branch
  4. Plan migration fix

#### Scenario 4: Total System Failure
- **Detection**: All health checks failing
- **RTO**: < 1 hour
- **Action**:
  1. Check Cloudflare/Neon/Vercel status pages
  2. If not provider issue, full rollback procedure
  3. Coordinate team response
  4. Incremental restoration and verification

### Backup Strategy

| Component | Backup Method | Frequency | Retention |
|-----------|---------------|-----------|-----------|
| Database | Neon PITR | Continuous | 7 days (default) |
| Database (long-term) | Manual branch export | Weekly | 30 days |
| Code | Git history | Every commit | Indefinite |
| Secrets | Documented in secure vault | On change | Versioned |
| Infrastructure config | Git (wrangler.toml) | Every commit | Indefinite |

---

## Appendix: Required Secrets and Variables

### GitHub Repository Secrets

```yaml
# Cloudflare
CLOUDFLARE_API_TOKEN: "..."      # Wrangler deploy token
CLOUDFLARE_ACCOUNT_ID: "..."     # Account ID

# Vercel
VERCEL_TOKEN: "..."              # Deployment token

# Database (per environment)
DATABASE_URL: "..."              # Neon connection string

# Sentry
SENTRY_AUTH_TOKEN: "..."         # Release creation token
```

### GitHub Repository Variables

```yaml
# URLs
STAGING_API_URL: "https://staging-api.rawaqa.com"
STAGING_SITE_URL: "https://staging.rawaqa.com"
PRODUCTION_API_URL: "https://api.rawaqa.com"
PRODUCTION_SITE_URL: "https://rawaqa-ruby.vercel.app"

# Vercel
VERCEL_ORG_ID: "team_dkT6O40ciTuByd0ov8MqaEVP"
VERCEL_PROJECT_ID: "prj_eoCI05haZo4bHdnHQS3xSYPaTNHP"

# Sentry
SENTRY_ORG: "rawaqa"
SENTRY_PROJECT_BACKEND: "rawaqa-backend"
SENTRY_PROJECT_FRONTEND: "rawaqa-frontend"

# Google (public, non-secret)
GOOGLE_CLIENT_ID: "..."
```

### GitHub Environments

Create two environments with protection rules:

1. **staging**
   - No required reviewers
   - Deployment branches: `main`

2. **production**
   - Required reviewers: 1+ team members
   - Wait timer: 5 minutes (optional)
   - Deployment branches: `main`

---

## Document History

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | 2025-01-XX | AI Assistant | Initial design document |
