/**
 * migration/r2-image-migration.ts — Cloudinary → R2 image migration (library)
 * =============================================================================
 * Phases (each one explicit; see scripts/migrate-images-to-r2.ts):
 *   inventory  read-only: list every Cloudinary reference in the database
 *   copy       download each ORIGINAL asset, upload to R2 under a deterministic
 *              key with sha256 metadata, re-read and compare (no DB writes)
 *   verify     re-read every R2 object (+ optional public URL) and compare sha256
 *   cutover    update DB references for VERIFIED assets only, compare-and-set,
 *              writing a rollback journal first
 *   rollback   restore the old references from a journal, compare-and-set
 * Never deletes or modifies anything in Cloudinary. Resumable: state is saved
 * after every asset and objects already in R2 with the same sha256 are skipped.
 * =============================================================================
 */
import { createHash } from 'crypto';
import { R2Client } from '../lib/storage/r2-client';
import { IMAGE_CACHE_CONTROL, R2_PUBLIC_ID_PREFIX } from '../lib/storage/image-storage';
import { isCloudinaryUrl, parseCloudinaryUrl, CloudinaryAsset } from './cloudinary-url';

// ─── Database access (narrow interface so it can be faked in tests) ─────────

export interface MigrationDb {
  productImages(): Promise<Array<{ id: string; url: string; publicId: string | null }>>;
  categories(): Promise<Array<{ id: string; image: string | null }>>;
  ads(): Promise<Array<{ id: string; imageUrl: string; publicId: string | null }>>;
  orderItems(): Promise<Array<{ id: string; snapshotImage: string | null }>>;
  siteContents(): Promise<Array<{ id: string; data: unknown }>>;
  /** Compare-and-set; returns rows changed (0 when the current value differs). */
  updateField(ref: FieldRef, expected: unknown, next: unknown): Promise<number>;
}

export type Table = 'product_images' | 'categories' | 'ads' | 'order_items' | 'site_contents';
export interface FieldRef { table: Table; id: string; field: string }

export interface Reference extends FieldRef {
  value: string;                 // current URL (for JSON fields: the URL inside the document)
  publicId?: string | null;      // companion publicId column, if any
}

export interface AssetState {
  sourceUrl: string;
  originalUrl: string;
  key: string;
  status: 'pending' | 'copied' | 'verified' | 'failed';
  sha256?: string;
  bytes?: number;
  contentType?: string;
  error?: string;
  updatedAt: string;
}

export interface MigrationState {
  version: 1;
  assets: Record<string, AssetState>; // keyed by originalUrl
}

export const emptyState = (): MigrationState => ({ version: 1, assets: {} });

const collectJsonUrls = (value: unknown, out: Set<string>): void => {
  if (isCloudinaryUrl(value)) out.add(value);
  else if (Array.isArray(value)) value.forEach((v) => collectJsonUrls(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectJsonUrls(v, out));
};

const replaceJsonUrls = (value: unknown, map: Map<string, string>): unknown => {
  if (typeof value === 'string') return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => replaceJsonUrls(v, map));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceJsonUrls(v, map)]));
  }
  return value;
};

/** Read-only scan of every column that can hold an image URL. */
export const collectReferences = async (db: MigrationDb): Promise<Reference[]> => {
  const refs: Reference[] = [];
  for (const r of await db.productImages()) if (isCloudinaryUrl(r.url)) refs.push({ table: 'product_images', id: r.id, field: 'url', value: r.url, publicId: r.publicId });
  for (const r of await db.categories()) if (isCloudinaryUrl(r.image)) refs.push({ table: 'categories', id: r.id, field: 'image', value: r.image! });
  for (const r of await db.ads()) if (isCloudinaryUrl(r.imageUrl)) refs.push({ table: 'ads', id: r.id, field: 'imageUrl', value: r.imageUrl, publicId: r.publicId });
  for (const r of await db.orderItems()) if (isCloudinaryUrl(r.snapshotImage)) refs.push({ table: 'order_items', id: r.id, field: 'snapshotImage', value: r.snapshotImage! });
  for (const r of await db.siteContents()) {
    const urls = new Set<string>();
    collectJsonUrls(r.data, urls);
    for (const u of urls) refs.push({ table: 'site_contents', id: r.id, field: 'data', value: u });
  }
  return refs;
};

