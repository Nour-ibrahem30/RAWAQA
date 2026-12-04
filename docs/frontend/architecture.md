# Frontend Architecture

Location: `frontend/`. Next.js 15.5.26 (App Router), React 19.3.0, TypeScript 5.9.3, Tailwind CSS 3.4.19, next-intl 4.14.7. Hosted on Vercel (`frontend/vercel.json`).

## 1. Routing and internationalisation

- Locales: `ar` (default) and `en`, `localePrefix: 'always'` (`src/i18n/routing.ts`). Messages and request config: `src/i18n/request.ts`. `src/middleware.ts` runs the next-intl middleware for everything except `api`, `_next`, `_vercel`, `admin` and files with an extension, and redirects `/ar/admin/...` and `/en/admin/...` to `/admin/...`. `next.config.mjs` also redirects legacy paths (`/orders`, `/products`, `/product`, `/admin/product`, `/admin/order`).
- Storefront pages under `src/app/[locale]/`: home, shop, product/[id], cart, checkout (+ success, failure), order-confirmation/[number], track, wishlist, account (+ orders, orders/[id]), login, register, forgot-password, reset-password, verify-email, verify-phone.
- Admin dashboard under `src/app/admin/` (not locale-prefixed): dashboard, products (+ new, [id]), orders (+ [id], invoice), categories, reviews, coupons, customers, ads, content, settings. It has its own Arabic/English toggle and light/dark theme stored in `localStorage` (`rawaqa_admin_lang`, `rawaqa_admin_theme`).
- Also: `sitemap.ts`, `robots.ts`, icons, `global-error.tsx`.

## 2. State management

React Context only (no Redux or similar):

| Context | File | Holds |
|---|---|---|
| `AuthContext` | `src/context/AuthContext.tsx` | user, `isLoggedIn`, `isAdmin` (role `admin` or `super_admin`), `login`, `logout`, `refreshUser` |
| `CartContext` | `src/context/CartContext.tsx` | cart items, add/update/remove/clear, merge guest cart after login. Mirrors to `localStorage` and falls back to it on API errors |
| `ToastContext` | `src/context/ToastContext.tsx` | notifications |

Token storage: the access token and a user profile copy are in `localStorage` (`accessToken`, `rawaqa_user`); the refresh token lives only in an httpOnly cookie set by the backend. A guest session id is stored under `sessionId` and sent as `X-Session-ID` when there is no token.

## 3. API communication

`src/lib/api.ts` is the only API client. `NEXT_PUBLIC_API_URL` sets the base URL. Every request uses `credentials: 'include'`, sets `Authorization: Bearer <accessToken>` when present, `Accept-Language` when a locale is given, and `X-Session-ID` for guests. On 401 it calls `POST /auth/refresh` once and retries. Typed helper groups: `authApi`, `productsApi`, `categoriesApi`, `cartApi`, `checkoutApi` (sends `Idempotency-Key`), `paymentsApi`, `couponsApi`, `ordersApi`, `adminApi`, `wishlistApi`, `reviewsApi`, `contentApi`, `adsApi`, `uploadApi`, `addressesApi`. Types live in `src/lib/types.ts`. `src/lib/staticProducts.ts` provides fallback data when the API is unreachable.

## 4. Authentication and authorization in the UI

- Login, register and password flows call `authApi`. Google sign-in uses `src/components/auth/GoogleAuthButton.tsx` (Google Identity Services script, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`); the ID token goes to `POST /auth/google`. Each attempt first calls `POST /auth/google/nonce`; the nonce is passed to Google (One Tap `initialize({ nonce })` or the redirect fallback with `response_type=id_token&nonce=â€¦`). Only `id_token` is read from the URL hash. The binding secret is kept in `sessionStorage` and sent once as `X-Google-Binding`. The backend accepts only ID tokens ([../security/google-signin-remediation.md](../security/google-signin-remediation.md)).
- The admin layout (`src/app/admin/layout.tsx`) redirects non-admins to `/ar/login`. This is a usability guard. The enforcement is on the API (`requireAdmin`).

## 5. Checkout and payment UI

`checkout/page.tsx` collects address and payment method (COD or Kashier), creates an idempotency key, calls `checkoutApi.create`, and for Kashier calls `paymentsApi` and redirects to the hosted page. `checkout/success` and `checkout/failure` show results. Order tracking is at `track/` (order number + phone) and `account/orders`.

## 6. Images and media

- `next/image` is used in 17 files; `next.config.mjs` enables AVIF and WebP, a one-year `minimumCacheTTL`, and allows `https://**` and `http://localhost` remote patterns.
- Admin product and category forms upload through `src/lib/imageUpload.ts`: Cloudinary unsigned preset (default) or, with `NEXT_PUBLIC_IMAGE_STORAGE=r2`, the API endpoint `POST /upload/image` which stores in R2 ([../integrations/r2.md](../integrations/r2.md)).
- Fonts: Fraunces, Manrope and IBM Plex Sans Arabic via `next/font/google` (`src/lib/fonts.ts`).

## 7. Performance and delivery

Static assets and fonts are served with one-year immutable caching (`next.config.mjs`, `vercel.json`). `export const revalidate = 60` is set on the home and shop pages; `sitemap.ts` revalidates hourly. `optimizePackageImports` is set for `next-intl`. No other page was checked for ISR or caching.

## 8. Build and quality

`npm run build` runs `next build`. TypeScript errors fail the build (`ignoreBuildErrors: false`); ESLint errors do not (`ignoreDuringBuilds: true`). Tests: `npm test` (Vitest, 14 tests in 2 files), Playwright spec in `e2e/`.

## 9. Monitoring

`@sentry/nextjs` 11: `instrumentation.ts` loads `sentry.server.config.ts` / `sentry.edge.config.ts` when `NEXT_PUBLIC_SENTRY_DSN` is set and exports `onRequestError`; `instrumentation-client.ts` loads `sentry.client.config.ts` in the browser and reports router transitions; `global-error.tsx` calls `Sentry.captureException`. All configs disable body, cookie and stack-variable collection and redact tokens. No source maps are uploaded. Delivery to Sentry is unverified (no DSN in the repository).

## 10. Environment variables

`NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET`, `NEXT_PUBLIC_SENTRY_DSN`. Details in [../deployment/environment-configuration.md](../deployment/environment-configuration.md).

## 11. Limitations

- Access token in `localStorage` is readable by any script on the page, so an XSS bug would expose it.
- Admin and storefront have separate language mechanisms.
- Test coverage is small: one component test and one utility test file.
