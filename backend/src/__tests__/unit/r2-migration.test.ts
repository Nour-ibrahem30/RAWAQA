/**
 * r2-migration.test.ts — Cloudinary URL parsing, inventory, copy (idempotent,
 * integrity-checked), verify, cutover (compare-and-set + journal) and rollback.
 * Cloudinary and R2 are in-memory fakes; the database is an in-memory fake.
 */
import { createHash } from 'crypto';

jest.mock('../../config/logger', () => ({ logInfo: jest.fn(), logWarn: jest.fn(), logError: jest.fn() }));

/* eslint-disable @typescript-eslint/no-var-requires */
const { parseCloudinaryUrl, isCloudinaryUrl } = require('../../migration/cloudinary-url');
const m = require('../../migration/r2-image-migration');

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const CLD = 'https://res.cloudinary.com/dr5welrvq/image/upload';

describe('parseCloudinaryUrl', () => {
  it('plain versioned URL', () => {
    const a = parseCloudinaryUrl(`${CLD}/v1788812702/rawaqa/products/chair/img-1.jpg`);
    expect(a).toMatchObject({ cloudName: 'dr5welrvq', version: '1788812702', publicId: 'rawaqa/products/chair/img-1', extension: 'jpg' });
    expect(a.originalUrl).toBe(`${CLD}/v1788812702/rawaqa/products/chair/img-1.jpg`);
    expect(a.r2Key).toBe('cloudinary/v1788812702/rawaqa/products/chair/img-1.jpg');
  });

  it('strips transformations so the ORIGINAL is copied, not a derivative', () => {
    const a = parseCloudinaryUrl(`${CLD}/q_auto,f_auto/c_limit,w_1200/v17/rawaqa/products/x.png`);
    expect(a.originalUrl).toBe(`${CLD}/v17/rawaqa/products/x.png`);
    const b = parseCloudinaryUrl(`${CLD}/w_400/rawaqa/categories/y.webp`);
    expect(b.originalUrl).toBe(`${CLD}/rawaqa/categories/y.webp`);
    expect(b.version).toBeNull();
  });

  it('same asset via different transformations maps to one key', () => {
    const a = parseCloudinaryUrl(`${CLD}/w_400/v5/a/b.jpg`);
    const b = parseCloudinaryUrl(`${CLD}/v5/a/b.jpg`);
    expect(a.r2Key).toBe(b.r2Key);
  });

  it('rejects other hosts, video/raw resources and fetch delivery', () => {
    expect(parseCloudinaryUrl('https://example.com/a.jpg')).toBeNull();
    expect(parseCloudinaryUrl('https://res.cloudinary.com/x/video/upload/v1/a.mp4')).toBeNull();
    expect(parseCloudinaryUrl('https://res.cloudinary.com/x/image/fetch/https://a.com/b.jpg')).toBeNull();
    expect(parseCloudinaryUrl('not a url')).toBeNull();
    expect(isCloudinaryUrl('/products/a.jpg')).toBe(false);
  });
});

// ─── fakes ───────────────────────────────────────────────────────────────────
const cloudinaryFiles = new Map<string, { body: Uint8Array; type: string }>();
const cloudinaryDownloads: string[] = [];
const fetchCloudinary = async (url: string) => {
  cloudinaryDownloads.push(url);
  const f = cloudinaryFiles.get(url);
  if (!f) return new Response('nope', { status: 404 });
  return new Response(f.body as any, { status: 200, headers: { 'content-type': f.type } });
};

class FakeR2 {
  objects = new Map<string, { body: Uint8Array; metadata: Record<string, string>; contentType: string }>();
  puts = 0;
  corruptOnRead = false;
  async putObject(key: string, body: Uint8Array, o: any) { this.puts++; this.objects.set(key, { body, metadata: o.metadata ?? {}, contentType: o.contentType }); return { etag: null }; }
  async headObject(key: string) { const x = this.objects.get(key); return x ? { contentLength: x.body.byteLength, contentType: x.contentType, etag: null, metadata: x.metadata } : null; }
  async getObject(key: string) {
    const x = this.objects.get(key);
    if (!x) return null;
    return { body: this.corruptOnRead ? new Uint8Array([...x.body, 0]) : x.body, contentType: x.contentType };
  }
  async deleteObject(key: string) { this.objects.delete(key); }
}

