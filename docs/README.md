# RAWAQA Documentation

Single entry point. Everything outside `docs/archive/` describes the code as it exists on branch `refactor/postgresql-prisma` and was checked against the source on 2026-12-01. The implementation is the source of truth: when a document and the code disagree, the code wins and the document needs fixing.

## Where to start

| You are | Read first |
|---|---|
| New developer | [architecture/overview.md](architecture/overview.md), then [deployment/local-development.md](deployment/local-development.md) |
| Backend developer | [backend/architecture.md](backend/architecture.md), [backend/api-reference.md](backend/api-reference.md), [database/architecture.md](database/architecture.md) |
| Frontend developer | [frontend/architecture.md](frontend/architecture.md) |
| Security reviewer | [security/security-architecture.md](security/security-architecture.md), [security/authentication-and-authorization.md](security/authentication-and-authorization.md) |
| DevOps | [deployment/production-deployment.md](deployment/production-deployment.md), [architecture/cloudflare-workers.md](architecture/cloudflare-workers.md), [deployment/environment-configuration.md](deployment/environment-configuration.md) |
| Project manager / client | [project-status/implementation-status.md](project-status/implementation-status.md), [project-status/integration-status.md](project-status/integration-status.md), [project-status/remaining-work.md](project-status/remaining-work.md) |
| Non-technical team member (Arabic) | [team/README.md](team/README.md) |
| AI coding agent | [team/ai-agent-guide.md](team/ai-agent-guide.md) |

## Map

| Folder | Contents |
|---|---|
| [architecture/](architecture/) | System overview and technology catalog, Cloudflare Workers (API + jobs Worker), background jobs (Queues, Cron, outbox), order/checkout/payment lifecycle |
| [frontend/](frontend/) | Next.js application structure, state, API client, i18n |
| [backend/](backend/) | Express application layers, middleware order, full API reference |
| [database/](database/) | PostgreSQL / Prisma / Neon design, generated schema reference, migration drift |
| [security/](security/) | Authentication, authorization, security controls, Google sign-in remediation record |
| [integrations/](integrations/) | Kashier, Odoo, Cloudinary, Cloudflare R2 (storage + migration procedure), email and SMS |
| [deployment/](deployment/) | Local setup, environment variables, production deployment |
| [testing/](testing/) | Test strategy and what is actually covered |
| [team/](team/) | Arabic team guide, academic baseline, process documents, AI agent guide, how to maintain these docs |
| [project-status/](project-status/) | Feature status matrix, integration status, remaining work |
| [archive/](archive/) | Historical planning specifications. Not current. See [archive/README.md](archive/README.md) |

## Status vocabulary used everywhere

| Term | Meaning |
|---|---|
| **Working (verified)** | Code exists and a test or direct evidence in this repository shows it works |
| **Code only** | Code exists, no automated test covers it, behavior against the real service is unverified |
| **Test mode** | Wired to a provider's sandbox or test configuration only |
| **Configured, not verified** | Configuration exists, runtime behavior not observed |
| **Not implemented** | No code exists |
| **Blocked** | Needs credentials or external access to verify |

"Production verified" is never claimed in these documents. Nothing in the repository proves what is deployed.

## Related files outside `docs/`

- Project README: [../README.md](../README.md)
- Worker configuration: [../backend/wrangler.toml](../backend/wrangler.toml)
- Prisma schema: [../backend/prisma/schema.prisma](../backend/prisma/schema.prisma)
- AI agent skills (vendor Neon skills): `../.agents/`
