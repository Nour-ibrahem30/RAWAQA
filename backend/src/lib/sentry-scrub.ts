/**
 * sentry-scrub.ts — last-line PII/secret scrubbing for backend Sentry events (FX-01).
 *
 * Layer 1 (collection) is the SDK's own `dataCollection` option in
 * config/sentry.ts: bodies, cookies, user info, DB query data, queue args and
 * stack-frame variables are never collected; request headers are allowlisted.
 * This module is layer 2, applied in beforeSend / beforeSendTransaction /
 * beforeBreadcrumb, so data attached manually (setContext, setExtra, tags,
 * breadcrumbs, span attributes, exception messages) is scrubbed too.
 *
 * Guarantees:
 *  - never mutates its input (application objects are left untouched);
 *  - keys are matched case-insensitively and partially (e.g. "X-Auth-Token");
 *  - string values are scanned for bearer tokens, JWTs, emails and phone numbers;
 *  - URL query strings keep parameter names but lose sensitive values;
 *  - bounded depth, cycle-safe; on any internal error the event is reduced to
 *    a minimal safe shape instead of being sent unscrubbed.
 */

export const FILTERED = '[Filtered]';

/** Partial, case-insensitive key matches (superset of Sentry's built-in denylist). */
const SENSITIVE_KEY_PARTS = [
  'auth', 'token', 'secret', 'passw', 'pwd', 'cookie', 'session', 'otp', 'cvv', 'cvc',
  'card', 'iban', 'signature', 'binding', 'nonce', 'credential', 'apikey', 'api_key', 'api-key',
  'jwt', 'bearer', 'csrf', 'xsrf', 'phone', 'mobile', 'email', 'e-mail', 'privatekey', 'private_key',
];
/** Exact key matches (too short/generic to match partially). */
const SENSITIVE_KEYS_EXACT = new Set(['code', 'pin', 'pan', 'sid', 'key', 'ip', 'ip_address', 'address']);

/** Request headers that may be sent as-is (everything else is dropped). */
export const SAFE_REQUEST_HEADERS = [
  'accept', 'accept-language', 'content-type', 'content-length', 'user-agent', 'host',
  'x-request-id', 'cf-ray', 'sentry-trace', 'baggage', 'origin', 'referer',
];

const MAX_DEPTH = 8;

export function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase();
  if (SENSITIVE_KEYS_EXACT.has(k)) return true;
  return SENSITIVE_KEY_PARTS.some((p) => k.includes(p));
}

