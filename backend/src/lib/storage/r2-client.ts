/**
 * lib/storage/r2-client.ts — Minimal Cloudflare R2 client (S3-compatible API)
 * =============================================================================
 * Server-side only. Credentials come from R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY
 * and never leave the backend. Path-style endpoint:
 *   https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com/<bucket>/<key>
 * Every request is signed with SigV4 over the exact body hash.
 * =============================================================================
 */
import { signRequest, sha256Hex, EMPTY_SHA256, uriEncode, SigV4Credentials } from './sigv4';

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Override the endpoint (tests / jurisdiction endpoints). */
  endpoint?: string;
}

export interface PutOptions {
  contentType: string;
  cacheControl?: string;
  metadata?: Record<string, string>;
}

export interface HeadResult {
  contentLength: number;
  contentType: string | null;
  etag: string | null;
  metadata: Record<string, string>;
}

export class R2Error extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'R2Error';
  }
}

type FetchFn = typeof fetch;

export class R2Client {
  private readonly creds: SigV4Credentials;
  private readonly base: string;

  constructor(private readonly config: R2Config, private readonly fetchFn: FetchFn = (...a) => fetch(...a)) {
    if (!config.accountId || !config.accessKeyId || !config.secretAccessKey || !config.bucket) {
      throw new Error('R2 is not configured');
    }
    this.creds = { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: 'auto', service: 's3' };
    this.base = (config.endpoint || `https://${config.accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, '');
  }

  objectUrl(key: string): string {
    if (!key || key.startsWith('/') || key.includes('..')) throw new Error('Invalid object key');
    return `${this.base}/${uriEncode(this.config.bucket)}/${uriEncode(key, false)}`;
  }

  private async send(method: string, key: string, body?: Uint8Array, headers: Record<string, string> = {}) {
    const url = this.objectUrl(key);
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256;
    const signed = signRequest({ method, url, headers, payloadHash, credentials: this.creds });
    return this.fetchFn(url, { method, headers: signed, body: body as any });
  }

  async putObject(key: string, body: Uint8Array, opts: PutOptions): Promise<{ etag: string | null }> {
    const headers: Record<string, string> = {
      'content-type': opts.contentType,
      'content-length': String(body.byteLength),
    };
    if (opts.cacheControl) headers['cache-control'] = opts.cacheControl;
    for (const [k, v] of Object.entries(opts.metadata ?? {})) {
      if (!/^[a-z0-9-]+$/.test(k)) throw new Error(`Invalid metadata key: ${k}`);
      headers[`x-amz-meta-${k}`] = encodeURIComponent(v);
    }
    const res = await this.send('PUT', key, body, headers);
    if (!res.ok) throw new R2Error(`R2 PUT failed with HTTP ${res.status}`, res.status);
    return { etag: res.headers.get('etag') };
  }

  /** Returns null when the object does not exist. */
  async headObject(key: string): Promise<HeadResult | null> {
    const res = await this.send('HEAD', key);
    if (res.status === 404) return null;
    if (!res.ok) throw new R2Error(`R2 HEAD failed with HTTP ${res.status}`, res.status);
    const metadata: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      if (name.toLowerCase().startsWith('x-amz-meta-')) metadata[name.toLowerCase().slice(11)] = decodeURIComponent(value);
    });
    return {
      contentLength: Number(res.headers.get('content-length') ?? '0'),
      contentType: res.headers.get('content-type'),
      etag: res.headers.get('etag'),
      metadata,
    };
  }

  async getObject(key: string): Promise<{ body: Uint8Array; contentType: string | null } | null> {
    const res = await this.send('GET', key);
    if (res.status === 404) return null;
    if (!res.ok) throw new R2Error(`R2 GET failed with HTTP ${res.status}`, res.status);
    return { body: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get('content-type') };
  }

  /** Idempotent: deleting a missing object succeeds. */
  async deleteObject(key: string): Promise<void> {
    const res = await this.send('DELETE', key);
    if (!res.ok && res.status !== 404) throw new R2Error(`R2 DELETE failed with HTTP ${res.status}`, res.status);
  }
}
