import { useCallback } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { inAppRedirect } from '@/lib/inAppRedirect';

interface Page { pathname: string; search: string; hash: string }

/** What the sign-in page is told of a session that ended by itself. */
interface EndedSession { sessionEndedFor: string }

/**
 * Where a guard sends a visitor who is not signed in: the sign-in page,
 * carrying the page that was opened (`?redirect=`, kept inside this app by
 * inAppRedirect) so that signing in ends there. `/app` is where a plain
 * sign-in ends anyway.
 */
export function loginPathFor(location: Page): string {
  const target = `${location.pathname}${location.search}${location.hash}`;
  return target === '/app' ? '/auth/login' : `/auth/login?redirect=${encodeURIComponent(target)}`;
}

/**
 * The guards' way to the sign-in page (props of <Navigate>). `left`: who was
 * signed in on this page, if anybody. Their own sign-out leaves the page
 * behind: the next person to sign in starts at their own panel. A session
 * that ended by itself keeps the page, for that person only
 * (useSignInDestination).
 */
export function toSignIn(location: Page, left: string | null, sessionEnded: boolean): { to: string; state?: EndedSession } {
  if (!left) return { to: loginPathFor(location) };
  if (!sessionEnded) return { to: '/auth/login' };
  return { to: loginPathFor(location), state: { sessionEndedFor: left } };
}

/**
 * Where signing in ends (`destinationFor`), and whether the page says that
 * the session has ended. A page that waited for one person is not opened for
 * another: they start at their own panel.
 */
export function useSignInDestination(): { sessionEnded: boolean; destinationFor: (userId: string | null | undefined) => string } {
  const [params] = useSearchParams();
  const endedFor = (useLocation().state as Partial<EndedSession> | null)?.sessionEndedFor;
  const redirect = params.get('redirect');
  const destinationFor = useCallback(
    (userId: string | null | undefined) => (endedFor && userId !== endedFor ? '/app' : inAppRedirect(redirect, '/app')),
    [endedFor, redirect],
  );
  return { sessionEnded: !!endedFor, destinationFor };
}
