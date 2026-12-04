# API Reference

Generated from `backend/src/routes/*.ts` and `backend/src/app.ts` on 2026-12-01. Every path below exists under both `/api` and `/api/v1` (for example `/api/orders/my` and `/api/v1/orders/my`). Responses are JSON. Authentication is the `accessToken` httpOnly cookie or an `Authorization: Bearer <token>` header (see [../security/authentication-and-authorization.md](../security/authentication-and-authorization.md)).

Access levels: **Public** (no login), **Public (session optional)** (`optionalAuth`: uses the session or the guest `X-Session-ID` when present), **Authenticated** (`authenticate`), **Admin** (`authenticate` + `requireAdmin`: role `admin` or `super_admin`), **Super admin** (`requireSuperAdmin`).

Conventions
- State-changing requests (POST, PUT, PATCH, DELETE) from a browser must carry an allowed `Origin` or `Referer`, otherwise 403 (CSRF defence in `app.ts`).
- `POST /checkout` expects an `Idempotency-Key` header.
- `Accept-Language: ar|en` selects localised fields where the API supports it.
- Request bodies are limited to 10 MB. Non-upload requests time out after 25 s.
- The authoritative list is the route files. `GET /api/docs` returns a hand-written summary from `app.ts` that can lag behind.
## Endpoints

### Authentication

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/auth/register` | Public | auth rate limiter; schema validated |
| POST | `/auth/login` | Public | auth rate limiter; schema validated |
| POST | `/auth/google/nonce` | Public | auth rate limiter; returns `{ nonce, binding }` and sets the httpOnly `rawaqa_g_bind` cookie |
| POST | `/auth/google` | Public | auth rate limiter; Google ID token with the issued nonce; binding via cookie or `X-Google-Binding` |
| POST | `/auth/refresh` | Public | auth rate limiter; schema validated |
| POST | `/auth/logout` | Authenticated |  |
| POST | `/auth/logout-all` | Authenticated |  |
| GET | `/auth/sessions` | Authenticated |  |
| GET | `/auth/me` | Authenticated |  |
| POST | `/auth/forgot-password` | Public | auth rate limiter |
| POST | `/auth/reset-password` | Public | auth rate limiter |
| POST | `/auth/send-phone-otp` | Authenticated | auth rate limiter |
| POST | `/auth/verify-phone` | Authenticated | auth rate limiter |
| PUT | `/auth/profile` | Authenticated |  |
| PUT | `/auth/change-password` | Authenticated | auth rate limiter |
| POST | `/auth/send-email-verification` | Authenticated | auth rate limiter |
| POST | `/auth/verify-email` | Public | auth rate limiter |

### Products

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/products` | Public | schema validated |
| GET | `/products/featured` | Public |  |
| GET | `/products/low-stock` | Admin |  |
| GET | `/products/slug/:slug` | Public |  |
| GET | `/products/sku/:sku` | Public |  |
| GET | `/products/:id` | Public | schema validated |
| GET | `/products/:id/related` | Public | schema validated |
| POST | `/products` | Admin | schema validated |
| PUT | `/products/:id` | Admin | schema validated |
| DELETE | `/products/:id` | Admin | schema validated |
| PUT | `/products/:id/inventory` | Admin |  |

### Categories

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/categories` | Public |  |
| GET | `/categories/active` | Public |  |
| GET | `/categories/slug/:slug` | Public |  |
| GET | `/categories/:id` | Public | schema validated |
| GET | `/categories/:id/products` | Public | schema validated |
| POST | `/categories` | Admin | schema validated |
| POST | `/categories/reorder` | Admin |  |
| PUT | `/categories/:id` | Admin | schema validated |
| DELETE | `/categories/:id` | Admin | schema validated |

### Cart

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/cart` | Public (session optional) |  |
| POST | `/cart/items` | Public (session optional) |  |
| PUT | `/cart/items/:productId` | Public (session optional) |  |
| DELETE | `/cart/items/:productId` | Public (session optional) |  |
| DELETE | `/cart` | Public (session optional) |  |
| POST | `/cart/merge` | Authenticated |  |
| GET | `/cart/validate` | Public (session optional) | schema validated |

### Checkout

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/checkout` | Authenticated | schema validated |
| POST | `/checkout/cancel/:orderId` | Authenticated | schema validated |
| POST | `/checkout/confirm-delivery/:orderId` | Admin |  |

### Orders

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/orders/my` | Authenticated |  |
| GET | `/orders/stats` | Authenticated |  |
| GET | `/orders/export` | Admin |  |
| GET | `/orders` | Admin |  |
| GET | `/orders/number/:orderNumber` | Public (session optional) |  |
| GET | `/orders/:id` | Authenticated |  |
| PUT | `/orders/:id/status` | Admin | schema validated |
| PUT | `/orders/:id/payment` | Admin | schema validated |
| PUT | `/orders/:id/tracking` | Admin | schema validated |