export interface Inventory {
  references: Reference[];
  assets: Map<string, CloudinaryAsset>; // originalUrl → asset
  unsupported: Reference[];
  byTable: Record<string, number>;
}

export const buildInventory = (references: Reference[]): Inventory => {
  const assets = new Map<string, CloudinaryAsset>();
  const unsupported: Reference[] = [];
  const byTable: Record<string, number> = {};
  for (const ref of references) {
    byTable[ref.table] = (byTable[ref.table] ?? 0) + 1;
    const asset = parseCloudinaryUrl(ref.value);
    if (!asset) unsupported.push(ref);
    else assets.set(asset.originalUrl, asset);
  }
  return { references, assets, unsupported, byTable };
};

// ─── Copy & verify ──────────────────────────────────────────────────────────

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const now = () => new Date().toISOString();

export interface CopyOptions {
  r2: R2Client;
  fetchFn?: FetchFn;
  dryRun?: boolean;
  onState?: (s: AssetState) => Promise<void> | void;
}

/** Copies one asset. Idempotent: an object with the same sha256 already in R2 is not uploaded again. */
export const copyAsset = async (asset: CloudinaryAsset, sourceUrl: string, opts: CopyOptions): Promise<AssetState> => {
  const fetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
  const base: AssetState = { sourceUrl, originalUrl: asset.originalUrl, key: asset.r2Key, status: 'pending', updatedAt: now() };
  try {
    const res = await fetchFn(asset.originalUrl);
    if (!res.ok) throw new Error(`Cloudinary download failed with HTTP ${res.status}`);
    const body = new Uint8Array(await res.arrayBuffer());
    if (body.byteLength === 0) throw new Error('Cloudinary returned an empty file');
    const contentType = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0]!.trim();
    if (!contentType.startsWith('image/')) throw new Error(`Unexpected content type ${contentType}`);
    const digest = sha256(body);
    const info = { sha256: digest, bytes: body.byteLength, contentType };

    if (opts.dryRun) return { ...base, ...info, status: 'pending', updatedAt: now() };

    const existing = await opts.r2.headObject(asset.r2Key);
    if (!(existing && existing.metadata['sha256'] === digest && existing.contentLength === body.byteLength)) {
      await opts.r2.putObject(asset.r2Key, body, {
        contentType,
        cacheControl: IMAGE_CACHE_CONTROL,
        metadata: { sha256: digest, 'source-url': asset.originalUrl, 'source-public-id': asset.publicId },
      });
    }

    // Read back and compare bytes (integrity check)
    const stored = await opts.r2.getObject(asset.r2Key);
    if (!stored) throw new Error('Object missing after upload');
    if (sha256(stored.body) !== digest) throw new Error('Checksum mismatch after upload');

    return { ...base, ...info, status: 'copied', updatedAt: now() };
  } catch (err) {
    return { ...base, status: 'failed', error: (err as Error).message.slice(0, 300), updatedAt: now() };
  }
};

export interface VerifyOptions {
  r2: R2Client;
  publicBaseUrl?: string;
  fetchFn?: FetchFn;
  checkPublicUrl?: boolean;
}

/** Re-reads the object (and optionally its public URL) and compares sha256. */
export const verifyAsset = async (s: AssetState, opts: VerifyOptions): Promise<AssetState> => {
  try {
    if (!s.sha256) throw new Error('No source checksum recorded; run copy first');
    const obj = await opts.r2.getObject(s.key);
    if (!obj) throw new Error('Object not found in R2');
    if (sha256(obj.body) !== s.sha256) throw new Error('R2 object checksum mismatch');
    if (opts.checkPublicUrl && opts.publicBaseUrl) {
      const fetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
      const pub = await fetchFn(publicUrl(opts.publicBaseUrl, s.key));
      if (!pub.ok) throw new Error(`Public URL returned HTTP ${pub.status}`);
      if (sha256(new Uint8Array(await pub.arrayBuffer())) !== s.sha256) throw new Error('Public URL checksum mismatch');
    }
    return { ...s, status: 'verified', error: undefined, updatedAt: now() };
  } catch (err) {
    return { ...s, status: 'failed', error: (err as Error).message.slice(0, 300), updatedAt: now() };
  }
};

