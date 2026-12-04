# Database Schema Reference (generated)

Generated from `backend/prisma/schema.prisma` on 2026-12-01 (25 models, 9 enums). Do not edit by hand: regenerate or update when the schema changes. `schema.prisma` is the source of truth. Design explanation: [architecture.md](architecture.md).

Prisma generators: `client` (`prisma-client`, output `src/generated/prisma`) and `clientEdge` (`prisma-client`, output `src/generated/prisma-edge`). Both output folders are git-ignored and produced by `npm run db:generate`.

## Models
### User (table `users`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `email` | `String` | `@unique` |
| `password` | `String?` |  |
| `role` | `UserRole` | `@default(customer)` |
| `firstName` | `String` |  |
| `lastName` | `String` |  |
| `phone` | `String?` |  |
| `authProvider` | `AuthProvider` | `@default(local)` |
| `googleId` | `String?` | `@unique` |
| `isEmailVerified` | `Boolean` | `@default(false)` |
| `isPhoneVerified` | `Boolean` | `@default(false)` |
| `isActive` | `Boolean` | `@default(true)` |
| `lastLoginAt` | `DateTime?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `refreshSessions` | `RefreshSession[]` |  |
| `otpTokens` | `OtpToken[]` |  |
| `orders` | `Order[]` |  |
| `cart` | `Cart?` |  |
| `reviews` | `Review[]` |  |
| `shippingAddresses` | `ShippingAddress[]` |  |
| `wishlist` | `Wishlist?` |  |
| `couponUsages` | `CouponUsage[]` |  |
| `createdCoupons` | `Coupon[]` | `@relation("CouponCreator")` |

Block attributes: `@@index([email, isActive])`, `@@index([role, isActive])`, `@@map("users")`

### RefreshSession (table `refresh_sessions`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `sessionId` | `String` | `@unique` |
| `userId` | `String` |  |
| `tokenHash` | `String` |  |
| `deviceInfo` | `Json?` |  |
| `expiresAt` | `DateTime` |  |
| `revoked` | `Boolean` | `@default(false)` |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `user` | `User` | `@relation(fields: [userId], references: [id], onDelete: Cascade)` |

Block attributes: `@@index([userId])`, `@@index([expiresAt])`, `@@map("refresh_sessions")`

### OtpToken (table `otp_tokens`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `userId` | `String` |  |
| `phone` | `String?` |  |
| `email` | `String?` |  |
| `code` | `String` |  |
| `purpose` | `OtpPurpose` |  |
| `expiresAt` | `DateTime` |  |
| `used` | `Boolean` | `@default(false)` |
| `attempts` | `Int` | `@default(0)` |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `user` | `User` | `@relation(fields: [userId], references: [id], onDelete: Cascade)` |

Block attributes: `@@index([userId, purpose])`, `@@index([expiresAt])`, `@@map("otp_tokens")`

### Category (table `categories`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `nameAr` | `String` |  |
| `nameEn` | `String` |  |
| `slugAr` | `String` | `@unique` |
| `slugEn` | `String` | `@unique` |
| `descriptionAr` | `String?` |  |
| `descriptionEn` | `String?` |  |
| `image` | `String?` |  |
| `imageAlt` | `String?` |  |
| `isActive` | `Boolean` | `@default(true)` |
| `order` | `Int` | `@default(0)` |
| `productCount` | `Int` | `@default(0)` |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `products` | `Product[]` |  |
| `coupons` | `Coupon[]` | `@relation("CouponCategories")` |

Block attributes: `@@index([isActive, order])`, `@@map("categories")`

### Product (table `products`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `nameAr` | `String` |  |
| `nameEn` | `String` |  |
| `descriptionAr` | `String` |  |
| `descriptionEn` | `String` |  |
| `shortDescriptionAr` | `String?` |  |
| `shortDescriptionEn` | `String?` |  |
| `slugAr` | `String` | `@unique` |
| `slugEn` | `String` | `@unique` |
| `sku` | `String` | `@unique` |
| `odooProductId` | `String?` |  |
| `price` | `Decimal` | `@db.Decimal(12, 2)` |
| `compareAtPrice` | `Decimal?` | `@db.Decimal(12, 2)` |
| `costPrice` | `Decimal?` | `@db.Decimal(12, 2)` |
| `categoryId` | `String` |  |
| `colors` | `String[]` | `@default([])` |
| `material` | `String?` |  |
| `status` | `ProductStatus` | `@default(draft)` |
| `featured` | `Boolean` | `@default(false)` |
| `tags` | `String[]` | `@default([])` |
| `metaTitleAr` | `String?` |  |
| `metaTitleEn` | `String?` |  |
| `metaDescriptionAr` | `String?` |  |
| `metaDescriptionEn` | `String?` |  |
| `viewCount` | `Int` | `@default(0)` |
| `orderCount` | `Int` | `@default(0)` |
| `ratingAverage` | `Float` | `@default(0)` |
| `ratingCount` | `Int` | `@default(0)` |
| `dimensionLength` | `Float?` |  |
| `dimensionWidth` | `Float?` |  |
| `dimensionHeight` | `Float?` |  |
| `dimensionWeight` | `Float?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `category` | `Category` | `@relation(fields: [categoryId], references: [id], onDelete: Restrict)` |
| `inventory` | `Inventory?` |  |
| `images` | `ProductImage[]` |  |
| `orderItems` | `OrderItem[]` |  |
| `cartItems` | `CartItem[]` |  |
| `reviews` | `Review[]` |  |
| `wishlists` | `Wishlist[]` | `@relation("WishlistProducts")` |
| `coupons` | `Coupon[]` | `@relation("CouponProducts")` |

