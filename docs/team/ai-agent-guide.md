# Guide for AI Coding Agents

Applies to any AI assistant working in this repository. `.agents/` (vendor Neon skills and task files) is kept untouched; this file only explains how to work with the project docs and code.

## Order of work

1. Read [../README.md](../README.md), then [../architecture/overview.md](../architecture/overview.md).
2. Open the code before trusting a document. The implementation is the source of truth. If a document and the code disagree, say so and fix the document.
3. Check [../project-status/implementation-status.md](../project-status/implementation-status.md) and [../project-status/integration-status.md](../project-status/integration-status.md) before saying that something works. Use the status words defined in [../README.md](../README.md) (working, code only, test mode, configured not verified, not implemented, blocked). Never write "production verified".
4. Ignore everything under [../archive/](../archive/) except as history. Those files describe an earlier plan (static prototype, MongoDB, Redis, BullMQ).

## Project facts that are easy to get wrong

- Database is PostgreSQL on Neon, accessed through Prisma 7.10. There is no MongoDB, Redis or BullMQ.
- Backend is Express 4 served on a Cloudflare Worker (`worker.ts`) or Node (`server.ts`). Background workers run only on Node.
- Payments: COD and Kashier in test mode. Odoo is disabled. R2 storage and migration tooling exist but are not cut over; images are served from Cloudinary.
- Background jobs run in a separate jobs Worker (Cloudflare Queues + Cron), not in the API Worker.
- Prisma client code is generated (`npm run db:generate`) and git-ignored.
- Migration history differs from production ([../database/migration-drift.md](../database/migration-drift.md)).

## Rules

- Do not commit, push, deploy, run `wrangler deploy`, or run migrations against a shared database without explicit approval.
- Never print, log or commit secrets. Environment files are git-ignored; do not overwrite them.
- Do not change business logic when the task is documentation, and do not start integrations (R2, Odoo, Kashier live) without scope approval.
- Add a test for every security-relevant change, including the failure paths.
- When behaviour, routes, environment variables or the schema change, update the matching document in the same change ([documentation-guide.md](documentation-guide.md)).

## Useful commands

```bash
cd backend && npm run cf:typecheck && npm test      # types and unit tests (dns.test.ts fails offline)
cd frontend && npx tsc --noEmit && npm test
cd backend && npm run db:validate                   # prisma validate
```

## Where truth lives

| Topic | Source |
|---|---|
| Routes | `backend/src/routes/*.ts`, `backend/src/app.ts` |
| Environment variables | `backend/src/config/env.ts`, `backend/wrangler.toml` |
| Database | `backend/prisma/schema.prisma`, `backend/prisma/migrations/` |
| Versions | `package.json` and lockfiles in `frontend/`, `backend/` |
| Worker setup | `backend/wrangler.toml`, `backend/src/worker.ts` |
