/**
 * jobs/dispatch-policy.ts — single source of truth for "may outbox events be
 * claimed / processed / sent?" (FX-02).
 *
 * Contract (fail closed):
 *  - JOBS_DISPATCH_ENABLED  master switch for EVERY runtime (Cloudflare jobs
 *    Worker dispatcher + queue consumers, Node polling worker, direct calls).
 *    Only the exact string "true" enables it; missing, "false", "TRUE", "1",
 *    "yes" or anything else means DISABLED (env.ts transform `val === 'true'`).
 *  - OUTBOX_WORKER_ENABLED  Node-only extra switch for the polling worker
 *    (default "true" for backward compatibility; "false" turns the Node
 *    poller off even when dispatch is enabled). It can never enable dispatch
 *    on its own.
 *  - ENABLE_WORKERS (server.ts) still decides whether the Node server starts
 *    background workers at all; it can never enable outbox dispatch on its own.
 *
 * The guard is enforced at the shared boundaries (lease acquisition, event
 * processing, DLQ handling), not only at startup, so a direct call cannot
 * bypass it. Values are read at call time.
 */
import { env } from '../config/env';

export const isOutboxDispatchEnabled = (): boolean => env.JOBS_DISPATCH_ENABLED === true;

/** Node polling worker: master switch AND its own switch. */
export const isNodeOutboxWorkerEnabled = (): boolean =>
  isOutboxDispatchEnabled() && env.OUTBOX_WORKER_ENABLED === true;

export const DISPATCH_DISABLED_REASON = 'JOBS_DISPATCH_ENABLED is not "true"';