const STRING_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${FILTERED}`],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, FILTERED],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, FILTERED],
  [/\+\d{10,15}\b/g, FILTERED],
  [/\b01[0125]\d{8}\b/g, FILTERED], // Egyptian mobile numbers
  [/\b(ksk|sk|pk)_(test|live)_[A-Za-z0-9]+/gi, FILTERED],
  // Labelled secrets in free text: "token abc", "otp: 123456", "password=x".
  // An UNLABELLED secret in prose cannot be detected by any pattern.
  [/\b(access[_ -]?token|refresh[_ -]?token|token|secret|password|passwd|pwd|otp|api[_-]?key|session|cookie|authorization)(\s*[:=]\s*|\s+)(?!\[Filtered\])([^\s,;&"'<>]{4,})/gi, `$1$2${FILTERED}`],
];

export function scrubString(value: string): string {
  let out = value;
  for (const [re, rep] of STRING_PATTERNS) out = out.replace(re, rep);
  return scrubQueryInString(out);
}

/** Replace sensitive query-parameter values inside any URL-like string. */
function scrubQueryInString(value: string): string {
  return value.replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (m, sep: string, name: string) =>
    isSensitiveKey(safeDecode(name)) ? `${sep}${name}=${FILTERED}` : m
  );
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Deep-copy `value`, filtering sensitive keys and scrubbing strings. */
export function scrubValue(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') return scrubString(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[Truncated]';
  if (seen.has(value as object)) return '[Circular]';
  seen.add(value as object);
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isSensitiveKey(k) ? FILTERED : scrubValue(v, depth + 1, seen);
  }
  return out;
}

function scrubQueryString(qs: unknown): unknown {
  if (typeof qs === 'string') {
    const hasLeadingQ = qs.startsWith('?');
    const scrubbed = scrubQueryInString(`?${hasLeadingQ ? qs.slice(1) : qs}`).slice(1);
    return hasLeadingQ ? `?${scrubbed}` : scrubbed;
  }
  if (Array.isArray(qs)) {
    return qs.map((pair) =>
      Array.isArray(pair) && typeof pair[0] === 'string'
        ? [pair[0], isSensitiveKey(pair[0]) ? FILTERED : scrubValue(pair[1])]
        : scrubValue(pair)
    );
  }
  return scrubValue(qs);
}

function scrubHeaders(headers: unknown): Record<string, string> | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [name, v] of Object.entries(headers as Record<string, unknown>)) {
    if (!SAFE_REQUEST_HEADERS.includes(name.toLowerCase())) continue;
    out[name] = scrubString(String(v));
  }
  return out;
}

function scrubRequest(req: unknown): Record<string, unknown> | undefined {
  if (!req || typeof req !== 'object') return undefined;
  const r = req as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof r.method === 'string') out.method = r.method;
  if (typeof r.url === 'string') out.url = scrubString(r.url);
  const headers = scrubHeaders(r.headers);
  if (headers) out.headers = headers;
  if (r.query_string !== undefined) out.query_string = scrubQueryString(r.query_string);
  // Never sent: data (bodies), cookies, env (REMOTE_ADDR etc.).
  return out;
}

/** Keep only the opaque user id; never email, username or IP. */
function scrubUser(user: unknown): Record<string, unknown> | undefined {
  if (!user || typeof user !== 'object') return undefined;
  const id = (user as Record<string, unknown>).id;
  return id === undefined || id === null ? undefined : { id: String(id) };
}

type AnyEvent = Record<string, unknown>;

/**
 * Scrub an error or transaction event. Returns a NEW object; the input is not
 * modified. Never throws: on unexpected structures it returns a minimal event.
 */
export function scrubSentryEvent<T extends object>(event: T): T {
  try {
    const e = event as unknown as AnyEvent;
    const { request, user, breadcrumbs, ...rest } = e;
    const out = scrubValue(rest) as AnyEvent;
    const req = scrubRequest(request);
    if (req) out.request = req;
    const u = scrubUser(user);
    if (u) out.user = u;
    if (Array.isArray(breadcrumbs)) out.breadcrumbs = breadcrumbs.map((b) => scrubBreadcrumb(b));
    return out as unknown as T;
  } catch {
    const e = (event ?? {}) as AnyEvent;
    const minimal: AnyEvent = {};
    for (const k of ['event_id', 'timestamp', 'level', 'platform', 'environment', 'release', 'type']) {
      if (k in e) minimal[k] = e[k];
    }
    minimal.message = 'Event reduced by RAWAQA scrubber (unexpected structure)';
    return minimal as unknown as T;
  }
}

/**
 * Scrub a streamed span (SDK v11 default `traceLifecycle: 'stream'`). In that
 * mode spans are sent as separate `span` envelope items and
 * `beforeSendTransaction` is NOT invoked, so spans need their own hook.
 * Identifiers, timestamps and status are kept; name, attributes and link
 * attributes are scrubbed.
 */
export function scrubStreamedSpan<T extends object>(span: T): T {
  try {
    const s = span as unknown as AnyEvent;
    const out: AnyEvent = { ...s };
    if (typeof s.name === 'string') out.name = scrubString(s.name);
    if (s.attributes && typeof s.attributes === 'object') out.attributes = scrubValue(s.attributes);
    if (Array.isArray(s.links)) {
      out.links = s.links.map((l) =>
        l && typeof l === 'object' ? { ...(l as AnyEvent), attributes: scrubValue((l as AnyEvent).attributes) } : l
      );
    }
    return out as unknown as T;
  } catch {
    const s = span as unknown as AnyEvent;
    return { ...s, name: FILTERED, attributes: {}, links: undefined } as unknown as T;
  }
}

/**
 * Scrub a Sentry Log (Sentry.logger.* and console-log capture). Logs are a
 * separate `log` envelope item type in SDK v11 and are NOT seen by beforeSend.
 * The message becomes a plain scrubbed string (template metadata is dropped,
 * since template parameters may carry the same personal data).
 */
export function scrubSentryLog<T extends object>(log: T): T {
  try {
    const l = log as unknown as AnyEvent;
    const out: AnyEvent = { ...l };
    if (l.message !== undefined && l.message !== null) out.message = scrubString(String(l.message));
    if (l.attributes && typeof l.attributes === 'object') out.attributes = scrubValue(l.attributes);
    return out as unknown as T;
  } catch {
    return { ...(log as unknown as AnyEvent), message: FILTERED, attributes: {} } as unknown as T;
  }
}

export function scrubBreadcrumb<T>(breadcrumb: T): T {
  try {
    return scrubValue(breadcrumb) as T;
  } catch {
    return { message: '[Filtered breadcrumb]' } as unknown as T;
  }
}