Block attributes: `@@index([status, featured])`, `@@index([status, createdAt])`, `@@index([categoryId, status])`, `@@index([price, status])`, `@@map("products")`

### ProductImage (table `product_images`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `productId` | `String` |  |
| `url` | `String` |  |
| `publicId` | `String?` |  |
| `altAr` | `String?` |  |
| `altEn` | `String?` |  |
| `isPrimary` | `Boolean` | `@default(false)` |
| `order` | `Int` | `@default(0)` |
| `createdAt` | `DateTime` | `@default(now())` |
| `product` | `Product` | `@relation(fields: [productId], references: [id], onDelete: Cascade)` |

Block attributes: `@@index([productId, isPrimary])`, `@@map("product_images")`

### Inventory (table `inventories`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `productId` | `String` | `@unique` |
| `onHandQuantity` | `Int` | `@default(0)` |
| `reservedQuantity` | `Int` | `@default(0)` |
| `availableQuantity` | `Int` | `@default(0)` |
| `lowStockThreshold` | `Int` | `@default(5)` |
| `allowBackorder` | `Boolean` | `@default(false)` |
| `lastSyncedAt` | `DateTime?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `product` | `Product` | `@relation(fields: [productId], references: [id], onDelete: Cascade)` |

Block attributes: `@@index([availableQuantity])`, `@@map("inventories")`

### ShippingAddress (table `shipping_addresses`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `userId` | `String` |  |
| `label` | `String` | `@default("Home")` |
| `recipientName` | `String` |  |
| `phone` | `String` |  |
| `streetAddress` | `String` |  |
| `city` | `String` |  |
| `governorate` | `String` |  |
| `postalCode` | `String?` |  |
| `isDefault` | `Boolean` | `@default(false)` |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `user` | `User` | `@relation(fields: [userId], references: [id], onDelete: Cascade)` |

Block attributes: `@@index([userId, isDefault])`, `@@map("shipping_addresses")`

### Cart (table `carts`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `userId` | `String?` | `@unique` |
| `sessionId` | `String?` | `@unique` |
| `subtotal` | `Decimal` | `@default(0) @db.Decimal(12, 2)` |
| `itemCount` | `Int` | `@default(0)` |
| `expiresAt` | `DateTime?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `user` | `User?` | `@relation(fields: [userId], references: [id], onDelete: Cascade)` |
| `items` | `CartItem[]` |  |

