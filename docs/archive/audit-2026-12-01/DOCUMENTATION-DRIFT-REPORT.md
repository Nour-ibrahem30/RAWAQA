# RAWAQA — Documentation Drift Report

**Audit date:** 2026-12-01 · **Branch:** `refactor/postgresql-prisma` @ `7f5812d` (in sync with `origin`)
Companion documents: [IMPLEMENTATION-STATUS](../../project-status/implementation-status.md), [ARCHITECTURE-VERIFIED](ARCHITECTURE-VERIFIED.md), [INTEGRATION-STATUS](../../project-status/integration-status.md).

## 1. Method and limits

- Every tracked Markdown file outside `.agents/` was inventoried (130 files), plus 25 vendor skill files under `.agents/skills/`, 2 OpenAPI YAML files, `README` files in `ai/`, and `backend/root-logs/`.
- Technology claims were checked by keyword search (MongoDB, Mongoose, Redis, BullMQ, Render, Next.js 1x, static prototype terms, port numbers, env var names) and then by reading the heads of the main documents.
- **Documents that contain none of these markers were not read line by line.** They were given the lighter "planning-era specification" banner when they live in the specification folders. Treat their detailed claims as unverified.
- Nothing was deleted. Original text is preserved below each banner.
- Console note: Windows PowerShell displays UTF-8 text as garbled characters (`â€”`). A byte-level scan found no double-encoded text in the files.

## 2. Inventory

| Location | Files | Nature | Status after this audit |
|---|---|---|---|
| `README.md` | 1 | Main project README | **Corrected** |
| `DEPLOYMENT.md` | 1 | Root deployment guide (was MongoDB / port 5002) | **Rewritten** |
| `backend/README.md`, `backend/DEPLOYMENT.md`, `backend/API-DOCUMENTATION.md` | 3 | MongoDB-era backend docs | Historical banner + current pointers |
| `backend/root-logs/ACTIVITY.md`, `WORKLOG.md` | 2 | Work logs | Left unchanged (logs, not specifications) |
| `docs/README.md` | 1 | Documentation hub | **Updated** (audit links, stack lines) |
| `docs/00-ai/` | 14 | AI-agent context. Most describe the static prototype / MongoDB | 3 already carried a historical banner; 8 more bannered; `README.md` got an explicit override; `Change-Protocol.md` and `Documentation-Sync-Protocol.md` left unchanged |
| `docs/01-product/` | 10 | Product vision, personas, scope, roadmap | 2 historical banners (`PRD`, `Product-Overview`), 3 planning banners (`Risks-Assumptions`, `Roadmap`, `Scope`); the rest unchanged |
| `docs/02-requirements/` | 9 | BRS, FRS, NFR, stories | Historical banners on both FRS files; planning banners on the rest except `Glossary`, `User-Stories`; 2 broken links fixed |
| `docs/03-architecture/` | 30 (incl. 2 sub-READMEs) | Architecture scaffold | See §3 |
| `docs/04-api/` | 2 (+`openapi.yaml`) | API design | Banners; `openapi.yaml` header note |
| `docs/04-ux-and-flows/`, `docs/07-ux/` | 9 | Wireframes and flows | Banners |
| `docs/05-database/` | 4 | ERD, dictionary, PG plan, Workers plan | `ERD`, `Data-Dictionary` bannered (MongoDB). `postgresql-migration-plan.md` and `cloudflare-workers-migration.md` are current and unchanged |
| `docs/05-project-plan/` | 5 | Plan, backlog, milestones | Banners |
| `docs/06-engineering/` | 9 | Team process | `Environment-Variables`, `Local-Development` **rewritten**; `README`, `Onboarding-Guide` historical banners; templates and checklists unchanged |
| `docs/06-integrations/` | 2 | Odoo, SMS specs | Banners (Odoo spec describes an adapter/queue design that differs from the code) |
| `docs/08-security/`, `docs/09-testing/`, `docs/10-deployment/`, `docs/11-project-management/`, `docs/12-client-proposal/` | 13 | Specs and plans | Banners except `Change-Request-System`, `Out-of-Scope`, `Payment-Plan`, `Commercial-Summary`, `Scope-of-Work` (commercial) |
| `docs/MIGRATION-DRIFT-RECONCILIATION.md`, `docs/database/postgresql-migration-audit.md` | 2 | Current migration notes | Unchanged (accurate and current) |
| `docs/team-guide/` | 5 (Arabic) | Non-technical guide | Already status-careful; pointer to audit appended to `README.md` |
| `docs/audit/` | 4 | **New** verified documents | Created |
| `ai/` | 8 | Placeholder files ("Status: Draft … TBD") | Unchanged. Candidates for deletion with approval |
| `.agents/skills/` | 25 | Vendor Neon skills tracked in git (Neon Postgres, Auth, Functions, object storage, branches, egress) | Unchanged. Not RAWAQA documentation. Note: the untracked skills `react-best-practices`, `web-design-guidelines`, `webapp-testing` and `.agents/tasks/` exist only in the pre-sync stash |
| `docs/03-architecture/openapi/openapi.yaml`, `docs/04-api/openapi.yaml` | 2 | OpenAPI | Header notes. Neither is a usable contract |

