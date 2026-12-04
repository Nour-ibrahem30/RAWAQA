# Database Architecture

## 1. Roles of PostgreSQL, Neon and Prisma

| Component | What it is | Role in RAWAQA |
|---|---|---|
| PostgreSQL | Relational database server | Stores all application data |
| Neon | Managed PostgreSQL provider (serverless) | Hosts the database; offers a WebSocket driver usable from Cloudflare Workers |
| Prisma 7.10 | TypeScript ORM and migration tool | Generates a typed client from `schema.prisma`, builds SQL, runs migrations |
| `@prisma/adapter-neon` | Driver adapter | Lets Prisma talk to Neon through `@neondatabase/serverless` (WebSocket, port 443) |

Prisma is not a database; it is code inside the backend that talks to PostgreSQL.

Why PostgreSQL: orders, inventory, coupons and payments need multi-row transactions, foreign keys and unique constraints. Product search uses the `pg_trgm` extension for fast `ILIKE '%text%'` lookups.

## 2. How the backend connects

`backend/src/lib/prisma.ts`:
- Reads `DATABASE_URL`. Without it, a stub client is created so imports succeed, and requests are stopped by `dbGatekeeper` with a 503.
- Builds a `PrismaNeon` adapter. On **Node** a singleton `PrismaClient` is reused. On **Workers** a client is created per request context (an `AsyncLocalStorage`-based proxy), because a WebSocket opened in one request cannot be reused in another. The Neon connection is closed at the end of each request. Interactive transactions still work.
- `src/generated/prisma` (and `prisma-edge`) are generated, git-ignored folders. Run `npm run db:generate` after install.

Repositories in `backend/src/repositories` wrap common queries; checkout, payment and order services open `prisma.$transaction` blocks directly.

## 3. Data model (summary)

Full field lists: [schema-reference.md](schema-reference.md). 25 models in these groups:

| Group | Models |
|---|---|
| Identity | `User`, `RefreshSession`, `OtpToken` |
| Catalogue | `Category`, `Product`, `ProductImage`, `Inventory` |
| Shopping | `Cart`, `CartItem`, `ShippingAddress`, `Wishlist`, `Review` |
| Orders | `Order`, `OrderItem`, `Coupon`, `CouponUsage`, `IdempotencyKey` |
| Payments | `Payment`, `WebhookEvent` |
| Integration and operations | `OutboxEvent`, `ReconciliationReport`, `ReconciliationDiscrepancy` |
| Site content | `SiteSettings`, `Ad`, `SiteContent` |

Key relations: a `User` has many `Order`s, `RefreshSession`s and one `Cart`; an `Order` has many `OrderItem`s and many `Payment`s (one row per attempt); a `Product` has one `Inventory` and many `ProductImage`s; a `Payment` has many `WebhookEvent`s.

Order items keep snapshots (`snapshotSku`, `snapshotNameAr`, `snapshotNameEn`, `snapshotPrice`, `snapshotImage`) so history survives product edits.

## 4. Integrity features

| Feature | Where |
|---|---|
| Stock reservation never goes negative | conditional update `availableQuantity >= qty` in `product.repository.ts` (`reserveStock`), inside the checkout transaction |
| Invariant `available = onHand − reserved` | maintained by reserve, release, deduct and admin adjust (`adjustInventory` in a transaction) |
| Idempotent checkout | `idempotency_keys` table with `started` / completed states |
| Unique order numbers | `orderNumber` unique; retry on collision |
| Coupon limits | `UPDATE … WHERE` plus `SELECT … FOR UPDATE` on the coupon row; `coupon_usages` rows |
| Payment attempt uniqueness | `@@unique([orderId, attemptNumber])`, unique `kashierOrderId` and `kashierSessionId` |
| Webhook replay protection | `webhook_events` fingerprint upsert inside the payment transaction |
| One review per product and user | `@@unique([productId, userId])` |
| One cart line per product | `@@unique([cartId, productId])` |
| Outbox pattern | event row written in the same transaction as the business change |

Indexes include: products (`status+featured`, `status+createdAt`, `categoryId+status`, `price+status`), orders (`userId+createdAt`, `status+createdAt`, `paymentStatus`), reviews, outbox events, payments (`orderId+status`), refresh sessions (`userId`, `expiresAt`). Trigram GIN indexes on `products.nameEn`, `nameAr` and `sku` are defined by migration `20260924013133_add_product_search_trgm_indexes`.

## 5. Migrations

`backend/prisma/migrations/`: `20260919004733_init_postgresql` (698 lines), `20260924013133_add_product_search_trgm_indexes`, `20261003000000_add_kashier_payments`. Commands (from `backend/`): `npm run db:migrate` (development), `npm run db:migrate:deploy` (deployment), `npm run db:validate`.

**The migration history does not reproduce production.** See [migration-drift.md](migration-drift.md). Resolve this before building any new environment from migrations.

## 6. Seeding

`npm run seed` runs `prisma/seed.ts`. It requires `ADMIN_PASSWORD` (minimum 8 characters, no fallback) and uses `ADMIN_EMAIL` (default `admin@rawaqa.com`). `npm run seed:load-test-users` creates load-test users (`prisma/seed-load-test-users.ts`).

## 7. Limitations

- No integration tests run against a real PostgreSQL; concurrency tests simulate the logic in memory ([../testing/testing-strategy.md](../testing/testing-strategy.md)).
- `PaymentMethod` lists `paymob` and `wallet` but nothing implements them.
- Schema drift with production (above).
- Product list caching is in process memory (not shared between Worker isolates).