### Payments

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/payments/create-session` | Authenticated |  |
| GET | `/payments/order/:orderId` | Authenticated |  |
| GET | `/payments/:id` | Authenticated |  |

### Webhooks

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/webhooks/kashier` | Public (Kashier signature required) | `{ event, data }`; `x-kashier-signature` per Kashier docs; 409 for already processed events |

### Coupons

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/coupons/apply` | Public (session optional) | schema validated |
| GET | `/coupons` | Admin |  |
| GET | `/coupons/:code` | Admin |  |
| POST | `/coupons` | Admin | schema validated |
| PUT | `/coupons/:id` | Admin |  |
| DELETE | `/coupons/:id` | Admin |  |

### Shipping addresses

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/addresses` | Authenticated |  |
| POST | `/addresses` | Authenticated | schema validated |
| PUT | `/addresses/:id` | Authenticated | schema validated |
| DELETE | `/addresses/:id` | Authenticated |  |
| PUT | `/addresses/:id/default` | Authenticated |  |

### Wishlist

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/wishlist/:productId/check` | Public (session optional) | feature flag |
| GET | `/wishlist` | Authenticated | feature flag |
| DELETE | `/wishlist` | Authenticated | feature flag |
| POST | `/wishlist/:productId` | Authenticated | feature flag |
| DELETE | `/wishlist/:productId` | Authenticated | feature flag |
| POST | `/wishlist/:productId/toggle` | Authenticated | feature flag |

### Reviews (product-scoped)

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/products/:productId/reviews` | Public (session optional) | feature flag |
| POST | `/products/:productId/reviews` | Authenticated | schema validated; feature flag |

### Ads (public)

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/ads` | Public |  |

### Site content (public)

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/content` | Public |  |
| GET | `/content/:section` | Public |  |

### Admin

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/admin/stats` | Admin |  |
| GET | `/admin/users` | Admin |  |
| GET | `/admin/customers` | Admin |  |
| GET | `/admin/users/:id` | Admin |  |
| GET | `/admin/customers/:id` | Admin |  |
| PUT | `/admin/users/:id/role` | Super admin |  |
| PUT | `/admin/customers/:id/role` | Super admin |  |
| PUT | `/admin/users/:id/toggle-status` | Admin |  |
| PUT | `/admin/customers/:id/toggle-status` | Admin |  |
| PUT | `/admin/customers/:id/ban` | Admin |  |
| DELETE | `/admin/users/:id` | Super admin |  |
| DELETE | `/admin/customers/:id` | Super admin |  |
| GET | `/admin/settings` | Admin |  |
| PUT | `/admin/settings` | Admin |  |
| GET | `/admin/reconciliation-reports` | Admin |  |
| GET | `/admin/export/orders` | Admin |  |

### Exports

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/admin/export/orders` | Admin |  |
| GET | `/admin/export/analytics` | Admin |  |

### Uploads

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/upload/image?folder=products|categories|ads|content` | Admin | raw image body (`Content-Type: image/*`); validated (type, size, content); stored in R2; 409 unless `STORAGE_PROVIDER=r2`; works on Workers |
| POST | `/upload/direct` | Admin |  |
| POST | `/upload/products/:id/images` | Admin |  |
| DELETE | `/upload/products/:id/images/:imageIndex` | Admin |  |
| PUT | `/upload/products/:id/images/:imageIndex/primary` | Admin |  |

### Reviews (standalone, registered in `app.ts`)

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/reviews/recent` | Public | |
| GET | `/reviews` | Public | same handler as `/reviews/recent` |
| DELETE | `/reviews/:id` | Authenticated | |
| PUT | `/reviews/:id/approve` | Admin | |
| POST | `/reviews/:id/helpful` | Public | feature flag `FEATURE_REVIEWS`; limited to 10 votes per 15 minutes per client |

`review.routes.ts` also registers `DELETE /:id`, `POST /:id/helpful` and `PUT /:id/approve` under `/products`. `DELETE /products/:id` is handled first by the product router (admin product delete), so the review variant of that path is unreachable. The frontend uses the `/reviews/...` paths.

### Admin: reviews, ads and content

| Method | Path | Access |
|---|---|---|
| GET | `/admin/reviews` | Admin |
| GET | `/admin/reviews/pending` | Admin |
| GET | `/admin/ads` | Admin |
| POST | `/admin/ads` | Admin |
| PUT | `/admin/ads/:id` | Admin |
| PATCH | `/admin/ads/:id/toggle` | Admin |
| DELETE | `/admin/ads/:id` | Admin |
| GET | `/admin/content` | Admin |
| PUT | `/admin/content/:section` | Admin |

### Settings, health and meta

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/settings` | Public | public site settings |
| GET | `/health`, `/health/live`, `/health/ready`, `/health/db-diagnostic` | Public | also at the server root without `/api` |
| GET | `/api/docs` | Public | summary written by hand in `app.ts` |
| GET | `/` | Public | service banner |

The `/admin/ads`, `/admin/content` and `/admin/reviews` routers apply `authenticate` and `requireAdmin` at router level.

### Not part of the API
- `/uploads` serves local files on a Node host only.
- `/api/webhooks/*` accepts only `POST /kashier`.