Counts: **155 tracked Markdown files** (130 outside `.agents/`), **88 tracked files modified**, **4 files created** (the four documents in `docs/audit/`, one of which is this report). All Markdown files outside `.agents/` were opened by the link checker; the technology scan covered all of them.

Banners applied: **42** historical/superseded, **39** planning-era.

## 3. Duplicate and overlapping documents

These pairs cover the same topic. They were not merged (history is preserved), and each carries a banner.

| Topic | Files |
|---|---|
| API design | `docs/03-architecture/API-Design.md`, `docs/04-api/API-Design.md`, `backend/API-DOCUMENTATION.md` |
| ERD | `docs/03-architecture/ERD.md`, `docs/05-database/ERD.md` |
| Data dictionary | `docs/03-architecture/Data-Dictionary.md`, `docs/05-database/Data-Dictionary.md` |
| Deployment | `docs/03-architecture/Deployment-Operations.md`, `docs/10-deployment/Deployment-Operations.md`, `DEPLOYMENT.md`, `backend/DEPLOYMENT.md` |
| Testing strategy | `docs/03-architecture/Testing-Strategy.md`, `docs/09-testing/Testing-Strategy.md` |
| Security | `docs/03-architecture/Security-Architecture.md`, `docs/03-architecture/Auth-Security.md`, `docs/08-security/Security-Specification.md` |
| Functional requirements | `docs/02-requirements/FRS.md`, `docs/02-requirements/FRS - Functional Requirements Specification.md` |
| Non-functional requirements | `docs/02-requirements/NFR.md`, `docs/02-requirements/Non-Functional Requirements.md` |
| Personas | `docs/01-product/Personas.md`, `docs/01-product/User-Personas.md` |
| Architecture summary | `docs/00-ai/Architecture-Summary.md`, `docs/03-architecture/System-Architecture.md` |

Recommendation (needs approval): keep `docs/audit/` plus `docs/05-database/` as canonical and move the rest to `docs/archive/`.

## 4. Drift found, by topic

| # | Claim in documentation | Where | Reality (evidence) | Resolution |
|---|---|---|---|---|
| 1 | Database is MongoDB/Mongoose, `MONGODB_URI`, Atlas | 27 files incl. `backend/DEPLOYMENT.md`, `docs/00-ai/*`, `docs/03-architecture/System-Architecture.md`, `docs/05-database/*` | PostgreSQL on Neon through Prisma 7.10 (`schema.prisma`, `lib/prisma.ts`) | Banners; README, DEPLOYMENT rewritten; new architecture doc |
| 2 | "Do NOT use `DATABASE_URL`" | `docs/10-deployment/Environment-Configuration.md` | `DATABASE_URL` is required (`env.ts`) | Line replaced with a correction; original v2.0 sections kept |
| 3 | Redis + BullMQ queues | `docs/03-architecture/*`, `docs/00-ai/*` | No Redis or BullMQ. Outbox table + polling worker, `node-cron` | Banners; ARCHITECTURE-VERIFIED §8 |
| 4 | Frontend is static `index.html` / `main.js` | `docs/00-ai/Current-State.md`, `docs/00-ai/README.md`, `Local-Development.md` | Next.js 15.5.26 App Router app | `00-ai/README.md` override; `Local-Development.md` rewritten |
| 5 | "No backend, no database, no authentication" | `docs/00-ai/README.md`, `project_plan.md` | Backend with about 100 endpoints, DB, JWT auth | Correction note in `00-ai/README.md`; banner on `project_plan.md` |
| 6 | Local run: `python -m http.server`, `docker-compose up` | `Local-Development.md` | No `docker-compose.yml`; `npm run dev` | Rewritten |
| 7 | Backend port 5002 | `backend/README.md`, `backend/DEPLOYMENT.md`, `backend/API-DOCUMENTATION.md` | Default `PORT=10000` | Corrected in new docs; banners on old |
| 8 | Backend deploy to Railway/Render/VPS with PM2 and Nginx | `DEPLOYMENT.md`, `backend/DEPLOYMENT.md` | Cloudflare Worker (`wrangler.toml`); Node host optional | `DEPLOYMENT.md` rewritten |
| 9 | `node seed-real-products.js` | `DEPLOYMENT.md` | file does not exist; `npm run seed` needs `ADMIN_PASSWORD` | Fixed |
| 10 | `HELMET_CSP_ENABLED=false` | `DEPLOYMENT.md` | `true` in `wrangler.toml` and by default | Fixed |
| 11 | Express "via Hono adapter" | `README.md` | Express 4 via `cloudflare:node` `httpServerHandler`; no Hono | Fixed |
| 12 | "Zero cold starts" | `README.md` | Not measurable from code | Removed |
| 13 | Checkout is Cash on Delivery only | `README.md` | COD and Kashier (test mode) | Fixed |
| 14 | JWT access 15 min / refresh 7 days | `README.md` | Depends on environment: `wrangler.toml` 15m/7d, code default 24h/30d, cookie maxAge fixed 24h/30d | Fixed, ISSUE-03 raised |
| 15 | `cp .env.example .env` | `README.md` | No `.env.example` tracked (git-ignored) | Fixed, ISSUE-08 raised |
| 16 | "Render (fallback)" as a deployment target | `README.md` | Only `render.yaml.legacy` (archived) | Reworded as optional Node host |
| 17 | Env names `JWT_SECRET`, `ODOO_API_KEY`, `SMS_API_KEY`, `SMS_SENDER_ID`, `FRONTEND_URL`, `CORS_ORIGINS` | `Environment-Variables.md` | Names do not exist in code | Rewritten from `env.ts` |
| 18 | "API Not Yet Implemented" | `docs/04-api/openapi.yaml` | API is implemented | Header note |
| 19 | "48 API endpoints", MongoDB transactions | `backend/API-DOCUMENTATION.md` | Different, larger route set; PostgreSQL transactions; no payment routes in the old file | Banner + pointer to verified route table |
| 20 | Odoo adapter interface, XML-RPC, BullMQ retry queue | `docs/06-integrations/Odoo-Integration-Specification.md`, `docs/03-architecture/Integration-Architecture.md` | JSON-RPC client in `odoo.service.ts`, outbox-driven, disabled by config | Banners; INTEGRATION-STATUS §1 |
| 21 | Two Sentry build variables treated as active | `DEPLOYMENT.md` (old) | not read by any file | Reworded; ISSUE-13 raised |
| 22 | Comment "Loaded automatically via next.config.mjs" | `frontend/sentry.client.config.ts` (code comment) | `next.config.mjs` has no `withSentryConfig` | Reported only (code not changed) |
| 23 | Broken relative links | `FRS.md`, `Requirements-Traceability-Matrix.md` | targets moved or never existed | Fixed |

