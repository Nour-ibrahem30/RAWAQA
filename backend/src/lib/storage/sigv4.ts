/**
 * lib/storage/sigv4.ts — AWS Signature Version 4 for the S3-compatible R2 API
 * =============================================================================
 * Dependency-free (node:crypto only), so it runs on Node and on Cloudflare
 * Workers (nodejs_compat). Verified against the AWS S3 documentation test
 * vectors in __tests__/unit/r2-storage.test.ts.
 * Never log the returned Authorization header.
 * =============================================================================
 */
import { createHash, createHmac } from 'crypto';

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;   // R2: "auto"
  service: string;  // "s3"
}

export interface SignInput {
  method: string;
  url: string;
  /** Extra headers to sign (host is added automatically). */
  headers?: Record<string, string>;
  /** Hex SHA-256 of the body, or "UNSIGNED-PAYLOAD". */
  payloadHash: string;
  credentials: SigV4Credentials;
  date?: Date;
}

export const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
export const EMPTY_SHA256 = sha256Hex('');

const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data, 'utf8').digest();

/** RFC 3986 encoding as required by SigV4 (unreserved chars kept). */
export const uriEncode = (value: string, encodeSlash = true): string =>
  Array.from(Buffer.from(value, 'utf8'))
    .map((byte) => {
      const ch = String.fromCharCode(byte);
      if (/[A-Za-z0-9\-._~]/.test(ch)) return ch;
      if (ch === '/' && !encodeSlash) return ch;
      return `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    })
    .join('');

const amzDate = (d: Date): { long: string; short: string } => {
  const long = d.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { long, short: long.slice(0, 8) };
};

/** Returns the headers to send (Authorization, x-amz-date, x-amz-content-sha256 + inputs). */
export const signRequest = (input: SignInput): Record<string, string> => {
  const url = new URL(input.url);
  const { long, short } = amzDate(input.date ?? new Date());

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  headers['host'] = url.host;
  headers['x-amz-date'] = long;
  headers['x-amz-content-sha256'] = input.payloadHash;

  const signedHeaderNames = Object.keys(headers).sort();
  const canonicalHeaders = signedHeaderNames.map((h) => `${h}:${headers[h]}\n`).join('');
  const signedHeaders = signedHeaderNames.join(';');

  // Path is already percent-encoded once by URL; S3 must not double-encode.
  const canonicalUri = url.pathname
    .split('/')
    .map((seg) => uriEncode(decodeURIComponent(seg)))
    .join('/') || '/';

  const canonicalQuery = [...url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalRequest = [
    input.method.toUpperCase(), canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, input.payloadHash,
  ].join('\n');

  const scope = `${short}/${input.credentials.region}/${input.credentials.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', long, scope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmac(`AWS4${input.credentials.secretAccessKey}`, short);
  const kRegion = hmac(kDate, input.credentials.region);
  const kService = hmac(kRegion, input.credentials.service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const out: Record<string, string> = {};
  for (const h of signedHeaderNames) if (h !== 'host') out[h] = headers[h]!;
  out['authorization'] =
    `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
};
