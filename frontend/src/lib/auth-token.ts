/**
 * In-memory access-token holder (F-18).
 *
 * The access token is kept ONLY in this module's memory: never in
 * localStorage/sessionStorage/IndexedDB, so an XSS payload cannot read a
 * stored credential (OWASP HTML5 Security Cheat Sheet, "Local Storage").
 * The long-lived refresh token stays in the backend's httpOnly cookie; after a
 * page reload the session is restored with a silent POST /auth/refresh.
 *
 * Migration: tokens written to localStorage by earlier versions are deleted
 * on first load and never read again.
 */

let accessToken: string | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token && token.length > 0 ? token : null;
}

const LEGACY_KEYS = ['accessToken', 'refreshToken'];

/** Remove credentials stored by previous versions of the app. */
export function purgeLegacyTokenStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    for (const key of LEGACY_KEYS) window.localStorage.removeItem(key);
  } catch {
    /* storage disabled */
  }
}

purgeLegacyTokenStorage();
