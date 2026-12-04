/**
 * google-id-token.ts — Cryptographic verification of Google ID tokens
 * =============================================================================
 * Verifies a Google Identity Services / OpenID Connect ID token locally:
 *   1. token is a well-formed JWT (3 base64url segments, bounded size)
 *   2. header alg is exactly RS256 (rejects "none", HS256, anything else)
 *   3. the signing key is looked up by `kid` in Google's published JWKS
 *      (fixed URL, never taken from the token) and the RSA signature is verified
 *   4. iss is Google, aud is one of our configured client IDs, exp/iat are valid
 *   5. sub and email are present and email_verified is strictly boolean true
 *   6. when an expected nonce is supplied, the token's nonce claim matches it
 *      (constant-time comparison); a token without a nonce is then rejected
 *
 * Uses only Web Crypto (`subtle`) and `fetch`, so it behaves the same on Node
 * and on Cloudflare Workers (nodejs_compat) and adds no dependency.
 *
 * Tokens are never logged and never echoed in error messages.
 */
import { webcrypto, timingSafeEqual, createHash } from 'crypto';

export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

const MAX_TOKEN_LENGTH = 8192;
const CLOCK_SKEW_SECONDS = 60;
const DEFAULT_KEY_TTL_MS = 60 * 60 * 1000;
const MIN_KEY_TTL_MS = 60 * 1000;
const MIN_REFETCH_INTERVAL_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

export class GoogleTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleTokenError';
  }
}

export interface GoogleIdTokenPayload {
  iss: string;
  aud: string | string[];
  azp?: string;
  sub: string;
  email: string;
  email_verified: true;
  exp: number;
  iat: number;
  nonce?: string;
  /** Google Workspace hosted domain; absent for consumer accounts. */
  hd?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
}

export interface VerifyOptions {
  /** Allowed OAuth client IDs (aud). Required; verification fails closed if empty. */
  clientIds: string[];
  /**
   * Nonce issued by this server for the sign-in attempt. When set, the token's
   * `nonce` claim must be present and equal to it.
   */
  expectedNonce?: string;
  /** Override "now" (seconds since epoch). Tests only. */
  nowSeconds?: number;
}

interface JwkLike {
  kty?: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

let keyCache: { keys: Map<string, webcrypto.CryptoKey>; expiresAt: number; fetchedAt: number } | null = null;

/** Clears the in-memory key cache. Tests only. */
export const resetGoogleKeyCache = (): void => {
  keyCache = null;
};

const b64urlToBuffer = (value: string): Buffer => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new GoogleTokenError('Malformed token');
  return Buffer.from(value, 'base64url');
};

const parseJsonSegment = (segment: string): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(b64urlToBuffer(segment).toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new GoogleTokenError('Malformed token');
  }
};

const ttlFromCacheControl = (header: string | null): number => {
  const match = header?.match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_KEY_TTL_MS;
  const ms = Number(match[1]) * 1000;
  return Math.min(Math.max(ms, MIN_KEY_TTL_MS), DEFAULT_KEY_TTL_MS * 24);
};

