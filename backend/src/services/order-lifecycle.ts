/**
 * order-lifecycle.ts — single source of truth for order/payment transitions
 * and the audit trail (F-03, F-05, F-06).
 *
 * Business rules that are NOT decided here (documented as open decisions in
 * docs/project-status/EXTERNAL-VERIFICATION-BLOCKERS.md):
 *  - refunds are not issued automatically; a paid order that is cancelled or
 *    paid late emits an event for manual refund/review in the Kashier dashboard;
 *  - returns after delivery are not supported by any endpoint.
 */
import type { Prisma } from '../generated/prisma/client';
import { OrderStatus } from '../generated/prisma/client';

/** Error for a refused transition (controllers map it to 400/409). */
export class TransitionError extends Error {
  constructor(message: string) {
    super(`Cannot transition: ${message}`);
    this.name = 'TransitionError';
  }
}

export type Actor = { id: string | null; role: string };
export const SYSTEM_WEBHOOK: Actor = { id: null, role: 'system:kashier-webhook' };

/**
 * Admin-editable order transitions. 'delivered' and 'cancelled' have side
 * effects on stock and are executed by confirmDelivery()/cancelOrder(); the
 * generic status update only handles the plain ones.
 */
export const ADMIN_ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending:         ['confirmed', 'processing', 'cancelled'],
  pending_payment: ['cancelled'], // confirmed only by a verified payment webhook
  pending_odoo:    ['confirmed', 'cancelled'],
  confirmed:       ['processing', 'shipped', 'cancelled'],
  processing:      ['shipped', 'cancelled'],
  shipped:         ['delivered'],
  delivered:       [],             // returns/refunds: no workflow (business decision)
  cancelled:       [],
  refunded:        [],
  failed:          [],
};

export function assertAdminOrderTransition(
  current: OrderStatus,
  next: OrderStatus,
  ctx: { paymentMethod: string; paymentStatus: string }
): void {
  if (current === next) throw new TransitionError(`order is already ${current}`);
  if (!ADMIN_ORDER_TRANSITIONS[current]?.includes(next)) {
    throw new TransitionError(`${current} -> ${next} is not allowed`);
  }
  // An online (non-COD) order cannot move forward to fulfilment unpaid.
  const forward: OrderStatus[] = ['confirmed', 'processing', 'shipped', 'delivered'];
  if (ctx.paymentMethod !== 'cod' && forward.includes(next) && ctx.paymentStatus !== 'paid') {
    throw new TransitionError(`${ctx.paymentMethod} order is not paid`);
  }
}

/** Statuses an ordinary customer may cancel from (F-05). */
export const CUSTOMER_CANCELLABLE: readonly OrderStatus[] = ['pending', 'pending_payment'];
/** Statuses an admin may cancel from (stock is released; paid orders need a manual refund). */
export const ADMIN_CANCELLABLE: readonly OrderStatus[] = ['pending', 'pending_payment', 'pending_odoo', 'confirmed', 'processing'];

export function assertCancellable(
  order: { status: OrderStatus; paymentStatus: string },
  isAdmin: boolean
): void {
  if (isAdmin) {
    if (!ADMIN_CANCELLABLE.includes(order.status)) throw new TransitionError(`cannot cancel an order that is ${order.status}`);
    return;
  }
  if (!CUSTOMER_CANCELLABLE.includes(order.status) || order.paymentStatus === 'paid') {
    throw new TransitionError(
      order.paymentStatus === 'paid'
        ? 'a paid order cannot be cancelled by the customer; contact support for a refund'
        : `cannot cancel an order that is ${order.status}`
    );
  }
}

/**
 * Admin payment-status edits (F-06). Online payment state is written only by
 * the signed webhook; admins may record cash collection / refund for COD.
 */
export function assertAdminPaymentTransition(
  order: { paymentMethod: string; paymentStatus: string },
  next: string
): void {
  if (order.paymentMethod !== 'cod') {
    throw new TransitionError(`${order.paymentMethod} payment status is set by the payment provider webhook only`);
  }
  const allowed: Record<string, string[]> = { pending: ['paid'], paid: ['refunded'] };
  if (!(allowed[order.paymentStatus] ?? []).includes(next)) {
    throw new TransitionError(`payment ${order.paymentStatus} -> ${next} is not allowed`);
  }
}

const SAFE_FIELDS = ['status', 'paymentStatus', 'paymentMethod', 'inventoryReserved', 'cancelReason'] as const;
type AuditState = Partial<Record<(typeof SAFE_FIELDS)[number], unknown>>;

/** Keep audit before/after to non-sensitive status fields only. */
export function pickAuditState(src: Record<string, unknown> | null | undefined): AuditState | undefined {
  if (!src) return undefined;
  const out: AuditState = {};
  for (const k of SAFE_FIELDS) if (k in src) out[k] = src[k];
  return out;
}

export async function writeAudit(
  tx: Prisma.TransactionClient,
  entry: {
    actor: Actor;
    action: string;
    targetType: string;
    targetId: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    reason?: string | null;
  }
): Promise<void> {
  await tx.adminAuditLog.create({
    data: {
      actorId: entry.actor.id,
      actorRole: entry.actor.role,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      before: (pickAuditState(entry.before) ?? undefined) as any,
      after: (pickAuditState(entry.after) ?? undefined) as any,
      reason: entry.reason ? entry.reason.slice(0, 500) : null,
    },
  });
}
