# Odoo (ERP)

**Status: code only, disabled by configuration, never verified against a real Odoo.** `ODOO_SYNC_ENABLED=false` in `backend/wrangler.toml` and by default.

## What it is and why
Odoo is an ERP system. The plan is for RAWAQA orders to appear in Odoo and for Odoo stock quantities to correct RAWAQA inventory.

## Where
| File | Role |
|---|---|
| `backend/src/services/odoo.service.ts` | JSON-RPC client. `authenticate()` posts to `/web/session/authenticate`; `executeKw()` posts to `/web/dataset/call_kw`. Methods: `getProductInventory(sku)`, `getMultipleProductsInventory(skus)`, `getAllProducts(limit)`, `createOrder(order)` (creates a `sale.order`), `updateOrderStatus(id, status)`, `getOrder(id)`, `testConnection()` |
| `backend/src/workers/outbox.worker.ts` | On `OrderCreated` calls `createOrder` and stores `odooOrderId` and `odooSyncedAt`; on `OrderStatusChanged` calls `updateOrderStatus`. Both only when `ODOO_SYNC_ENABLED` |
| `backend/src/workers/inventory-reconciliation.worker.ts` | Reads quantities by SKU (`default_code`, `qty_available`) and writes `onHandQuantity`, `availableQuantity`, `lastSyncedAt`; writes `reconciliation_reports`. Skips when `ODOO_SYNC_ENABLED` is false |
| `backend/prisma/schema.prisma` | `orders.odooOrderId`, `odooSyncedAt`, `odooError`; `products.odooProductId`; `OrderStatus.pending_odoo` |

## How it works
Orders and status changes are written to `outbox_events` in the same transaction as the business change. The outbox worker (Node only) reads them and calls Odoo. Reconciliation runs on a cron (`RECONCILIATION_CRON`) and pulls stock from Odoo to RAWAQA.

## Configuration
`ODOO_SYNC_ENABLED`, `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `ODOO_PASSWORD`, `ODOO_TIMEOUT` (30000), `ODOO_MAX_RETRIES` (3), `ODOO_RETRY_DELAY` (1000), `ODOO_SYNC_INTERVAL_HOURS` (6), `RECONCILIATION_ENABLED`, `RECONCILIATION_CRON`, `RECONCILIATION_AUTO_CORRECT_THRESHOLD_MINUTES`, `RECONCILIATION_ALERT_EMAIL`.

## Limitations
- Not implemented: product or customer synchronisation (`getAllProducts` has no caller) and push of payments.
- The workers do not run on Cloudflare Workers; no evidence a Node host runs them.
- Field mapping was written without access to the client's Odoo version and is unconfirmed.
- No tests.
- Blocked on an Odoo URL, database name and service account.

The earlier Odoo specification (adapter and queue design) is archived in [../archive/integration-specs/](../archive/integration-specs/) and does not describe this code.
