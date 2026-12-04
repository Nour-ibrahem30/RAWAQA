/**
 * r2-storage.test.ts — SigV4 (AWS published vectors), R2 client, image validation,
 * upload storage, deletion and the raw upload endpoint. R2 is a fake in-memory
 * S3 endpoint behind a mocked fetch; nothing touches the network.
 */
import { createHash } from 'crypto';

jest.mock('../../config/logger', () => ({ logInfo: jest.fn(), logWarn: jest.fn(), logError: jest.fn() }));

/* eslint-disable @typescript-eslint/no-var-requires */
const { signRequest, sha256Hex } = require('../../lib/storage/sigv4');
const { R2Client } = require('../../lib/storage/r2-client');
const storage = require('../../lib/storage/image-storage');
const { detectImageType, matchesDeclaredType } = require('../../lib/image-validation');
const { env } = require('../../config/env');

const AWS_CREDS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  service: 's3',
};
const AWS_DATE = new Date('2013-05-24T00:00:00Z');

describe('SigV4 (AWS S3 documentation examples)', () => {
  it('GET Object example', () => {
    const h = signRequest({
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      headers: { range: 'bytes=0-9' },
      payloadHash: sha256Hex(''),
      credentials: AWS_CREDS,
      date: AWS_DATE,
    });
    expect(h.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
      'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
      'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
    );
  });

  it('PUT Object example (path encoding of $)', () => {
    const body = 'Welcome to Amazon S3.';
    const h = signRequest({
      method: 'PUT',
      url: 'https://examplebucket.s3.amazonaws.com/test$file.text',
      headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      payloadHash: sha256Hex(body),
      credentials: AWS_CREDS,
      date: AWS_DATE,
    });
    expect(h['x-amz-content-sha256']).toBe('44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072');
    expect(h.authorization).toContain('Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });
});

// ─── Fake R2 endpoint ────────────────────────────────────────────────────────
const objects = new Map<string, { body: Uint8Array; headers: Record<string, string> }>();
const requests: Array<{ method: string; url: string; headers: Record<string, string> }> = [];

const fakeFetch = async (url: string, init: any = {}): Promise<Response> => {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = init.headers ?? {};
  requests.push({ method, url, headers });
  if (!String(headers.authorization || '').startsWith('AWS4-HMAC-SHA256 Credential=key-id/')) return new Response('denied', { status: 403 });
  const key = decodeURIComponent(new URL(url).pathname.replace(/^\/media\//, ''));
  if (method === 'PUT') {
    const body = new Uint8Array(init.body);
    if (sha256Hex(body) !== headers['x-amz-content-sha256']) return new Response('bad hash', { status: 400 });
    objects.set(key, { body, headers });
    return new Response(null, { status: 200, headers: { etag: '"etag"' } });
  }
  const o = objects.get(key);
  if (method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
  if (!o) return new Response(null, { status: 404 });
  const h: Record<string, string> = { 'content-length': String(o.body.byteLength), 'content-type': o.headers['content-type'] ?? '' };
  for (const [k, v] of Object.entries(o.headers)) if (k.startsWith('x-amz-meta-')) h[k] = v;
  return new Response(method === 'HEAD' ? null : (o.body as any), { status: 200, headers: h });
};

const client = new R2Client(
  { accountId: 'acct', accessKeyId: 'key-id', secretAccessKey: 'secret', bucket: 'media', endpoint: 'https://acct.r2.example' },
  fakeFetch as any
);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1]);
const HTML = new TextEncoder().encode('<html><script>alert(1)</script>');

beforeEach(() => {
  objects.clear();
  requests.length = 0;
  Object.assign(env, {
    STORAGE_PROVIDER: 'r2', R2_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'key-id', R2_SECRET_ACCESS_KEY: 'secret',
    R2_BUCKET: 'media', R2_PUBLIC_BASE_URL: 'https://media.rawaqa.example', UPLOAD_MAX_FILE_SIZE: 1024,
    UPLOAD_ALLOWED_TYPES: 'image/jpeg,image/png,image/webp',
  });
  storage.setR2ClientForTests(client);
});

describe('R2 client', () => {
  it('put / head / get / delete round trip with metadata', async () => {
    await client.putObject('a/b.png', PNG, { contentType: 'image/png', cacheControl: 'public, max-age=60', metadata: { sha256: 'abc' } });
    const head = await client.headObject('a/b.png');
    expect(head).toMatchObject({ contentLength: PNG.byteLength, contentType: 'image/png', metadata: { sha256: 'abc' } });
    expect((await client.getObject('a/b.png')).body).toEqual(PNG);
    await client.deleteObject('a/b.png');
    expect(await client.headObject('a/b.png')).toBeNull();
    await expect(client.deleteObject('a/b.png')).resolves.toBeUndefined(); // idempotent
  });

  it('signs every request and never sends the secret', async () => {
    await client.putObject('x.png', PNG, { contentType: 'image/png' });
    for (const r of requests) {
      expect(r.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /);
      expect(JSON.stringify(r)).not.toContain('secret');
    }
  });

  it('rejects path traversal keys', () => {
    expect(() => client.objectUrl('../x')).toThrow();
    expect(() => client.objectUrl('/abs')).toThrow();
  });

  it('surfaces HTTP errors', async () => {
    const bad = new R2Client({ accountId: 'a', accessKeyId: 'wrong', secretAccessKey: 's', bucket: 'media', endpoint: 'https://x' }, fakeFetch as any);
    await expect(bad.putObject('k.png', PNG, { contentType: 'image/png' })).rejects.toThrow(/HTTP 403/);
  });
});

describe('image validation', () => {
  it('detects real types from content', () => {
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(JPEG)).toBe('image/jpeg');
    expect(detectImageType(WEBP)).toBe('image/webp');
    expect(detectImageType(HTML)).toBeNull();
    // RIFF without WEBP tag (e.g. WAV/AVI) is not an image
    expect(detectImageType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBeNull();
  });
  it('declared type must match content', () => {
    expect(matchesDeclaredType(PNG, 'image/png')).toBe(true);
    expect(matchesDeclaredType(PNG, 'image/jpeg')).toBe(false);
    expect(matchesDeclaredType(JPEG, 'image/jpg')).toBe(true);
  });
});

describe('storeImageInR2', () => {
  it('stores with a unique key, MIME type and long cache headers', async () => {
    const a = await storage.storeImageInR2(PNG, 'image/png', 'products');
    const b = await storage.storeImageInR2(PNG, 'image/png', 'products');
    expect(a.key).toMatch(/^products\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.png$/);
    expect(a.key).not.toBe(b.key);
    expect(a.url).toBe(`https://media.rawaqa.example/${a.key}`);
    expect(a.publicId).toBe(`r2:${a.key}`);
    const stored = objects.get(a.key)!;
    expect(stored.headers['content-type']).toBe('image/png');
    expect(stored.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it.each([
    ['disallowed type', HTML, 'text/html', /not allowed/],
    ['spoofed content', HTML, 'image/png', /does not match/],
    ['wrong declared type', PNG, 'image/jpeg', /does not match/],
    ['empty file', new Uint8Array(), 'image/png', /Empty/],
    ['too large', new Uint8Array([...PNG, ...new Uint8Array(2000)]), 'image/png', /too large/],
  ])('rejects %s without uploading', async (_n, body, type, err) => {
    await expect(storage.storeImageInR2(body, type, 'products')).rejects.toThrow(err);
    expect(objects.size).toBe(0);
  });

  it('rejects unknown folders', async () => {
    await expect(storage.storeImageInR2(PNG, 'image/png', '../etc')).rejects.toThrow(/folder/);
  });
});

describe('deletion and URL mapping', () => {
  it('deletes by publicId and by public URL; ignores Cloudinary images', async () => {
    const a = await storage.storeImageInR2(PNG, 'image/png', 'categories');
    expect(await storage.deleteR2Image({ publicId: a.publicId })).toBe(true);
    expect(objects.has(a.key)).toBe(false);

    const b = await storage.storeImageInR2(PNG, 'image/png', 'categories');
    expect(await storage.deleteR2Image({ url: b.url, publicId: null })).toBe(true);
    expect(objects.has(b.key)).toBe(false);

    expect(await storage.deleteR2Image({ url: 'https://res.cloudinary.com/x/image/upload/v1/a.jpg', publicId: 'rawaqa/a' })).toBe(false);
  });

  it('keyFromPublicUrl only accepts the configured base', () => {
    expect(storage.keyFromPublicUrl('https://media.rawaqa.example/products/2026/12/a.png')).toBe('products/2026/12/a.png');
    expect(storage.keyFromPublicUrl('https://evil.example/products/a.png')).toBeNull();
    expect(storage.keyFromPublicUrl('https://media.rawaqa.example/../x')).toBeNull();
  });
});

describe('POST /upload/image controller', () => {
  const { uploadImageRaw } = require('../../controllers/upload.controller');
  const res = () => { const r: any = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
  const req = (body: unknown, type: string, folder = 'products') => ({ body, headers: { 'content-type': type }, query: { folder } });

  it('stores a valid image and returns its URL', async () => {
    const r = res();
    await uploadImageRaw(req(Buffer.from(PNG), 'image/png'), r);
    expect(r.status).toHaveBeenCalledWith(201);
    const data = r.json.mock.calls[0][0].data;
    expect(data.url).toMatch(/^https:\/\/media\.rawaqa\.example\/products\//);
    expect(data.publicId).toMatch(/^r2:/);
  });

  it('400 for spoofed content, nothing stored', async () => {
    const r = res();
    await uploadImageRaw(req(Buffer.from(HTML), 'image/png'), r);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(objects.size).toBe(0);
  });

  it('400 for invalid folder and missing body', async () => {
    const r1 = res();
    await uploadImageRaw(req(Buffer.from(PNG), 'image/png', 'secrets'), r1);
    expect(r1.status).toHaveBeenCalledWith(400);
    const r2 = res();
    await uploadImageRaw(req({}, 'image/png'), r2);
    expect(r2.status).toHaveBeenCalledWith(400);
  });

  it('409 while R2 is not the storage provider (Cloudinary remains in use)', async () => {
    env.STORAGE_PROVIDER = 'cloudinary';
    const r = res();
    await uploadImageRaw(req(Buffer.from(PNG), 'image/png'), r);
    expect(r.status).toHaveBeenCalledWith(409);
  });
});

export const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
