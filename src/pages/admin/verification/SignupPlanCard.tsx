/**
 * Default plan for NEW signups — Super Admin → Core settings → Signup.
 *
 * Operator picks whether a brand-new workspace starts on the existing Trial
 * plan or the existing Free plan. Stored on `platform_settings` and
 * resolved server-side by server/services/billing/signupPlan.ts. Applies to
 * new signups only; existing workspaces are never changed.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Loader2, Save } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Rocket } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { adminFetch } from '@/hooks/useAdmin';
import { SettingsUnread } from '@/features/providers/SettingsUnread';
import { useTranslation, type TranslationKey } from '@/i18n';

type SignupPlanChoice = 'trial' | 'free';

export default function SignupPlanCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [choice, setChoice] = useState<SignupPlanChoice>('free');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const { data: settings, isLoading, isError, refetch } = useQuery({
    queryKey: ['platform_settings'],
    queryFn: async () => {
      const body = await adminFetch<{ settings: Record<string, unknown> | null }>('/api/admin/management/platform-settings');
      return body.settings;
    },
  });

  // The cards of this page share one read: another card's save never
  // overwrites a choice made here and not saved yet.
  useEffect(() => {
    if (!settings || dirty) return;
    setChoice(settings.signup_default_plan_mode === 'trial' ? 'trial' : 'free');
  }, [settings, dirty]);

  const save = async () => {
    setSaving(true);
    try {
      const body = await adminFetch<{ success: boolean; settings: Record<string, unknown> | null }>('/api/admin/management/platform-settings', {
        method: 'PUT',
        body: JSON.stringify({
          signup_default_plan_mode: choice,
        }),
      });
      const saved = body.settings ?? {};
      if (!('signup_default_plan_mode' in saved)) {
        throw new Error(t('admin.coreSettings.signupNotSupported' as TranslationKey));
      }
      qc.setQueryData(['platform_settings'], saved);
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
      icon={Rocket}
      tone="success"
      title={t('admin.coreSettings.signupPlan.title' as TranslationKey)}
      description={t('admin.coreSettings.signupPlan.hint' as TranslationKey)}
      action={
        <Button size="sm" onClick={save} disabled={!dirty || saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
          {t('admin.brandingPage.common.save' as TranslationKey)}
        </Button>
      }
    >
        {isLoading ? (
          <Skeleton className="h-16 w-full max-w-sm" />
        ) : isError && settings === undefined ? (
          <SettingsUnread failed onRetry={() => void refetch()} />
        ) : (
          <div className="grid max-w-sm gap-1.5">
            <Label>{t('admin.coreSettings.signupPlan.plan' as TranslationKey)}</Label>
            <Select value={choice} disabled={saving} onValueChange={(v: SignupPlanChoice) => { setChoice(v); setDirty(true); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="trial">{t('admin.coreSettings.signupPlan.modeTrial' as TranslationKey)}</SelectItem>
                <SelectItem value="free">{t('admin.coreSettings.signupPlan.modeFree' as TranslationKey)}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
    </AdminPanel>
  );
}
