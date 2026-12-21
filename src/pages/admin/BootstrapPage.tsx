import { BrandLoaderScreen } from '@/components/brand/BrandLoader';
import { useAuth } from '@/features/auth/AuthContext';
import { useIsGlobalAdmin, useBootstrapAdmin } from '@/hooks/useAdmin';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Navigate } from 'react-router-dom';
import { toast } from '@/lib/toast';
import { AlertTriangle, Shield, UserRound } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';

export default function AdminBootstrapPage() {
  const { t } = useTranslation();
  const { user, isLoading: authLoading } = useAuth();
  const { data: isAdmin, isLoading: roleLoading } = useIsGlobalAdmin();
  const bootstrap = useBootstrapAdmin();

  if (authLoading || roleLoading) {
    return <BrandLoaderScreen />;
  }

  if (!user) return <Navigate to="/auth/login" replace />;
  if (isAdmin) return <Navigate to="/admin" replace />;

  const handleBootstrap = async () => {
    try {
      const result = await bootstrap.mutateAsync();
      if (result) {
        toast.success(t('admin.bootstrap.success' as TranslationKey));
      } else {
        toast.error(t('admin.bootstrap.alreadyExists' as TranslationKey));
      }
    } catch (err: unknown) {
      const messages: Record<string, string> = {
        bootstrap_not_configured: t('admin.bootstrap.notConfigured' as TranslationKey),
        email_verification_required: t('admin.bootstrap.verifyEmail' as TranslationKey),
        not_authorized: t('admin.bootstrap.notAuthorized' as TranslationKey),
      };
      toast.error(messages[err instanceof Error ? err.message : ''] || t('admin.bootstrap.failed' as TranslationKey));
    }
  };

  return (
    <div className="admin-scope flex min-h-screen items-center justify-center bg-gradient-to-b from-muted/40 to-background p-4">
      <Card className="w-full max-w-md overflow-hidden border-border bg-card shadow-lg">
        <div className="h-1 bg-gradient-to-r from-destructive/70 via-destructive to-destructive/70" />
        <CardHeader className="items-center space-y-3 pb-2 pt-8 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-destructive/10 text-destructive ring-8 ring-destructive/5">
            <Shield className="h-7 w-7" />
          </div>
          <CardTitle className="text-xl text-foreground">{t('admin.bootstrap.title' as TranslationKey)}</CardTitle>
          <p className="text-sm text-muted-foreground">{t('admin.bootstrap.intro' as TranslationKey)}</p>
        </CardHeader>
        <CardContent className="space-y-4 px-6 pb-8">
          <div className="flex min-w-0 items-center gap-3 rounded-xl border bg-muted/40 px-3 py-2.5">
            <UserRound className="h-4 w-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="text-[11px] text-muted-foreground">{t('adminPages.auditSupport.bootstrap.signedInAs')}</p>
              <p className="truncate text-sm font-medium text-foreground" dir="ltr">{user.email}</p>
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2.5 text-xs text-foreground">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
            <span>{t('admin.bootstrap.warning' as TranslationKey)}</span>
          </div>
          <Button
            onClick={handleBootstrap}
            disabled={bootstrap.isPending}
            className="w-full bg-red-600 hover:bg-red-700"
          >
            {bootstrap.isPending ? t('admin.bootstrap.working' as TranslationKey) : t('admin.bootstrap.claim' as TranslationKey)}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