Block attributes: `@@index([expiresAt])`, `@@map("carts")`

### CartItem (table `cart_items`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `cartId` | `String` |  |
| `productId` | `String` |  |
| `quantity` | `Int` | `@default(1)` |
| `price` | `Decimal` | `@db.Decimal(12, 2)` |
| `addedAt` | `DateTime` | `@default(now())` |
| `cart` | `Cart` | `@relation(fields: [cartId], references: [id], onDelete: Cascade)` |
| `product` | `Product` | `@relation(fields: [productId], references: [id], onDelete: Cascade)` |

Block attributes: `@@unique([cartId, productId])`, `@@map("cart_items")`

### Order (table `orders`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `orderNumber` | `String` | `@unique` |
| `userId` | `String` |  |
| `status` | `OrderStatus` | `@default(pending)` |
| `paymentStatus` | `PaymentStatus` | `@default(pending)` |
| `paymentMethod` | `PaymentMethod` | `@default(cod)` |
| `subtotal` | `Decimal` | `@db.Decimal(12, 2)` |
| `shippingCost` | `Decimal` | `@default(0) @db.Decimal(12, 2)` |
| `discount` | `Decimal` | `@default(0) @db.Decimal(12, 2)` |
| `tax` | `Decimal` | `@default(0) @db.Decimal(12, 2)` |
| `total` | `Decimal` | `@db.Decimal(12, 2)` |
| `couponCode` | `String?` |  |
| `couponDiscount` | `Decimal?` | `@db.Decimal(12, 2)` |
| `notes` | `String?` |  |
| `customerNotes` | `String?` |  |
| `cancelReason` | `String?` |  |
| `cancelledAt` | `DateTime?` |  |
| `shippingRecipientName` | `String` |  |
| `shippingPhone` | `String` |  |
| `shippingStreetAddress` | `String` |  |
| `shippingCity` | `String` |  |
| `shippingGovernorate` | `String` |  |
| `shippingPostalCode` | `String?` |  |
| `odooOrderId` | `Int?` |  |
| `odooSyncedAt` | `DateTime?` |  |
| `odooError` | `String?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `user` | `User` | `@relation(fields: [userId], references: [id], onDelete: Restrict)` |
| `items` | `OrderItem[]` |  |
| `reviews` | `Review[]` |  |
| `couponUsage` | `CouponUsage?` |  |
| `payments` | `Payment[]` |  |

Block attributes: `@@index([userId, createdAt])`, `@@index([status, createdAt])`, `@@index([paymentStatus])`, `@@map("orders")`

### OrderItem (table `order_items`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `orderId` | `String` |  |
| `productId` | `String?` |  |
| `quantity` | `Int` |  |
| `price` | `Decimal` | `@db.Decimal(12, 2)` |
| `subtotal` | `Decimal` | `@db.Decimal(12, 2)` |
| `inventoryReserved` | `Boolean` | `@default(false)` |
| `reservedAt` | `DateTime?` |  |
| `snapshotSku` | `String` |  |
| `snapshotNameAr` | `String` |  |
| `snapshotNameEn` | `String` |  |
| `snapshotPrice` | `Decimal` | `@db.Decimal(12, 2)` |
| `snapshotImage` | `String?` |  |
| `order` | `Order` | `@relation(fields: [orderId], references: [id], onDelete: Cascade)` |
| `product` | `Product?` | `@relation(fields: [productId], references: [id], onDelete: SetNull)` |

Block attributes: `@@index([orderId])`, `@@index([productId])`, `@@map("order_items")`

### Coupon (table `coupons`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `code` | `String` | `@unique` |
| `type` | `CouponType` |  |
| `value` | `Decimal` | `@db.Decimal(12, 2)` |
| `minOrderValue` | `Decimal` | `@default(0) @db.Decimal(12, 2)` |
| `maxDiscount` | `Decimal` | `@default(0) @db.Decimal(12, 2)` |
| `usageLimit` | `Int` | `@default(0)` |
| `usedCount` | `Int` | `@default(0)` |
| `perUserLimit` | `Int` | `@default(1)` |
| `isActive` | `Boolean` | `@default(true)` |
| `expiresAt` | `DateTime?` |  |
| `createdById` | `String` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `createdBy` | `User` | `@relation("CouponCreator", fields: [createdById], references: [id], onDelete: Restrict)` |
| `usages` | `CouponUsage[]` |  |
| `applicableProducts` | `Product[]` | `@relation("CouponProducts")` |
| `applicableCategories` | `Category[]` | `@relation("CouponCategories")` |

Block attributes: `@@index([isActive, expiresAt])`, `@@map("coupons")`

### CouponUsage (table `coupon_usages`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `couponId` | `String` |  |
| `userId` | `String` |  |
| `orderId` | `String` | `@unique` |
| `discount` | `Decimal` | `@db.Decimal(12, 2)` |
| `createdAt` | `DateTime` | `@default(now())` |
| `coupon` | `Coupon` | `@relation(fields: [couponId], references: [id], onDelete: Restrict)` |
| `user` | `User` | `@relation(fields: [userId], references: [id], onDelete: Restrict)` |
| `order` | `Order` | `@relation(fields: [orderId], references: [id], onDelete: Cascade)` |

Block attributes: `@@index([couponId, userId])`, `@@map("coupon_usages")`

### Review (table `reviews`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `productId` | `String` |  |
| `userId` | `String` |  |
| `orderId` | `String?` |  |
| `rating` | `Int` |  |
| `titleAr` | `String?` |  |
| `titleEn` | `String?` |  |
| `comment` | `String` |  |
| `isVerifiedPurchase` | `Boolean` | `@default(false)` |
| `isApproved` | `Boolean` | `@default(false)` |
| `helpfulVotes` | `Int` | `@default(0)` |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `product` | `Product` | `@relation(fields: [productId], references: [id], onDelete: Cascade)` |
| `user` | `User` | `@relation(fields: [userId], references: [id], onDelete: Cascade)` |
| `order` | `Order?` | `@relation(fields: [orderId], references: [id], onDelete: SetNull)` |

Block attributes: `@@unique([productId, userId])`, `@@index([productId, isApproved, createdAt])`, `@@index([userId, createdAt])`, `@@map("reviews")`

### Wishlist (table `wishlists`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `userId` | `String` | `@unique` |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `user` | `User` | `@relation(fields: [userId], references: [id], onDelete: Cascade)` |
| `products` | `Product[]` | `@relation("WishlistProducts")` |

Block attributes: `@@map("wishlists")`

### IdempotencyKey (table `idempotency_keys`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `key` | `String` | `@unique` |
| `userId` | `String` |  |
| `requestHash` | `String` |  |
| `status` | `String` |  |
| `result` | `Json?` |  |
| `processingTimeout` | `DateTime` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |

Block attributes: `@@index([processingTimeout])`, `@@map("idempotency_keys")`

### OutboxEvent (table `outbox_events`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `aggregateType` | `String` |  |
| `aggregateId` | `String` |  |
| `eventType` | `String` |  |
| `payload` | `Json` |  |
| `processed` | `Boolean` | `@default(false)` |
| `processedAt` | `DateTime?` |  |
| `lockedBy` | `String?` |  |
| `lockedUntil` | `DateTime?` |  |
| `retryCount` | `Int` | `@default(0)` |
| `maxRetries` | `Int` | `@default(5)` |
| `lastError` | `String?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |

