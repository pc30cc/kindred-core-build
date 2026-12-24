import { useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { SessionCheckScreen } from './SessionCheckScreen';
import { toSignIn } from './loginPath';

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, isLoading, sessionEnded } = useAuth();
  const location = useLocation();
  // Who was signed in here: a sign-out and a session that ended lead to the
  // sign-in page each in its own way (toSignIn).
  const left = useRef<string | null>(null);
  if (user) left.current = user.id;

  if (isLoading) return <SessionCheckScreen />;

  if (!user) return <Navigate {...toSignIn(location, left.current, sessionEnded)} replace />;
  return <>{children}</>;
}
