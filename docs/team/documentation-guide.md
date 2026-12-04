# Maintaining the Documentation

## Principles

1. The code is the source of truth. A document that disagrees with the code is a bug in the document.
2. Say what is verified and how. Use the status vocabulary from [../README.md](../README.md). Do not claim an integration works in production unless a person has checked it and recorded the evidence.
3. One canonical document per topic. Do not copy; link.
4. Historical documents move to [../archive/](../archive/). They are not edited to look current.

## Where to update what

| Change | Update |
|---|---|
| Route added, removed or protected differently | [../backend/api-reference.md](../backend/api-reference.md) (regenerate from `backend/src/routes/`, plus routes defined in `app.ts`) |
| Prisma schema or migration | [../database/schema-reference.md](../database/schema-reference.md), [../database/architecture.md](../database/architecture.md), [../database/migration-drift.md](../database/migration-drift.md) if drift changes |
| Environment variable | [../deployment/environment-configuration.md](../deployment/environment-configuration.md), `wrangler.toml` notes, [../deployment/production-deployment.md](../deployment/production-deployment.md) |
| Auth or security control | [../security/](../security/) documents |
| Integration behaviour | the matching file in [../integrations/](../integrations/) and [../project-status/integration-status.md](../project-status/integration-status.md) |
| Feature added or finished | [../project-status/implementation-status.md](../project-status/implementation-status.md) and [../project-status/remaining-work.md](../project-status/remaining-work.md) |
| Dependency version bump | [../architecture/overview.md](../architecture/overview.md) version table |
| Test added | [../testing/testing-strategy.md](../testing/testing-strategy.md) |

## Checks before finishing a documentation change

- Internal links resolve (relative Markdown links).
- Commands exist in the relevant `package.json` scripts.
- Environment variable names exist in `backend/src/config/env.ts` or the frontend code.
- Versions match the lockfiles (`frontend/package-lock.json`, `backend/package-lock.json`).
- Endpoints exist in the route files.
- No text claims more than the tests or the code show.

## Generated documents

`backend/api-reference.md` and `database/schema-reference.md` were generated from the route files and `schema.prisma`. When regenerating, keep the "generated" note and the date.

## Language

English for engineering documents. Arabic for the non-technical team guide in this folder (`README.md`, `BUSINESS-GUIDE.md`, `SYSTEM-WALKTHROUGH.md`, `STATUS-AND-GLOSSARY.md`, `ACADEMIC-PROJECT-BASELINE.md`).
