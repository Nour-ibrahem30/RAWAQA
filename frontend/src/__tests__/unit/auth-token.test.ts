/**
 * F-18: access token is memory-only; refresh is cookie-only, single-flight and
 * retried once on a concurrent-rotation 409.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('auth-token (F-18)', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('purges tokens left in localStorage by older versions on load', async () => {
    localStorage.setItem('accessToken', 'legacy-access');
    localStorage.setItem('refreshToken', 'legacy-refresh');
    localStorage.setItem('rawaqa_user', '{"id":"u1"}');
    const mod = await import('@/lib/auth-token');
    expect(localStorage.getItem('accessToken')).toBeNull();
    expect(localStorage.getItem('refreshToken')).toBeNull();
    expect(localStorage.getItem('rawaqa_user')).toBe('{"id":"u1"}'); // non-credential UX cache kept
    expect(mod.getAccessToken()).toBeNull(); // the legacy value is never adopted
  });

  it('keeps the token in memory only, never in Web Storage', async () => {
    const mod = await import('@/lib/auth-token');
    mod.setAccessToken('jwt-abc');
    expect(mod.getAccessToken()).toBe('jwt-abc');
    const stored = [...Object.values(localStorage), ...Object.values(sessionStorage)].join('|');
    expect(stored).not.toContain('jwt-abc');
    mod.setAccessToken(null);
    expect(mod.getAccessToken()).toBeNull();
  });
});

describe('tryRefreshToken (F-18 / NEW-01 client side)', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('sends only the cookie (credentials: include, no token in the body) and stores the new access token in memory', async () => {
    const fetchMock = vi.fn(async () => json(200, { data: { accessToken: 'new-access' } }));
    vi.stubGlobal('fetch', fetchMock);
    const api = await import('@/lib/api');
    const tok = await import('@/lib/auth-token');
    await expect(api.tryRefreshToken()).resolves.toBe(true);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.credentials).toBe('include');
    expect(init.body).toBe('{}');
    expect(tok.getAccessToken()).toBe('new-access');
    expect(localStorage.getItem('accessToken')).toBeNull();
  });

  it('concurrent callers share ONE refresh request (a second rotation would look like token reuse)', async () => {
    let resolve!: (r: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => { resolve = r; }));
    vi.stubGlobal('fetch', fetchMock);
    const api = await import('@/lib/api');
    const a = api.tryRefreshToken();
    const b = api.tryRefreshToken();
    const c = api.tryRefreshToken();
    await new Promise((r) => setTimeout(r, 0));
    resolve(json(200, { data: { accessToken: 't1' } }));
    await expect(Promise.all([a, b, c])).resolves.toEqual([true, true, true]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries once after a 409 (another tab/request rotated first)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(409, { error: 'Conflict' }))
      .mockResolvedValueOnce(json(200, { data: { accessToken: 'after-409' } }));
    vi.stubGlobal('fetch', fetchMock);
    const api = await import('@/lib/api');
    const tok = await import('@/lib/auth-token');
    await expect(api.tryRefreshToken()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tok.getAccessToken()).toBe('after-409');
  });

  it('a failed refresh clears the in-memory token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: 'Unauthorized' })));
    const api = await import('@/lib/api');
    const tok = await import('@/lib/auth-token');
    tok.setAccessToken('stale');
    await expect(api.tryRefreshToken()).resolves.toBe(false);
    expect(tok.getAccessToken()).toBeNull();
  });

  it('uses the Web Locks API when available so tabs refresh one at a time', async () => {
    const request = vi.fn(async (_name: string, cb: () => Promise<boolean>) => cb());
    vi.stubGlobal('navigator', { ...navigator, locks: { request } });
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { data: { accessToken: 'locked' } })));
    const api = await import('@/lib/api');
    await expect(api.tryRefreshToken()).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith('rawaqa-auth-refresh', expect.any(Function));
  });
});