const makeDb = () => {
  const rows = {
    product_images: [{ id: 'p1', url: `${CLD}/v1/rawaqa/products/a.jpg`, publicId: 'rawaqa/products/a' }, { id: 'p2', url: 'https://cdn.example/other.jpg', publicId: null }],
    categories: [{ id: 'c1', image: `${CLD}/w_300/v2/rawaqa/categories/c.png` }, { id: 'c2', image: null }],
    ads: [{ id: 'a1', imageUrl: `${CLD}/v3/rawaqa/ads/ad.jpg`, publicId: 'rawaqa/ads/ad' }],
    order_items: [{ id: 'o1', snapshotImage: `${CLD}/v1/rawaqa/products/a.jpg` }],
    site_contents: [{ id: 's1', data: { hero: { image: `${CLD}/v4/rawaqa/content/hero.jpg`, title: 'x' }, list: [`${CLD}/v1/rawaqa/products/a.jpg`] } }],
  } as { [table: string]: any[] };
  const all = (t: string): any[] => rows[t] ?? [];
  const writes: Array<{ table: string; id: string; field: string }> = [];
  const db = {
    rows, writes,
    productImages: async () => all('product_images'),
    categories: async () => all('categories'),
    ads: async () => all('ads'),
    orderItems: async () => all('order_items'),
    siteContents: async () => all('site_contents').map((r) => ({ ...r, data: JSON.parse(JSON.stringify(r.data)) })),
    updateField: async (ref: any, expected: unknown, next: unknown) => {
      const row = all(ref.table).find((r) => r.id === ref.id);
      if (!row || JSON.stringify(row[ref.field] ?? null) !== JSON.stringify(expected ?? null)) return 0;
      row[ref.field] = next;
      writes.push({ table: ref.table, id: ref.id, field: ref.field });
      return 1;
    },
  };
  return db;
};

const seedCloudinary = () => {
  cloudinaryFiles.clear();
  cloudinaryDownloads.length = 0;
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
  cloudinaryFiles.set(`${CLD}/v1/rawaqa/products/a.jpg`, { body: jpg, type: 'image/jpeg' });
  cloudinaryFiles.set(`${CLD}/v2/rawaqa/categories/c.png`, { body: png, type: 'image/png' });
  cloudinaryFiles.set(`${CLD}/v3/rawaqa/ads/ad.jpg`, { body: jpg, type: 'image/jpeg' });
  cloudinaryFiles.set(`${CLD}/v4/rawaqa/content/hero.jpg`, { body: jpg, type: 'image/jpeg' });
};

const runCopy = async (db: any, r2: FakeR2, state: any) => {
  const inv = m.buildInventory(await m.collectReferences(db));
  for (const [orig, asset] of inv.assets) {
    const prev = state.assets[orig];
    if (prev && (prev.status === 'copied' || prev.status === 'verified')) continue;
    state.assets[orig] = await m.copyAsset(asset, orig, { r2, fetchFn: fetchCloudinary });
  }
  return inv;
};

beforeEach(seedCloudinary);

describe('inventory', () => {
  it('finds every Cloudinary reference including JSON content and order snapshots', async () => {
    const inv = m.buildInventory(await m.collectReferences(makeDb()));
    expect(inv.byTable).toEqual({ product_images: 1, categories: 1, ads: 1, order_items: 1, site_contents: 2 });
    expect(inv.assets.size).toBe(4); // a.jpg is shared by 3 references
    expect(inv.unsupported).toHaveLength(0);
  });

  it('is read-only', async () => {
    const db = makeDb();
    await m.collectReferences(db);
    expect(db.writes).toHaveLength(0);
  });
});

