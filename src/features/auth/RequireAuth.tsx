import { useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { BrandLoaderScreen } from '@/components/brand/BrandLoader';
import { loginPathFor } from './loginPath';

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();
  // Somebody was signed in here: this is a sign-out, and the next person to
  // sign in starts at their own panel, not at the page that was left.
  const wasSignedIn = useRef(false);
  if (user) wasSignedIn.current = true;

  if (isLoading) return <BrandLoaderScreen />;

  if (!user) return <Navigate to={wasSignedIn.current ? '/auth/login' : loginPathFor(location)} replace />;
  return <>{children}</>;
}