Block attributes: `@@index([processed, lockedBy, lockedUntil])`, `@@index([aggregateId, eventType])`, `@@index([processed, createdAt])`, `@@map("outbox_events")`

### ReconciliationReport (table `reconciliation_reports`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `timestamp` | `DateTime` | `@default(now())` |
| `totalProducts` | `Int` |  |
| `syncedCount` | `Int` |  |
| `errorCount` | `Int` |  |
| `durationMs` | `Int?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `discrepancies` | `ReconciliationDiscrepancy[]` |  |

Block attributes: `@@index([timestamp])`, `@@map("reconciliation_reports")`

### ReconciliationDiscrepancy (table `reconciliation_discrepancies`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `reportId` | `String` |  |
| `sku` | `String` |  |
| `name` | `String` |  |
| `oldQuantity` | `Int` |  |
| `newQuantity` | `Int` |  |
| `difference` | `Int` |  |
| `report` | `ReconciliationReport` | `@relation(fields: [reportId], references: [id], onDelete: Cascade)` |

Block attributes: `@@map("reconciliation_discrepancies")`

### SiteSettings (table `site_settings`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `key` | `String` | `@unique @default("default")` |
| `colors` | `Json` |  |
| `updatedBy` | `String?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |

Block attributes: `@@map("site_settings")`

