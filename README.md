<div align="center">

<img src="frontend/public/logo.png" alt="RAWAQA Logo" width="110" />

# RAWAQA — رواقة

### راحة حرفية. مصممة للحياة.
### Crafted Comfort. Designed for Life.

**Bilingual e-commerce platform for premium bean bag chairs — built for Egypt.**

<br />

[![Next.js](https://img.shields.io/badge/Next.js-15.5.26-black?logo=next.js)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue?logo=typescript)](https://www.typescriptlang.org)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-blue?logo=postgresql)](https://neon.tech)
[![Cloudflare Workers](https://img.shields.io/badge/Backend-Cloudflare%20Workers-orange?logo=cloudflare)](https://workers.cloudflare.com)
[![Vercel](https://img.shields.io/badge/Frontend-Vercel-black?logo=vercel)](https://vercel.com)

<br />

**[🌐 Live Website](https://rawaqa-ruby.vercel.app/ar)**

</div>

---

## Overview

**RAWAQA** is a full-stack e-commerce platform for the Egyptian market specialising in premium bean bag chairs.

- **Arabic / English** bilingual with full RTL/LTR support
- **Cloudflare Workers** backend (Express app served through the `cloudflare:node` bridge)
- **Neon PostgreSQL** with Prisma ORM
- **Vercel** frontend (Next.js 15; ISR with `revalidate = 60` on the home and shop pages)
- **Cloudinary** image storage (admin browser uploads straight to Cloudinary with an unsigned preset)
- **Cash on Delivery** and **Kashier** (test mode) checkout with atomic inventory reservation

---

## ✨ Features

| Area | Highlights |
|---|---|
| **Storefront** | Product browsing, categories, cart, checkout, order tracking |
| **Auth** | JWT + refresh tokens, Google OAuth, email verification |
| **Admin** | Dashboard, products, orders, categories, coupons, ads, content, site settings |
| **CMS** | Live editable Hero, About, Why, Stats, CTA, Footer sections |
| **Theme** | Dynamic color presets + full light/white theme via CSS variables |
| **Animations** | Cinematic entrance animations, scroll-reveal, stagger effects (see below) |
| **SEO** | Dynamic sitemap, robots.txt, image alt text management |
| **Security** | Rate limiting, ownership checks, server-side price validation, idempotency |

---

## 🎬 Animation System

RAWAQA uses a layered animation system built entirely with CSS keyframes and CSS custom properties — no external animation library required.

### Hero Section

| Element | Animation | Duration |
|---|---|---|
| Background slideshow | `heroZoom` — Ken Burns slow zoom | 8 s |
| Eyebrow label | `heroEyebrowInLtr/Rtl` — directional slide + fade | 650 ms |
| Accent line | `heroAccentGrow` — scaleX from origin | 500 ms |
| Headline words | `heroWordDrop` — per-word blur + translateY stagger | 700 ms × n |
| Separator line | `heroAccentGrow` — delayed after headline | 600 ms |
| Sub-copy | `heroSubIn` — blur + translateY | 650 ms |
| CTA buttons | `heroCTAIn` — spring overshoot scale | 550 ms × 2 |
| Stats numbers | `heroStatIn` + `heroGoldLinePulse` — slide in then pulse | 480 ms |
| Gold ambient glow | `glowPulse` — continuous opacity breathe | 5 s ∞ |

### Scroll Reveal

Sections fade/slide in as they enter the viewport using `IntersectionObserver` + CSS transitions:

```css
/* Hidden until .visible is added */
[data-reveal="up"]    { opacity: 0; transform: translateY(40px); }
[data-reveal="left"]  { opacity: 0; transform: translateX(-40px); }
[data-reveal="scale"] { opacity: 0; transform: scale(.94) translateY(20px); }

/* Triggered by JS observer */
.section-reveal.visible [data-reveal] { opacity: 1; transform: none; }
```

Children with `data-stagger` animate sequentially with 60–460 ms delays.

### Product Cards

```
Card entrance     cardEntrance   — translateY + scale + blur   560 ms per card
Image crossfade   opacity        — smooth 220 ms crossfade     
Dot indicators    width expand   — active dot expands to pill  280 ms
Hover lift        translateY     — card lifts 6 px on hover   
```

### Loading Screen

Full-screen luxury intro with:
- Kinetic concentric rings (counter-rotating, diamond nodes)
- Gold ember particles drifting upward
- Shimmer text gradient sweep
- Liquid gold progress thread
- 3.2 s default duration, user-skippable

### Theme Transitions

All CSS custom properties transition smoothly (280 ms) when switching between the 7 colour presets — backgrounds, borders, text, buttons all blend without a flash.

---

## 🏗️ Architecture

```
┌─────────────────────────────────────┐
│     Next.js 15.5.26 (App Router)    │
│     Vercel                          │
└──────────────────┬──────────────────┘
                   │ HTTPS / REST
                   ▼
┌─────────────────────────────────────┐
│   Express on Cloudflare Workers     │
│   Prisma + @prisma/adapter-neon     │
└──────────────────┬──────────────────┘
                   │ WebSocket / 443
                   ▼
┌─────────────────────────────────────┐
│   Neon PostgreSQL (serverless)      │
└─────────────────────────────────────┘
```

**Image uploads.** The admin product and category forms send images directly from the browser to **Cloudinary** (unsigned preset) and then save the returned URLs through the API. This bypasses the Worker. The server-side upload routes (`/api/upload/*`, multer + Cloudinary SDK) exist but run only on a Node host, not on the Worker.

**Background jobs** (order and payment emails/SMS, Odoo sync, expiry of unpaid Kashier orders) run in a separate Cloudflare jobs Worker using Cloudflare Queues (with a dead-letter queue) and Cron Triggers, fed by a transactional outbox. Configured and unit-tested; not yet deployed. See [docs/architecture/background-jobs.md](docs/architecture/background-jobs.md).

For the verified request lifecycle, database model and payment flow read [docs/architecture/overview.md](docs/architecture/overview.md).

---

## 🧰 Tech Stack

### Frontend

| Tech | Purpose |
|---|---|
| Next.js 15.5.26 | React framework, App Router, ISR |
| React 19 | UI library |
| TypeScript | Type safety |
| Tailwind CSS 3.4 | Utility styling |
| next-intl | Arabic / English i18n |
| IBM Plex Sans Arabic | Arabic typography (`src/lib/fonts.ts`) |
| Fraunces | Display headings |
| Manrope | Interface body text |
| Cloudinary (REST upload) | Direct browser image upload |

### Backend

| Tech | Purpose |
|---|---|
| Cloudflare Workers | Serverless edge runtime |
| Express 4 | REST API (served on Workers through `cloudflare:node` `httpServerHandler`; Hono is not used) |
| TypeScript | Type safety |
| Prisma 7.10 | ORM (talks to PostgreSQL; it is not the database) |
| Neon PostgreSQL | Database (via `@prisma/adapter-neon`) |
| JWT + httpOnly cookies, bcryptjs | Authentication |
| Zod, express-validator, `xss` | Input validation and sanitisation |
| helmet, express-rate-limit | Security headers, rate limiting |

---

## 🎨 Design Tokens

```css
/* Default dark theme */
--charcoal:   #15130F;   /* primary background */
--charcoal-soft: #1E1B15; /* card surfaces */
--ivory:      #F7F4EC;   /* primary text / light bg */
--gold-light: #D2B56A;   /* CTAs, active states */
--gold:       #AD8A4C;   /* hover, highlights */
--ink:        #262117;   /* body text */
```

7 preset themes available in `/admin/settings`:
Classic Gold (default) · Imperial Emerald · Sapphire Midnight · Tuscan Terracotta · Obsidian Noir · Bordeaux Plum · **Pure White**

---

## ⚙️ Local Development

```bash
# Frontend
cd frontend
npm install
# create frontend/.env.local yourself (no example file is tracked); set NEXT_PUBLIC_API_URL
npm run dev                         # http://localhost:3000

# Backend
cd backend
npm install
# create backend/.env yourself (no example file is tracked); set DATABASE_URL, JWT secrets
npm run db:generate                 # generate the Prisma client
npm run db:migrate:deploy           # apply migrations (see docs/database/migration-drift.md)
npm run dev                         # http://localhost:10000
```

### Key env vars

**Frontend** (`frontend/.env.local`)
```env
NEXT_PUBLIC_API_URL=http://localhost:10000/api
NEXT_PUBLIC_GOOGLE_CLIENT_ID=your-google-client-id   # must equal backend GOOGLE_CLIENT_ID
NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=your-cloud-name
NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET=your-unsigned-preset
```

**Backend** (`backend/.env`)
```env
DATABASE_URL=postgresql://...
JWT_ACCESS_SECRET=...
JWT_REFRESH_SECRET=...
GOOGLE_CLIENT_ID=your-google-client-id   # required for Google sign-in
CLOUDINARY_ENABLED=true
CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...
```

---

## 📁 Project Structure

```
RAWAQA/
├── frontend/
│   └── src/
│       ├── app/
│       │   ├── [locale]/      # storefront pages
│       │   └── admin/         # admin dashboard
│       ├── components/
│       │   ├── ui/            # HeroSlideshow, LoadingScreen, etc.
│       │   ├── product/       # ProductCard, WishlistButton
│       │   ├── auth/          # GoogleAuthButton
│       │   └── layout/        # Navbar, Footer
│       ├── context/           # Auth, Cart, Toast
│       └── lib/               # api.ts, utils.ts, types.ts
│
├── backend/
│   └── src/
│       ├── controllers/
│       ├── services/
│       ├── repositories/
│       ├── routes/
│       ├── middleware/
│       ├── workers/           # outbox, auto-cancel, inventory-reconciliation (Node only)
│       ├── worker.ts          # Cloudflare Worker entry
│       └── server.ts          # Node entry
│   ├── prisma/                # schema.prisma, migrations, seed
│   └── wrangler.toml          # Worker configuration
│
├── docs/                      # documentation (start at docs/README.md)
└── README.md
```

---

## 🔐 Security

- Server-side price validation — browser values never trusted
- Atomic inventory reservation — no overselling
- JWT access + refresh tokens with refresh rotation and replay detection. Lifetimes come from `JWT_ACCESS_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` (`15m` / `7d` in `wrangler.toml`; code defaults are `24h` / `30d`; cookie `maxAge` is fixed at 24 h / 30 d)
- Rate limiting: global limiter plus a stricter limiter on login, register, Google sign-in and password reset (per isolate on Workers, not a global counter)
- Google sign-in verifies the Google ID token signature, issuer, audience and verified email
- Order-ownership checks on payment endpoints (unit-tested); Origin/Referer CSRF check; Kashier webhook HMAC verification
- Ownership checks on all customer resources
- Idempotency keys on order creation
- Zod schema validation on most API inputs
- CORS restricted to an allow-list of origins

---

## 🚀 Deployment

| Service | Purpose |
|---|---|
| **Vercel** | Frontend (auto-deploy from `main`) |
| **Cloudflare Workers** | Backend edge runtime |
| **Neon** | PostgreSQL serverless DB |
| **Cloudinary** | Image CDN + upload |
| **Node host** (optional) | Needed for background workers and server-side uploads. `render.yaml.legacy` is an archived Render config. No current Node host is verified |

---

## 🔌 Integrations — implementation vs activation

The presence of integration code does not by itself mean the external service is active in production. Current verification notes:

| Integration | Code evidence | Production status |
|---|---|---|
| Kashier | Session creation, webhook with HMAC check, idempotent payment state machine, ownership checks | `KASHIER_MODE` defaults to `test`. Live payments are not shown to be active |
| Odoo | JSON-RPC client; order push, status push and inventory pull hooks | Disabled (`ODOO_SYNC_ENABLED=false`). No product sync. Not verified against a real Odoo |
| SMS / Vonage | SMS service and SDK dependency | Provider activation and delivery not verified |
| Background workers | Outbox, auto-cancel and inventory reconciliation worker files | Continuous production execution not verified |
| Cloudinary | Browser direct upload + server SDK upload/delete | In use by design; credentials and preset not verified |
| Cloudflare R2 | Storage client, upload endpoint, frontend switch, resumable migration with checksum verification and rollback | Implemented and unit-tested; **not cut over** (no bucket/credentials yet). Cloudinary remains in use |
| Cloudflare Workers | Entry, bundler, `wrangler.toml` | Configured; live deployment not verified |
| Sentry | SDK and initialization code | Depends on DSN and environment configuration |

See [Team Guide — Current Status](docs/team/STATUS-AND-GLOSSARY.md) for non-technical explanations and the [integration status](docs/project-status/integration-status.md) for per-component detail.

## 🗺️ Roadmap

The roadmap is maintained separately from implementation status. Do not infer that a feature is live merely because an integration or worker is present in the repository.

- [x] PostgreSQL + Prisma data layer
- [x] Cloudflare Workers backend entry point
- [x] Next.js storefront and admin application
- [x] Core catalog, cart, checkout and order workflows
- [x] Inventory reservation logic
- [x] Customer authentication and role-based access foundations
- [ ] Verify production readiness of payment, Odoo, SMS and background processing
- [ ] Move mutable checkout business rules into managed settings
- [ ] Expand operational reporting and business intelligence

## 📘 Documentation

- [Team onboarding guide (Arabic)](docs/team/README.md) — designed for non-technical team members.
- [Full technical documentation](docs/README.md) — entry point for developers, with verified architecture, API reference, security and deployment guides.
- [Implementation status](docs/project-status/implementation-status.md) and [remaining work](docs/project-status/remaining-work.md).
- [Project website](https://rawaqa-ruby.vercel.app/ar).

---

<div align="center">

### RAWAQA — رواقة
**راحة حرفية. مصممة للحياة.**
🇪🇬 Made in Egypt

</div>
