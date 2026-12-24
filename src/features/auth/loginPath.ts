/**
 * Where a guard sends a visitor who is not signed in: the sign-in page,
 * carrying the page that was opened (`?redirect=`, kept inside this app by
 * inAppRedirect) so that signing in ends there. `/app` is where a plain
 * sign-in ends anyway.
 */
export function loginPathFor(location: { pathname: string; search: string; hash: string }): string {
  const target = `${location.pathname}${location.search}${location.hash}`;
  return target === '/app' ? '/auth/login' : `/auth/login?redirect=${encodeURIComponent(target)}`;
}
