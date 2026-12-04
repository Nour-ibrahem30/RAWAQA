# Archive

Historical documents. **Nothing in this folder describes the current system.** Most were written before the code existed, for a static prototype with MongoDB/Mongoose, Redis/BullMQ and an adapter-based Odoo design. They are kept because they record decisions, scope, requirements and planning, and some are useful for academic work.

For the current system start at [../README.md](../README.md).

| Folder | Contents | Notes |
|---|---|---|
| `ai-context/` | Former AI-agent entry point, rules, decision log, current-state snapshots | Superseded by [../team/ai-agent-guide.md](../team/ai-agent-guide.md). The decision log (`Decision-Log.md`) records the original decisions, including the MongoDB choice that was later reversed |
| `product/` | Vision, PRD, personas, journeys, roadmap, scope, metrics | Business intent; useful for academic and client discussions |
| `requirements/` | BRS, FRS, NFR, user stories, acceptance criteria, traceability matrix, glossary | Written before implementation; verify against code |
| `architecture-spec/` | Planned architecture, ERD, data dictionary, security, queues, webhooks, integrations, threat model, diagrams (`.mmd`) | MongoDB/Redis era design; compare with [../architecture/overview.md](../architecture/overview.md) |
| `api-spec/` | Planned API design, admin dashboard spec, `openapi.yaml` skeleton | Does not match the implemented routes; use [../backend/api-reference.md](../backend/api-reference.md) |
| `ux/` | Wireframes, UX flows, information architecture, UX documentation | Design intent |
| `database/` | Old ERD and data dictionary (MongoDB), PostgreSQL migration plan and audit, Cloudflare Workers migration plan | The migration plan and audit explain how the project moved to PostgreSQL and Workers; the R2 plan is in the Workers document |
| `project-plan/`, `project-management/`, `client-proposal/` | Plan, backlog, milestones, change requests, gap analysis, commercial scope | Planning and commercial records |
| `integration-specs/` | Original Odoo and SMS specifications | Different design from the code |
| `security-spec/`, `testing-spec/`, `deployment-spec/` | Original security, testing and deployment/environment specifications | Superseded by [../security/](../security/), [../testing/](../testing/), [../deployment/](../deployment/) |
| `engineering/` | Old engineering README and onboarding guide; earlier versions of the deployment guide, environment variables and local-development guide | Obsolete instructions (MongoDB, `python -m http.server`, port 5002) |
| `backend/` | Old backend README, deployment guide and API documentation (MongoDB era), work logs | Replaced by [../backend/](../backend/) |
| `audit-2026-12-01/` | Working documents from the first verification audit (architecture snapshot, drift report) | Kept as the record of what was wrong in the old documentation; the current versions are in the active folders |

Rules for this folder: do not edit archived files to make them look current; move or copy facts into the active documents instead; do not link to archived files from active documents except to cite history.
