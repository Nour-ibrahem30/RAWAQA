/**
 * Integration test helpers: real PostgreSQL (see setup/integrationEnv.ts for the
 * guard that only allows a local/CI database).
 */
import { prisma } from '../../../lib/prisma';

/** Empty every application table (keeps the migration history). */
export async function resetDb(): Promise<void> {
  const rows = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
  );
  if (rows.length === 0) return;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

let seq = 0;
export const uniq = (p = 'x'): string => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export async function createUser(over: Record<string, unknown> = {}) {
  return prisma.user.create({
    data: {
      email: `${uniq('u')}@example.com`,
      firstName: 'Test',
      lastName: 'User',
      role: 'customer',
      ...over,
    } as any,
  });
}

/** Run promises "at once" and settle all, so races are actually exercised. */
export async function concurrently<T>(fns: Array<() => Promise<T>>): Promise<PromiseSettledResult<T>[]> {
  return Promise.allSettled(fns.map((f) => f()));
}

export { prisma };
