# Local Development

**Verified against `package.json` scripts on 2026-12-01.** The previous version described the static prototype (`python -m http.server`) and a Docker-based plan. Neither exists. There is no `docker-compose.yml` in the repository.

## Prerequisites
- Node.js and npm (the repository does not pin a Node version; Prisma 7, Next.js 15 and Wrangler 4 need a current LTS release).
- A PostgreSQL database. A free Neon database works; a local PostgreSQL also works for the Node entry point.

## Backend (`http://localhost:10000`)

```bash
cd backend
npm install
# create backend/.env with at least DATABASE_URL, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET
# (see docs/deployment/environment-configuration.md; no .env.example is tracked)
npm run db:generate          # generate the Prisma client
npm run db:migrate:deploy    # apply migrations (see docs/database/migration-drift.md)
ADMIN_PASSWORD='<min 8 chars>' npm run seed   # PowerShell: $env:ADMIN_PASSWORD='...'; npm run seed
npm run dev                  # nodemon + ts-node src/server.ts
```

Useful checks:
```bash
npm run cf:typecheck         # tsc --noEmit
npm test                     # jest --runInBand (see note below)
npm run db:validate          # prisma validate
npm run cf:dev               # run the Worker locally with wrangler (needs secrets in backend/.dev.vars)
npm run worker               # outbox worker only
npm run reconcile            # inventory reconciliation (needs Odoo)
```

**Test note.** `src/__tests__/unit/dns.test.ts` needs internet access to a MongoDB-era Atlas hostname and fails offline (audit ISSUE-05). The other three backend suites pass.

## Frontend (`http://localhost:3000`)

```bash
cd frontend
npm install
# create frontend/.env.local with NEXT_PUBLIC_API_URL=http://localhost:10000/api
npm run dev
npm test                     # vitest run
npx tsc --noEmit             # type check
npm run build                # production build
```

Playwright e2e tests (`frontend/e2e/`) target a deployed Worker and need their own configuration.

## Related
- [Architecture overview](../architecture/overview.md)
- [Production deployment](production-deployment.md)
- [Environment variables](environment-configuration.md)
