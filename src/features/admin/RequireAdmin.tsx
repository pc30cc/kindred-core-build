import { useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { SessionCheckScreen } from '@/features/auth/SessionCheckScreen';
import { toSignIn } from '@/features/auth/loginPath';
import { useIsGlobalAdmin } from '@/hooks/useAdmin';
import { BrandLoaderScreen } from '@/components/brand/BrandLoader';

export function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { user, isLoading: authLoading, sessionEnded } = useAuth();
  const { data: isAdmin, isLoading: roleLoading } = useIsGlobalAdmin();
  const location = useLocation();
  // As in RequireAuth.
  const left = useRef<string | null>(null);
  if (user) left.current = user.id;

  if (authLoading) return <SessionCheckScreen />;
  if (roleLoading) return <BrandLoaderScreen />;

  if (!user) return <Navigate {...toSignIn(location, left.current, sessionEnded)} replace />;
  if (!isAdmin) return <Navigate to="/app" replace />;

  return <>{children}</>;
}
