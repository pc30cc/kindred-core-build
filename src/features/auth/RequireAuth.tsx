import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { BrandLoaderScreen } from '@/components/brand/BrandLoader';

/** `comeBack`: signing in returns to this very page, for one that is opened from another site. */
export function RequireAuth({ children, comeBack = false }: { children: React.ReactNode; comeBack?: boolean }) {
  const { user, isLoading } = useAuth();
  const { pathname, search } = useLocation();

  if (isLoading) return <BrandLoaderScreen />;

  if (!user) {
    return <Navigate to={comeBack ? `/auth/login?redirect=${encodeURIComponent(pathname + search)}` : '/auth/login'} replace />;
  }
  return <>{children}</>;
}
