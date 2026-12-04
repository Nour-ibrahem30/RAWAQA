/**
 * jobs-worker.ts — Dedicated Cloudflare Worker for background processing
 * =============================================================================
 * Deployed separately from the HTTP API Worker (config: wrangler.jobs.toml).
 *
 *   scheduled()  Cron Triggers → jobs/scheduled.ts
 *                  * * * * *     outbox → queue dispatch
 *                  *\/30 * * * *  order expiry + outbox health
 *                  0 2 * * *     Odoo reconciliation (only if enabled)
 *                  30 3 * * *    maintenance cleanup
 *   queue()      rawaqa-jobs      → jobs/queue-consumer.ts handleJobsBatch
 *                rawaqa-jobs-dlq  → handleDeadLetterBatch
 *
 * Each invocation gets a fresh Prisma client (Neon WebSocket) that is closed at
 * the end, exactly like an HTTP request in the API Worker.
 * No Express, no node-cron, no timers at module scope.
 * =============================================================================
 */
import { runWithRequestPrisma } from './lib/prisma';
import { QueueBatch, QueueProducer } from './jobs/contracts';
import { handleJobsBatch, handleDeadLetterBatch } from './jobs/queue-consumer';
import { runScheduled } from './jobs/scheduled';

interface JobsEnv {
  JOBS_QUEUE?: QueueProducer;
  JOBS_DLQ_NAME?: string;
}

interface ScheduledController {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const DEFAULT_DLQ_NAME = 'rawaqa-jobs-dlq';

export default {
  async queue(batch: QueueBatch, env: JobsEnv): Promise<void> {
    const dlqName = env.JOBS_DLQ_NAME || DEFAULT_DLQ_NAME;
    await runWithRequestPrisma(async () => {
      if (batch.queue === dlqName) {
        await handleDeadLetterBatch(batch);
      } else {
        await handleJobsBatch(batch);
      }
    });
  },

  async scheduled(controller: ScheduledController, env: JobsEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runWithRequestPrisma(() => runScheduled(controller.cron, { queue: env.JOBS_QUEUE })));
  },

  // The jobs Worker exposes no HTTP API.
  async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  },
};
