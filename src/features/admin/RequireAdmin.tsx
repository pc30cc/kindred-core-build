import { useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { SessionCheckScreen } from '@/features/auth/SessionCheckScreen';
import { loginPathFor } from '@/features/auth/loginPath';
import { useIsGlobalAdmin } from '@/hooks/useAdmin';
import { BrandLoaderScreen } from '@/components/brand/BrandLoader';

export function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { user, isLoading: authLoading } = useAuth();
  const { data: isAdmin, isLoading: roleLoading } = useIsGlobalAdmin();
  const location = useLocation();
  // As in RequireAuth: after a sign-out the next sign-in starts afresh.
  const wasSignedIn = useRef(false);
  if (user) wasSignedIn.current = true;

  if (authLoading) return <SessionCheckScreen />;
  if (roleLoading) return <BrandLoaderScreen />;

  if (!user) return <Navigate to={wasSignedIn.current ? '/auth/login' : loginPathFor(location)} replace />;
  if (!isAdmin) return <Navigate to="/app" replace />;

  return <>{children}</>;
}
