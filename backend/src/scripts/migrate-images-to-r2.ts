/**
 * scripts/migrate-images-to-r2.ts — CLI for the Cloudinary → R2 image migration
 * =============================================================================
 * Usage (from backend/, staging first):
 *   npm run images:migrate -- --mode=inventory                 read-only report
 *   npm run images:migrate -- --mode=copy --dry-run            download + hash only
 *   npm run images:migrate -- --mode=copy [--limit=50]         copy to R2 (no DB writes)
 *   npm run images:migrate -- --mode=verify [--check-public]   re-check every object
 *   npm run images:migrate -- --mode=cutover                   show the DB changes
 *   npm run images:migrate -- --mode=cutover --apply           apply (journal written first)
 *   npm run images:migrate -- --mode=rollback --journal=<file> [--apply]
 *
 * Writes state, reports and journals to backend/migration-state/ (git-ignored).
 * Never deletes or changes anything in Cloudinary. Never prints credentials.
 * Take a database backup (Neon branch or snapshot) before --mode=cutover --apply.
 * =============================================================================
 */
import fs from 'fs';
import path from 'path';
import { prisma } from '../lib/prisma';
import { env } from '../config/env';
import { R2Client } from '../lib/storage/r2-client';
import {
  MigrationDb, MigrationState, emptyState, collectReferences, buildInventory,
  copyAsset, verifyAsset, cutover, rollback, JournalEntry, FieldRef,
} from '../migration/r2-image-migration';
import { parseCloudinaryUrl } from '../migration/cloudinary-url';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k!, v.length ? v.join('=') : 'true'] as const;
  })
);
const mode = args.get('mode') ?? 'inventory';
const apply = args.get('apply') === 'true';
const dryRun = args.get('dry-run') === 'true';
const limit = Number(args.get('limit') ?? '0') || Infinity;
const stateDir = path.resolve(args.get('state-dir') ?? 'migration-state');
const statePath = path.join(stateDir, 'r2-image-migration.json');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

const MODEL: Record<FieldRef['table'], string> = {
  product_images: 'productImage', categories: 'category', ads: 'ad', order_items: 'orderItem', site_contents: 'siteContent',
};

const db: MigrationDb = {
  productImages: () => prisma.productImage.findMany({ select: { id: true, url: true, publicId: true } }),
  categories: () => prisma.category.findMany({ select: { id: true, image: true } }),
  ads: () => prisma.ad.findMany({ select: { id: true, imageUrl: true, publicId: true } }),
  orderItems: () => prisma.orderItem.findMany({ where: { snapshotImage: { not: null } }, select: { id: true, snapshotImage: true } }),
  siteContents: () => prisma.siteContent.findMany({ select: { id: true, data: true } }),
  async updateField(ref, expected, next) {
    const delegate = (prisma as any)[MODEL[ref.table]];
    const where = ref.field === 'data'
      ? { id: ref.id, data: { equals: expected } }
      : { id: ref.id, [ref.field]: expected ?? null };
    const res = await delegate.updateMany({ where, data: { [ref.field]: next } });
    return res.count;
  },
};

const readState = (): MigrationState =>
  fs.existsSync(statePath) ? (JSON.parse(fs.readFileSync(statePath, 'utf8')) as MigrationState) : emptyState();
