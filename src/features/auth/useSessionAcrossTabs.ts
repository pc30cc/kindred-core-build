/**
 * Every tab of a browser shares one session cookie, so a sign-in, a sign-out
 * or a "Login as user" in one tab changes whose requests every other tab
 * sends. A tab that still shows somebody else must not go on: its forms would
 * be saved into the account that is signed in now.
 *
 * Each tab tells the others whose panel it shows whenever that is settled (a
 * page load, a sign-in, a sign-out). A tab that hears another answer than its
 * own, comes back to the front, or has a request answered 401
 * (lib/accessWatch.ts), asks the server whose session it is:
 *   - somebody else's: the page is loaded again, as that person's;
 *   - nobody's: the tab signs out;
 *   - no answer: nothing changes.
 * A tab that shows nobody (sign-in, sign-up) is left alone. The apps have no
 * tabs and no cookie, and skip all of it.
 */
import { useEffect, useRef } from 'react';
import type { AuthProvider } from '@/types/providers';
import { isNativePlatform } from '@/lib/native';
import { onAccessDoubt } from '@/lib/accessWatch';
import { leaveFreely } from '@/features/unsaved/unsavedChanges';

const CHANNEL = 'app-session-user';
/** Coming back to the tab asks at most this often. */
const RETURN_CHECK_MS = 30_000;

/** The full load, replaceable in tests (jsdom cannot navigate). */
export const pageReload = { run: () => { leaveFreely(); window.location.reload(); } };

export function useSessionAcrossTabs({ provider, userId, isLoading, onSignedOut }: {
  provider: AuthProvider;
  userId: string | null;
  isLoading: boolean;
  onSignedOut: () => void;
}): void {
  const shown = useRef(userId);
  shown.current = userId;
  const channel = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (isNativePlatform() || !provider.currentUserId) return;
    let checking = false;
    let checkedAt = Date.now();

    const check = async () => {
      const mine = shown.current;
      if (!mine || checking) return;
      checking = true;
      checkedAt = Date.now();
      const now = await provider.currentUserId!();
      checking = false;
      // This tab signed out or in itself while the answer was on its way.
      if (now === undefined || now === mine || shown.current !== mine) return;
      if (now === null) onSignedOut();
      else pageReload.run();
    };
    const onReturn = () => {
      if (document.visibilityState !== 'visible' || Date.now() - checkedAt < RETURN_CHECK_MS) return;
      void check();
    };

    if (typeof BroadcastChannel === 'function') {
      channel.current = new BroadcastChannel(CHANNEL);
      channel.current.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data !== shown.current) void check();
      };
    }
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    const stopWatching = onAccessDoubt('session', () => { void check(); });
    return () => {
      stopWatching();
      channel.current?.close();
      channel.current = null;
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [provider, onSignedOut]);

  useEffect(() => {
    if (!isLoading) channel.current?.postMessage(userId);
  }, [userId, isLoading]);
}
