import { Navigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { SessionCheckScreen } from '@/features/auth/SessionCheckScreen';

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();

  if (isLoading) return <SessionCheckScreen />;

  if (!user) return <Navigate to="/auth/login" replace />;
  return <>{children}</>;
}
