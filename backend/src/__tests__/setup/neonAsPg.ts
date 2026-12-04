/**
 * Integration tests only: the production client uses the Neon serverless
 * driver (WebSocket), which cannot reach a plain local/CI PostgreSQL. This
 * shim maps `@prisma/adapter-neon` to the official `@prisma/adapter-pg`
 * (node-postgres over TCP). Same Prisma client, same SQL, same PostgreSQL
 * locking/isolation semantics; only the network transport differs.
 * The Neon WebSocket transport itself is NOT covered by these tests.
 *
 * API bridge: PrismaNeon takes { connectionString } whereas PrismaPg takes
 * a string directly. This wrapper extracts the connectionString.
 */
import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Drop-in replacement for PrismaNeon that uses PrismaPg under the hood.
 * Accepts the same { connectionString } config object that PrismaNeon expects.
 */
export class PrismaNeon extends PrismaPg {
  constructor(config: { connectionString: string }, options?: { schema?: string }) {
    super(config.connectionString, options);
  }
}
