/**
 * Origin allowlist used by both CORS and the CSRF origin check (F-02).
 *
 * Policy (OWASP CSRF + HTML5 cheat sheets: exact origin match, never substring
 * or suffix matching):
 *  - An origin is allowed only if its normalized form (scheme + host + port)
 *    equals an entry in the allowlist exactly.
 *  - The literal "null" origin (sandboxed iframes, file://, some redirects) is
 *    never allowed.
 *  - Anything that is not a plain http(s) origin (path, userinfo, query,
 *    other schemes, unparsable) is rejected.
 *  - localhost / 127.0.0.1 on any port are allowed only outside production.
 */

/** Built-in production origins. Extra origins come from CORS_ORIGIN (comma-separated). */
export const BUILT_IN_ALLOWED_ORIGINS: readonly string[] = [
  'https://rawaqa.com',
  'https://www.rawaqa.com',
  'https://rawaqa-ruby.vercel.app',
];

/**
 * Normalize an Origin header value. Returns null when it is not a well-formed
 * http(s) origin that round-trips exactly (e.g. "https://a.com/" or
 * "https://user@a.com" are rejected, not silently fixed).
 */
export function normalizeOrigin(value: string): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null;
  if (value === 'null') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  // Browsers send the canonical serialization (lowercase host, no default
  // port, no path/query/fragment). Anything else is not a real Origin header.
  if (url.origin !== value) return null;
  return url.origin;
}

/** Lenient normalization for operator-configured entries ("https://A.com/" -> "https://a.com"). */
function normalizeConfiguredOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export interface OriginPolicy {
  /** True only for an exact allowlisted origin. */
  isAllowed(origin: string): boolean;
  /** The normalized allowlist, for diagnostics and tests. */
  readonly allowlist: ReadonlySet<string>;
}

export function createOriginPolicy(opts: { nodeEnv: string; configuredOrigins?: string }): OriginPolicy {
  const allowlist = new Set<string>();
  for (const o of BUILT_IN_ALLOWED_ORIGINS) allowlist.add(o);
  for (const raw of (opts.configuredOrigins ?? '').split(',')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = normalizeConfiguredOrigin(trimmed);
    if (normalized) allowlist.add(normalized);
  }
  const allowLocalhost = opts.nodeEnv !== 'production';

  return {
    allowlist,
    isAllowed(origin: string): boolean {
      const normalized = normalizeOrigin(origin);
      if (!normalized) return false;
      if (allowlist.has(normalized)) return true;
      if (allowLocalhost) {
        const { hostname } = new URL(normalized);
        if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
      }
      return false;
    },
  };
}
