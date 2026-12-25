/**
 * Public self-signup on/off — Super Admin → Core settings → Signup.
 *
 * When off, POST /api/auth/signup refuses every request, the signup page
 * shows a "registration closed" notice and the login page hides its signup
 * link. Existing users still sign in, and workspace invitations still create
 * accounts. Stored on `platform_settings.signup_enabled` and resolved
 * server-side by server/services/auth/signupPolicy.ts.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Loader2, Save } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { UserPlus } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { adminFetch } from '@/hooks/useAdmin';
import { SettingsUnread } from '@/features/providers/SettingsUnread';
import { useTranslation, type TranslationKey } from '@/i18n';

interface PlatformSettingsRow {
  signup_enabled?: boolean;
  [column: string]: unknown;
}

export default function SignupAccessCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const { data: settings, isLoading, isError, refetch } = useQuery({
    queryKey: ['platform_settings'],
    queryFn: async () => {
      const body = await adminFetch<{ settings: PlatformSettingsRow | null }>('/api/admin/management/platform-settings');
      return body.settings;
    },
  });

  // The cards of this page share one read: another card's save never
  // overwrites a choice made here and not saved yet.
  useEffect(() => {
    if (!settings || dirty) return;
    setEnabled(settings.signup_enabled !== false);
  }, [settings, dirty]);

  const save = async () => {
    setSaving(true);
    try {
      const body = await adminFetch<{ success: boolean; settings: PlatformSettingsRow | null }>('/api/admin/management/platform-settings', {
        method: 'PUT',
        body: JSON.stringify({ signup_enabled: enabled }),
      });
      const saved: PlatformSettingsRow = body.settings ?? {};
      if (!('signup_enabled' in saved)) {
        throw new Error(t('admin.coreSettings.signupNotSupported' as TranslationKey));
      }
      if ((saved.signup_enabled !== false) !== enabled) {
        throw new Error(t('admin.brandingPage.common.saveFailed' as TranslationKey));
      }
      qc.setQueryData(['platform_settings'], saved);
      qc.invalidateQueries({ queryKey: ['public_signup_policy'] });
      setDirty(false);
      toast({ title: t('admin.brandingPage.settings.saved' as TranslationKey) });
    } catch (e) {
      toast({
        title: t('admin.brandingPage.common.error' as TranslationKey),
        description: e instanceof Error ? e.message : t('admin.brandingPage.common.saveFailed' as TranslationKey),
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdminPanel
      icon={UserPlus}
      tone="info"
      title={t('admin.coreSettings.signupAccess.title' as TranslationKey)}
      description={t('admin.coreSettings.signupAccess.hint' as TranslationKey)}
      action={
        <Button size="sm" onClick={save} disabled={!dirty || saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
          {t('admin.brandingPage.common.save' as TranslationKey)}
        </Button>
      }
    >
        {isLoading ? (
          <Skeleton className="h-10 w-full max-w-sm" />
        ) : isError && settings === undefined ? (
          <SettingsUnread failed onRetry={() => void refetch()} />
        ) : (
          <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/20 p-3 sm:p-4">
            <div className="grid gap-1">
              <Label htmlFor="signup-enabled">{t('admin.coreSettings.signupAccess.label' as TranslationKey)}</Label>
              <p className="text-xs text-muted-foreground">
                {enabled
                  ? t('admin.coreSettings.signupAccess.onHint' as TranslationKey)
                  : t('admin.coreSettings.signupAccess.offHint' as TranslationKey)}
              </p>
            </div>
            <Switch
              id="signup-enabled"
              checked={enabled}
              disabled={saving}
              onCheckedChange={(v) => { setEnabled(v); setDirty(true); }}
            />
          </div>
        )}
    </AdminPanel>
  );
}