### Ad (table `ads`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `titleAr` | `String` |  |
| `titleEn` | `String` |  |
| `subtitleAr` | `String?` |  |
| `subtitleEn` | `String?` |  |
| `imageUrl` | `String` |  |
| `publicId` | `String?` |  |
| `linkUrl` | `String?` |  |
| `placement` | `AdPlacement` | `@default(homepage_banner)` |
| `isActive` | `Boolean` | `@default(true)` |
| `order` | `Int` | `@default(0)` |
| `startDate` | `DateTime?` |  |
| `endDate` | `DateTime?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |

Block attributes: `@@index([placement, isActive, order])`, `@@map("ads")`

### SiteContent (table `site_contents`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `section` | `String` | `@unique` |
| `data` | `Json` |  |
| `updatedBy` | `String?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |

Block attributes: `@@map("site_contents")`

### Payment (table `payments`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `orderId` | `String` |  |
| `attemptNumber` | `Int` |  |
| `status` | `PaymentStatus` | `@default(pending)` |
| `method` | `PaymentMethod` |  |
| `amount` | `Decimal` | `@db.Decimal(12, 2)` |
| `kashierOrderId` | `String` | `@unique` |
| `kashierSessionId` | `String?` | `@unique` |
| `kashierTransactionId` | `String?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `updatedAt` | `DateTime` | `@updatedAt` |
| `paidAt` | `DateTime?` |  |
| `failedAt` | `DateTime?` |  |
| `order` | `Order` | `@relation(fields: [orderId], references: [id], onDelete: Restrict)` |
| `webhookEvents` | `WebhookEvent[]` |  |

Block attributes: `@@unique([orderId, attemptNumber])`, `@@index([orderId, status])`, `@@map("payments")`

### WebhookEvent (table `webhook_events`)

| Field | Type | Attributes |
|---|---|---|
| `id` | `String` | `@id @default(uuid())` |
| `fingerprint` | `String` | `@unique` |
| `paymentId` | `String` |  |
| `eventData` | `Json` |  |
| `processed` | `Boolean` | `@default(false)` |
| `ignored` | `Boolean` | `@default(false)` |
| `ignoreReason` | `String?` |  |
| `createdAt` | `DateTime` | `@default(now())` |
| `payment` | `Payment` | `@relation(fields: [paymentId], references: [id], onDelete: Cascade)` |

Block attributes: `@@index([paymentId])`, `@@map("webhook_events")`


## Enumerations

| Enum | Values |
|---|---|
| `UserRole` | customer, admin, super_admin |
| `AuthProvider` | local, google |
| `ProductStatus` | active, draft, archived |
| `OrderStatus` | pending, pending_payment, pending_odoo, confirmed, processing, shipped, delivered, cancelled, refunded, failed |
| `PaymentStatus` | pending, paid, failed, expired, voided, refunded |
| `PaymentMethod` | cod, kashier, paymob, wallet |
| `CouponType` | percentage, fixed |
| `OtpPurpose` | phone_verify, password_reset, email_verify |
| `AdPlacement` | homepage_banner, homepage_mid, shop_sidebar, product_page |

Prisma also creates the implicit join tables `_CouponCategories`, `_CouponProducts` and `_WishlistProducts`.