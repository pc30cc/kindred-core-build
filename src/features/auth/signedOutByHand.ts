/**
 * Who signed out with the button in this browser. Every tab shares the one
 * session (useSessionAcrossTabs.ts), so a tab that finds it gone looks here:
 * the person's own sign-out leads to the plain sign-in page everywhere, any
 * other end is told, and its page waits for their return.
 *
 * Written before the server is asked to sign out, so that no tab can find the
 * session gone and the mark missing; taken back when the sign-out fails, and
 * when somebody is signed in again.
 */
const KEY = 'app-signed-out';
/** Where the browser keeps nothing (private mode), this tab still knows. */
let here: string | null = null;

export function markSignedOut(userId: string): void {
  here = userId;
  try { window.localStorage.setItem(KEY, userId); } catch { /* private mode */ }
}

export function clearSignedOut(): void {
  here = null;
  try { window.localStorage.removeItem(KEY); } catch { /* private mode */ }
}

export function signedOutByHand(userId: string): boolean {
  if (here === userId) return true;
  try { return window.localStorage.getItem(KEY) === userId; } catch { return false; }
}
