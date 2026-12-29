export const AUTH_CHANGED_EVENT = 'polaris:auth-changed';
export const AUTH_SYNC_KEY = 'polaris:auth-sync';

let signedOutInThisTab = false;

/** A logout latch survives focus, pending logout requests and disabled public shells. */
export function isAuthSignedOut(): boolean {
  try {
    const stored = JSON.parse(localStorage.getItem(AUTH_SYNC_KEY) ?? '{}');
    if (typeof stored.signedOut === 'boolean') return stored.signedOut;
  } catch { /* Fall back to this tab when storage is unavailable. */ }
  return signedOutInThisTab;
}

/** Only completed sign-in releases the latch. Never broadcast account data or URLs. */
export function notifyAuthChanged(signedOut = false): void {
  signedOutInThisTab = signedOut;
  const detail = { signedOut };
  try {
    localStorage.setItem(AUTH_SYNC_KEY, JSON.stringify({ ...detail, nonce: `${Date.now()}-${Math.random()}` }));
  } catch { /* Storage can be unavailable; same-tab invalidation still works. */ }
  window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT, { detail }));
}