export const publicUrl = (base: string, key: string): string =>
  `${base.replace(/\/+$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}`;

// ─── Cutover & rollback ─────────────────────────────────────────────────────

export interface JournalEntry {
  ref: FieldRef;
  before: unknown;
  after: unknown;
  applied: boolean;
  /** companion publicId column update */
  publicIdBefore?: string | null;
  publicIdAfter?: string | null;
}

export interface CutoverResult {
  journal: JournalEntry[];
  updated: number;
  skippedUnverified: number;
  conflicts: number;
}

/**
 * Builds and (when apply=true) applies DB updates for verified assets only.
 * Every update is compare-and-set: rows edited since the inventory are left
 * untouched and reported as conflicts.
 */
export const cutover = async (
  db: MigrationDb,
  references: Reference[],
  state: MigrationState,
  publicBaseUrl: string,
  apply: boolean,
  onEntry?: (e: JournalEntry) => Promise<void> | void
): Promise<CutoverResult> => {
  const journal: JournalEntry[] = [];
  let updated = 0, skippedUnverified = 0, conflicts = 0;

  const targetFor = (url: string): { url: string; key: string } | null => {
    const asset = parseCloudinaryUrl(url);
    const s = asset ? state.assets[asset.originalUrl] : undefined;
    if (!asset || !s || s.status !== 'verified') return null;
    return { url: publicUrl(publicBaseUrl, s.key), key: s.key };
  };

  // Scalar columns
  for (const ref of references.filter((r) => r.table !== 'site_contents')) {
    const target = targetFor(ref.value);
    if (!target) { skippedUnverified++; continue; }
    const entry: JournalEntry = { ref: { table: ref.table, id: ref.id, field: ref.field }, before: ref.value, after: target.url, applied: false };
    if (ref.table === 'product_images' || ref.table === 'ads') {
      entry.publicIdBefore = ref.publicId ?? null;
      entry.publicIdAfter = `${R2_PUBLIC_ID_PREFIX}${target.key}`;
    }
    if (apply) {
      await onEntry?.(entry); // journal first, then write
      const n = await db.updateField(entry.ref, entry.before, entry.after);
      if (n === 1) {
        if (entry.publicIdAfter !== undefined) {
          await db.updateField({ ...entry.ref, field: 'publicId' }, entry.publicIdBefore, entry.publicIdAfter);
        }
        entry.applied = true;
        updated++;
      } else conflicts++;
      await onEntry?.(entry);
    }
    journal.push(entry);
  }

  // JSON documents (one update per document)
  const docs = new Map<string, Reference[]>();
  for (const ref of references.filter((r) => r.table === 'site_contents')) docs.set(ref.id, [...(docs.get(ref.id) ?? []), ref]);
  if (docs.size > 0) {
    const current = new Map((await db.siteContents()).map((d) => [d.id, d.data]));
    for (const [id, refs] of docs) {
      const map = new Map<string, string>();
      for (const r of refs) { const t = targetFor(r.value); if (t) map.set(r.value, t.url); else skippedUnverified++; }
      if (map.size === 0) continue;
      const before = current.get(id);
      const after = replaceJsonUrls(before, map);
      const entry: JournalEntry = { ref: { table: 'site_contents', id, field: 'data' }, before, after, applied: false };
      if (apply) {
        await onEntry?.(entry);
        const n = await db.updateField(entry.ref, before, after);
        if (n === 1) { entry.applied = true; updated++; } else conflicts++;
        await onEntry?.(entry);
      }
      journal.push(entry);
    }
  }
  return { journal, updated, skippedUnverified, conflicts };
};

/** Restores journal entries that were applied. Compare-and-set against the migrated value. */
export const rollback = async (db: MigrationDb, journal: JournalEntry[], apply: boolean): Promise<{ restored: number; conflicts: number }> => {
  let restored = 0, conflicts = 0;
  for (const e of [...journal].reverse()) {
    if (!e.applied) continue;
    if (!apply) { restored++; continue; }
    const n = await db.updateField(e.ref, e.after, e.before);
    if (n === 1) {
      if (e.publicIdAfter !== undefined) await db.updateField({ ...e.ref, field: 'publicId' }, e.publicIdAfter, e.publicIdBefore ?? null);
      restored++;
    } else conflicts++;
  }
  return { restored, conflicts };
};