## 5. Contradictions between documents (resolved)

| Contradiction | Resolution |
|---|---|
| `Environment-Configuration.md` forbids `DATABASE_URL`; `docs/README.md` and the Prisma schema require PostgreSQL | Code wins. Correction inserted |
| `README.md` says JWT 15m/7d; `env.ts` defaults say 24h/30d; cookies say 24h/30d | All three values documented with their location; ISSUE-03 |
| `README.md` mentions Render fallback; `wrangler.toml` comment says workers and uploads stay on "Node/Render"; no Render config is active | Documented as "no verified Node host" |
| `README.md` says images go directly browser → Cloudinary "bypassing the Worker"; server upload routes also exist | Both paths documented in INTEGRATION-STATUS §4 |
| `docs/00-ai/README.md` says there is no backend while `docs/README.md` describes one | Override note added |
| `docs/04-api/openapi.yaml` and `docs/03-architecture/openapi/openapi.yaml` disagree (811 lines vs empty) and neither matches the code | Both flagged. Verified route table is the only current reference |

## 6. Missing documentation created

| Document | Purpose |
|---|---|
| `docs/audit/IMPLEMENTATION-STATUS.md` | Feature-by-feature status matrix, test evidence, issue list |
| `docs/audit/ARCHITECTURE-VERIFIED.md` | Verified versions, topology, request/order/payment lifecycles, routes, database, frontend |
| `docs/audit/INTEGRATION-STATUS.md` | Independent status of Odoo, Workers, R2, Cloudinary, Kashier (+ email, SMS, others) |
| `docs/audit/DOCUMENTATION-DRIFT-REPORT.md` | This report |

## 7. Still missing (not created; would need decisions or access)

- A tracked `.env.example` for backend and frontend (needs a decision, files are currently git-ignored).
- A regenerated OpenAPI specification from the real routes.
- Operational runbook for the Node worker host (blocked: nobody has confirmed where it runs).
- Verified Kashier live-activation checklist (needs Kashier documentation and merchant access).
- Odoo field-mapping document (needs the client's Odoo instance).
- Business-level (Arabic) explanation of the audit findings beyond the pointer added to `docs/team-guide/README.md`.

## 8. Remaining manual actions

1. Review and decide on ISSUE-01 (Google fallback accepts unsigned tokens). Check branch `feature/security-audit-fixes` (`6918219`).
2. Decide where background workers run (ISSUE-02), or add Cron Triggers / Queues.
3. Reconcile production schema with migrations (ISSUE-06) before creating any new environment.
4. Confirm Kashier webhook signature rules and keep `KASHIER_MODE=test` until live activation is approved.
5. Replace or remove `dns.test.ts` (ISSUE-05) so `npm test` passes offline.
6. Approve archiving of duplicate and historical documents (§3) and removal of placeholder `ai/*.md`.
7. Re-run the staging Playwright spec against the deployed Worker and record the result.
8. Commit the documentation changes when ready. Nothing was committed or pushed in this task.