const writeJson = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file); // atomic replace, so an interrupted run never corrupts state
};
const r2 = () => new R2Client({
  accountId: env.R2_ACCOUNT_ID || '', accessKeyId: env.R2_ACCESS_KEY_ID || '',
  secretAccessKey: env.R2_SECRET_ACCESS_KEY || '', bucket: env.R2_BUCKET || '',
});
const log = (msg: string) => process.stdout.write(`${msg}\n`);

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const references = await collectReferences(db);
  const inv = buildInventory(references);
  log(`References: ${references.length} ${JSON.stringify(inv.byTable)}; unique assets: ${inv.assets.size}; unsupported: ${inv.unsupported.length}`);

  if (mode === 'inventory') {
    const file = path.join(stateDir, `inventory-${stamp}.json`);
    writeJson(file, {
      generatedAt: new Date().toISOString(),
      byTable: inv.byTable,
      assets: [...inv.assets.values()].map((a) => ({ originalUrl: a.originalUrl, r2Key: a.r2Key, publicId: a.publicId })),
      unsupported: inv.unsupported.map((r) => ({ table: r.table, id: r.id, url: r.value })),
      references: references.map((r) => ({ table: r.table, id: r.id, field: r.field, url: r.value })),
      note: 'frontend/src/lib/staticProducts.ts also contains hard-coded Cloudinary URLs (fallback data in code; not migrated by this script).',
    });
    log(`Inventory written to ${file}`);
    return;
  }

  const state = readState();

  if (mode === 'copy') {
    const client = dryRun ? (null as unknown as R2Client) : r2();
    let done = 0;
    for (const [originalUrl, asset] of inv.assets) {
      if (done >= limit) break;
      const prev = state.assets[originalUrl];
      if (prev && (prev.status === 'copied' || prev.status === 'verified')) continue; // resumable
      const source = references.find((r) => parseCloudinaryUrl(r.value)?.originalUrl === originalUrl)?.value ?? originalUrl;
      const s = await copyAsset(asset, source, { r2: client, dryRun });
      if (!dryRun) { state.assets[originalUrl] = s; writeJson(statePath, state); }
      log(`${s.status.padEnd(8)} ${asset.r2Key}${s.error ? `  (${s.error})` : ''}${dryRun ? `  sha256=${s.sha256 ?? '-'}` : ''}`);
      done++;
    }
    return;
  }

  if (mode === 'verify') {
    const client = r2();
    const counts: Record<string, number> = {};
    for (const s of Object.values(state.assets)) {
      if (s.status === 'pending') continue;
      const v = await verifyAsset(s, { r2: client, publicBaseUrl: env.R2_PUBLIC_BASE_URL, checkPublicUrl: args.get('check-public') === 'true' });
      state.assets[s.originalUrl] = v;
      counts[v.status] = (counts[v.status] ?? 0) + 1;
      if (v.status === 'failed') log(`failed   ${v.key}  (${v.error})`);
    }
    writeJson(statePath, state);
    const missing = [...inv.assets.keys()].filter((u) => !state.assets[u]).length;
    log(`Verify: ${JSON.stringify(counts)}; not copied yet: ${missing}`);
    return;
  }

  if (mode === 'cutover') {
    if (!env.R2_PUBLIC_BASE_URL) throw new Error('R2_PUBLIC_BASE_URL is required');
    const journalPath = path.join(stateDir, `cutover-journal-${stamp}.json`);
    const journal: JournalEntry[] = [];
    const result = await cutover(db, references, state, env.R2_PUBLIC_BASE_URL, apply, (e) => {
      const i = journal.indexOf(e);
      if (i === -1) journal.push(e);
      writeJson(journalPath, journal);
    });
    if (!apply) writeJson(path.join(stateDir, `cutover-plan-${stamp}.json`), result.journal);
    log(`${apply ? 'Applied' : 'Planned (no changes; add --apply)'}: ${apply ? result.updated : result.journal.length} update(s); ` +
      `skipped (asset not verified): ${result.skippedUnverified}; conflicts: ${result.conflicts}`);
    if (apply) log(`Rollback journal: ${journalPath}`);
    return;
  }

  if (mode === 'rollback') {
    const file = args.get('journal');
    if (!file) throw new Error('--journal=<cutover journal file> is required');
    const journal = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')) as JournalEntry[];
    const res = await rollback(db, journal, apply);
    log(`${apply ? 'Restored' : 'Would restore (add --apply)'}: ${res.restored}; conflicts: ${res.conflicts}`);
    return;
  }

  throw new Error(`Unknown --mode=${mode}`);
}

main()
  .catch((err) => { process.stderr.write(`Migration failed: ${(err as Error).message}\n`); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