describe('copy', () => {
  it('copies originals byte-for-byte with checksum metadata and preserved MIME type', async () => {
    const db = makeDb(); const r2 = new FakeR2(); const state = m.emptyState();
    await runCopy(db, r2, state);
    for (const s of Object.values(state.assets) as any[]) {
      expect(s.status).toBe('copied');
      const obj = r2.objects.get(s.key)!;
      expect(sha(obj.body)).toBe(s.sha256);
      expect(obj.body).toEqual(cloudinaryFiles.get(s.originalUrl)!.body);
      expect(obj.metadata.sha256).toBe(s.sha256);
      expect(obj.contentType).toBe(cloudinaryFiles.get(s.originalUrl)!.type);
    }
    expect(db.writes).toHaveLength(0); // copy never writes the database
  });

  it('downloads the untransformed original URL', async () => {
    await runCopy(makeDb(), new FakeR2(), m.emptyState());
    expect(cloudinaryDownloads).toContain(`${CLD}/v2/rawaqa/categories/c.png`);
    expect(cloudinaryDownloads.some((u) => u.includes('w_300'))).toBe(false);
  });

  it('is resumable and idempotent (no duplicate objects or uploads)', async () => {
    const db = makeDb(); const r2 = new FakeR2(); const state = m.emptyState();
    await runCopy(db, r2, state);
    const puts = r2.puts;
    await runCopy(db, r2, state);                 // resumed run: skipped via state
    expect(r2.puts).toBe(puts);
    const fresh = m.emptyState();
    await runCopy(db, r2, fresh);                 // state lost: same sha256 in R2 → no re-upload
    expect(r2.puts).toBe(puts);
    expect(r2.objects.size).toBe(4);
  });

  it('records failures without stopping, and a later run retries them', async () => {
    cloudinaryFiles.delete(`${CLD}/v3/rawaqa/ads/ad.jpg`);
    const db = makeDb(); const r2 = new FakeR2(); const state = m.emptyState();
    await runCopy(db, r2, state);
    const failed = Object.values(state.assets).filter((s: any) => s.status === 'failed') as any[];
    expect(failed).toHaveLength(1);
    expect(failed[0].error).toMatch(/HTTP 404/);
    seedCloudinary();
    await runCopy(db, r2, state);
    expect(Object.values(state.assets).every((s: any) => s.status === 'copied')).toBe(true);
  });

  it('detects corruption after upload', async () => {
    const r2 = new FakeR2(); r2.corruptOnRead = true;
    const state = m.emptyState();
    await runCopy(makeDb(), r2, state);
    expect(Object.values(state.assets).every((s: any) => s.status === 'failed' && /Checksum mismatch/.test(s.error))).toBe(true);
  });

  it('dry run downloads and hashes but writes nothing', async () => {
    const r2 = new FakeR2();
    const inv = m.buildInventory(await m.collectReferences(makeDb()));
    for (const [orig, asset] of inv.assets) {
      const s = await m.copyAsset(asset, orig, { r2: null, fetchFn: fetchCloudinary, dryRun: true });
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(r2.objects.size).toBe(0);
  });

  it('rejects non-image responses', async () => {
    cloudinaryFiles.set(`${CLD}/v1/rawaqa/products/a.jpg`, { body: new Uint8Array([1]), type: 'text/html' });
    const state = m.emptyState();
    await runCopy(makeDb(), new FakeR2(), state);
    expect(state.assets[`${CLD}/v1/rawaqa/products/a.jpg`].error).toMatch(/content type/);
  });
});

describe('verify', () => {
  it('marks matching objects verified and catches tampering', async () => {
    const r2 = new FakeR2(); const state = m.emptyState();
    await runCopy(makeDb(), r2, state);
    const entries = Object.values(state.assets) as any[];
    r2.objects.get(entries[0].key)!.body = new Uint8Array([0]);
    const out = await Promise.all(entries.map((s) => m.verifyAsset(s, { r2 })));
    expect(out.filter((s: any) => s.status === 'verified')).toHaveLength(entries.length - 1);
    expect(out.find((s: any) => s.status === 'failed').error).toMatch(/checksum/);
  });

  it('optionally checks the public URL', async () => {
    const r2 = new FakeR2(); const state = m.emptyState();
    await runCopy(makeDb(), r2, state);
    const s = Object.values(state.assets)[0] as any;
    const pubFetch = async (url: string) => {
      const key = decodeURIComponent(url.replace('https://media.example/', ''));
      const o = r2.objects.get(key);
      return o ? new Response(o.body as any, { status: 200 }) : new Response(null, { status: 404 });
    };
    expect((await m.verifyAsset(s, { r2, publicBaseUrl: 'https://media.example', fetchFn: pubFetch, checkPublicUrl: true })).status).toBe('verified');
    const notPublic = async () => new Response(null, { status: 403 });
    expect((await m.verifyAsset(s, { r2, publicBaseUrl: 'https://media.example', fetchFn: notPublic, checkPublicUrl: true })).error).toMatch(/HTTP 403/);
  });
});

describe('cutover and rollback', () => {
  const prepare = async () => {
    const db = makeDb(); const r2 = new FakeR2(); const state = m.emptyState();
    await runCopy(db, r2, state);
    for (const [k, s] of Object.entries(state.assets)) state.assets[k] = await m.verifyAsset(s, { r2 });
    return { db, state, refs: await m.collectReferences(db) };
  };
  const BASE = 'https://media.rawaqa.example';

  it('plan mode changes nothing', async () => {
    const { db, state, refs } = await prepare();
    const res = await m.cutover(db, refs, state, BASE, false);
    expect(res.journal.length).toBeGreaterThan(0);
    expect(db.writes).toHaveLength(0);
  });

  it('updates all references, preserves ordering fields and records R2 publicIds', async () => {
    const { db, state, refs } = await prepare();
    const res = await m.cutover(db, refs, state, BASE, true);
    expect(res.conflicts).toBe(0);
    expect(db.rows.product_images![0].url).toBe(`${BASE}/cloudinary/v1/rawaqa/products/a.jpg`);
    expect(db.rows.product_images![0].publicId).toBe('r2:cloudinary/v1/rawaqa/products/a.jpg');
    expect(db.rows.product_images![1].url).toBe('https://cdn.example/other.jpg'); // non-Cloudinary untouched
    expect(db.rows.categories![0].image).toBe(`${BASE}/cloudinary/v2/rawaqa/categories/c.png`);
    expect(db.rows.ads![0].publicId).toBe('r2:cloudinary/v3/rawaqa/ads/ad.jpg');
    expect(db.rows.order_items![0].snapshotImage).toBe(`${BASE}/cloudinary/v1/rawaqa/products/a.jpg`);
    expect(db.rows.site_contents![0].data.hero).toEqual({ image: `${BASE}/cloudinary/v4/rawaqa/content/hero.jpg`, title: 'x' });
    expect(db.rows.site_contents![0].data.list).toEqual([`${BASE}/cloudinary/v1/rawaqa/products/a.jpg`]);
  });

  it('never points the database at an unverified object', async () => {
    const { db, state, refs } = await prepare();
    const key = `${CLD}/v3/rawaqa/ads/ad.jpg`;
    state.assets[key].status = 'failed';
    const res = await m.cutover(db, refs, state, BASE, true);
    expect(res.skippedUnverified).toBe(1);
    expect(db.rows.ads![0].imageUrl).toBe(key);
  });

  it('compare-and-set: rows edited since the inventory are not overwritten', async () => {
    const { db, state, refs } = await prepare();
    db.rows.categories![0].image = 'https://new.example/admin-changed.png';
    const res = await m.cutover(db, refs, state, BASE, true);
    expect(res.conflicts).toBe(1);
    expect(db.rows.categories![0].image).toBe('https://new.example/admin-changed.png');
  });

  it('journal is written before each change and rollback restores every original value', async () => {
    const { db, state, refs } = await prepare();
    const before = JSON.parse(JSON.stringify(db.rows));
    const journal: any[] = [];
    await m.cutover(db, refs, state, BASE, true, (e: any) => { if (!journal.includes(e)) journal.push(e); });
    expect(journal.every((e) => e.applied)).toBe(true);

    expect((await m.rollback(db, journal, false)).restored).toBe(journal.length); // dry run
    expect(JSON.stringify(db.rows)).not.toBe(JSON.stringify(before));

    const res = await m.rollback(db, journal, true);
    expect(res).toEqual({ restored: journal.length, conflicts: 0 });
    expect(db.rows).toEqual(before);
  });

  it('rollback does not clobber values changed after the cutover', async () => {
    const { db, state, refs } = await prepare();
    const res = await m.cutover(db, refs, state, BASE, true);
    db.rows.categories![0].image = 'https://new.example/changed-after.png';
    const rb = await m.rollback(db, res.journal, true);
    expect(rb.conflicts).toBe(1);
    expect(db.rows.categories![0].image).toBe('https://new.example/changed-after.png');
  });
});
