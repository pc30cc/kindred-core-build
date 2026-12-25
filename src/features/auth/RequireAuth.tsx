import { useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { SessionCheckScreen } from './SessionCheckScreen';
import { loginPathFor, toSignIn } from './loginPath';

/** `comeBack`: signing in returns to this very page, for one that is opened from another site. */
export function RequireAuth({ children, comeBack = false }: { children: React.ReactNode; comeBack?: boolean }) {
  const { user, isLoading, sessionEnded } = useAuth();
  const location = useLocation();
  // Who was signed in here: a sign-out and a session that ended lead to the
  // sign-in page each in its own way (toSignIn).
  const left = useRef<string | null>(null);
  if (user) left.current = user.id;

  if (isLoading) return <SessionCheckScreen />;

  if (!user) {
    // `comeBack` keeps the page through a sign-out too: "use another account" is part of it.
    const signIn = comeBack && !sessionEnded ? { to: loginPathFor(location) } : toSignIn(location, left.current, sessionEnded);
    return <Navigate {...signIn} replace />;
  }
  return <>{children}</>;
}