const fetchGoogleKeys = async (): Promise<void> => {
  let response: Response;
  try {
    response = await fetch(GOOGLE_JWKS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    throw new GoogleTokenError('Google key service unavailable');
  }
  if (!response.ok) throw new GoogleTokenError('Google key service unavailable');

  let body: { keys?: JwkLike[] };
  try {
    body = (await response.json()) as { keys?: JwkLike[] };
  } catch {
    throw new GoogleTokenError('Google key service returned an invalid response');
  }
  if (!Array.isArray(body.keys)) {
    throw new GoogleTokenError('Google key service returned an invalid response');
  }

  const keys = new Map<string, webcrypto.CryptoKey>();
  for (const jwk of body.keys) {
    if (jwk.kty !== 'RSA' || !jwk.kid || !jwk.n || !jwk.e) continue;
    if (jwk.use && jwk.use !== 'sig') continue;
    try {
      const key = await webcrypto.subtle.importKey(
        'jwk',
        { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
      keys.set(jwk.kid, key);
    } catch {
      // ignore a single malformed key
    }
  }
  if (keys.size === 0) throw new GoogleTokenError('Google key service returned no usable keys');

  const now = Date.now();
  keyCache = { keys, fetchedAt: now, expiresAt: now + ttlFromCacheControl(response.headers.get('cache-control')) };
};

const getKey = async (kid: string): Promise<webcrypto.CryptoKey> => {
  const now = Date.now();
  if (!keyCache || keyCache.expiresAt <= now) {
    await fetchGoogleKeys();
  }
  let key = keyCache?.keys.get(kid);
  // Unknown kid: Google may have rotated keys. Refetch at most once per minute so that
  // forged kid values cannot be used to hammer Google or this service.
  if (!key && keyCache && now - keyCache.fetchedAt >= MIN_REFETCH_INTERVAL_MS) {
    await fetchGoogleKeys();
    key = keyCache?.keys.get(kid);
  }
  if (!key) throw new GoogleTokenError('Unknown signing key');
  return key;
};

/** Constant-time string comparison (hashes first so lengths never leak). */
const constantTimeEqual = (a: string, b: string): boolean => {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
};

/**
 * Verifies a Google ID token and returns its validated claims.
 * Throws GoogleTokenError for every failure (fail closed).
 */
export const verifyGoogleIdToken = async (
  token: string,
  options: VerifyOptions
): Promise<GoogleIdTokenPayload> => {
  const clientIds = (options.clientIds || []).map((c) => c.trim()).filter(Boolean);
  if (clientIds.length === 0) throw new GoogleTokenError('Google sign-in is not configured');

  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    throw new GoogleTokenError('Malformed token');
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    throw new GoogleTokenError('Malformed token');
  }
  const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];

  const header = parseJsonSegment(headerB64);
  if (header.alg !== 'RS256') throw new GoogleTokenError('Unsupported token algorithm');
  if (typeof header.kid !== 'string' || header.kid.length === 0) {
    throw new GoogleTokenError('Missing signing key id');
  }

  const key = await getKey(header.kid);
  const signature = b64urlToBuffer(signatureB64);
  const signedData = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const valid = await webcrypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signedData);
  if (!valid) throw new GoogleTokenError('Invalid token signature');

  // Only after the signature is verified do we read the claims.
  const claims = parseJsonSegment(payloadB64);
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (typeof claims.iss !== 'string' || !GOOGLE_ISSUERS.includes(claims.iss)) {
    throw new GoogleTokenError('Invalid token issuer');
  }

  const aud = claims.aud;
  const audList = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
  if (!audList.some((a) => typeof a === 'string' && clientIds.includes(a))) {
    throw new GoogleTokenError('Invalid token audience');
  }
  if (Array.isArray(aud) && aud.length > 1) {
    // Multi-audience tokens must be authorised for one of our clients.
    if (typeof claims.azp !== 'string' || !clientIds.includes(claims.azp)) {
      throw new GoogleTokenError('Invalid token authorized party');
    }
  }

  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) {
    throw new GoogleTokenError('Missing token expiry');
  }
  if (claims.exp + CLOCK_SKEW_SECONDS < now) throw new GoogleTokenError('Token expired');
  if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat)) {
    throw new GoogleTokenError('Missing token issue time');
  }
  if (claims.iat - CLOCK_SKEW_SECONDS > now) throw new GoogleTokenError('Token issued in the future');

  if (typeof claims.sub !== 'string' || claims.sub.length === 0) {
    throw new GoogleTokenError('Missing subject');
  }
  if (typeof claims.email !== 'string' || !claims.email.includes('@')) {
    throw new GoogleTokenError('Missing email');
  }
  // Strict: only the boolean true is accepted. The string "false" is truthy in JS.
  if (claims.email_verified !== true) throw new GoogleTokenError('Email not verified');

  if (options.expectedNonce !== undefined) {
    if (typeof claims.nonce !== 'string' || claims.nonce.length === 0) {
      throw new GoogleTokenError('Missing token nonce');
    }
    if (!constantTimeEqual(claims.nonce, options.expectedNonce)) {
      throw new GoogleTokenError('Invalid token nonce');
    }
  }

  return claims as unknown as GoogleIdTokenPayload;
};
