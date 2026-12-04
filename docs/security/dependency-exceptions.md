# Dependency vulnerability exceptions (F-16)

Last audited: 2026-12-03, `npm audit` against the lockfiles in this working tree.
CI fails on any **critical** production advisory (`npm audit --omit=dev --audit-level=critical`).
The **high** advisories below are accepted with a documented reason. Each needs a major-version upgrade that was out of scope for the remediation.

| Package | Where | Severity | Advisory | Applicability to RAWAQA | Mitigation in place | Fix path | Owner |
|---|---|---|---|---|---|---|---|
| `zod` 3.25.76 | backend (direct) | High | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5): memory exhaustion validating oversized constrained collections (<4.6.6) | Request bodies are validated with zod, so a large array in a JSON body could inflate memory. | JSON and urlencoded body limit lowered from 10 MB to **1 MB** (`backend/src/app.ts`); global rate limiter. | Migrate to zod 4 (5 files, about 24 v3-specific API uses such as `errorMap` and `.errors`). | Backend |
| `postcss` (inside `next` 15.5.29) | frontend (transitive) | High | PostCSS sourceMappingURL file-read / `</style>` XSS advisories | Build-time CSS processing of first-party CSS only. No user-supplied CSS is processed at runtime. | None needed at runtime. | Fixed only by Next 16 (major). | Frontend |
| `next` 15.5.29 | frontend (direct) | Moderate | Reported through `postcss` | As above. | As above. | Next 16. | Frontend |

Resolved in this remediation (previous audit F-16):
- Next.js critical RCE GHSA-2464-fhr4-w9xw: 15.5.26 → 15.5.29.
- proxy-addr, body-parser, qs and others: express 4.22.3.
- multer: 2.5.0. morgan: 1.12.1.
- nodemailer: 10.6.3. The only breaking change is "Node 20+ required", and the backend already requires Node ≥ 20.
- Prisma CLI chain (`effect` ReDoS): prisma 7.10.1 plus `overrides.effect = 3.22.6`.
- wrangler/miniflare `ws` DoS: `overrides.ws = ^8.23.0` (dev only).
- Vite dev-server advisories: vite 8.4.1 (dev only).
- Sentry SDKs: 11.23.0 (clears the glob/minimatch chain).
- cross-spawn and the other dev tooling: `npm audit fix`, no `--force`.
