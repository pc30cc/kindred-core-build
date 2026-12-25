/**
 * Signup email verification delivery — Super Admin → Verification & OTP.
 *
 * This is the ONE place an operator picks how signup verification is
 * delivered (link vs. self-hosted OTP) and when it is required. It is stored
 * on `platform_settings` and resolved server-side through
 * server/services/auth/signupPolicy.ts. Express-only; no edge functions.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Loader2, Save } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { MailCheck } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { adminFetch } from '@/hooks/useAdmin';
import { useVerificationOverview } from '@/hooks/useVerificationAdmin';
import { SettingsUnread } from '@/features/providers/SettingsUnread';
import { useTranslation, type TranslationKey } from '@/i18n';

type Method = 'link' | 'otp';
type Gate = 'before' | 'after';

export default function SignupDeliveryCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [method, setMethod] = useState<Method>('link');
  const [gate, setGate] = useState<Gate>('before');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const { data: settings, isLoading, isError, refetch } = useQuery({
    queryKey: ['platform_settings'],
    queryFn: async () => {
      const body = await adminFetch<{ settings: Record<string, unknown> | null }>('/api/admin/management/platform-settings');
      return body.settings;
    },
  });

  // A code can be chosen only where one can be sent: the server has the key
  // codes are made with. Unknown (not read) leaves the choice open.
  const { data: verification } = useVerificationOverview();
  const codesOff = verification?.readiness?.pepperConfigured === false;

  // The cards of this page share one read: another card's save never
  // overwrites a choice made here and not saved yet.
  useEffect(() => {
    if (!settings || dirty) return;
    setMethod(settings.signup_verification_method === 'otp' ? 'otp' : 'link');
    setGate(settings.signup_verification_gate === 'after' ? 'after' : 'before');
  }, [settings, dirty]);

  const save = async () => {
    setSaving(true);
    try {
      const body = await adminFetch<{ success: boolean; settings: Record<string, unknown> | null }>('/api/admin/management/platform-settings', {
        method: 'PUT',
        body: JSON.stringify({ signup_verification_method: method, signup_verification_gate: gate }),
      });
      const settings = body.settings ?? {};
      // An API build that predates this feature silently strips the two
      // fields (zod drops unknown keys), so the row comes back without them.
      // Say that plainly instead of a generic "save failed".
      const supported =
        'signup_verification_method' in settings && 'signup_verification_gate' in settings;
      if (!supported) {
        throw new Error(t('admin.coreSettings.signupNotSupported' as TranslationKey));
      }
      const savedMethod: Method = settings.signup_verification_method === 'otp' ? 'otp' : 'link';
      const savedGate: Gate = settings.signup_verification_gate === 'after' ? 'after' : 'before';
      if (savedMethod !== method || savedGate !== gate) {
        throw new Error(t('admin.brandingPage.common.saveFailed' as TranslationKey));
      }

      qc.setQueryData(['platform_settings'], body.settings);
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
      icon={MailCheck}
      tone="violet"
      title={t('admin.brandingPage.settings.general.signupVerification' as TranslationKey)}
      description={t('admin.brandingPage.settings.general.signupVerificationHint' as TranslationKey)}
      action={
        <Button size="sm" onClick={save} disabled={!dirty || saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
          {t('admin.brandingPage.common.save' as TranslationKey)}
        </Button>
      }
    >
        {isLoading ? (
          <div className="grid gap-5 md:grid-cols-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : isError && settings === undefined ? (
          <SettingsUnread failed onRetry={() => void refetch()} />
        ) : (
          <div className="grid gap-5 md:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>{t('admin.brandingPage.settings.general.signupMethod' as TranslationKey)}</Label>
              <Select value={method} disabled={saving} onValueChange={(v) => { setMethod(v as Method); setDirty(true); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="link">{t('admin.brandingPage.settings.general.signupMethodLink' as TranslationKey)}</SelectItem>
                  <SelectItem value="otp" disabled={codesOff}>{t('admin.brandingPage.settings.general.signupMethodOtp' as TranslationKey)}</SelectItem>
                </SelectContent>
              </Select>
              {codesOff && (
                <p className="text-xs text-amber-700 dark:text-amber-400">{t('admin.brandingPage.settings.general.signupMethodOtpUnavailable' as TranslationKey)}</p>
              )}
              <p className="text-xs text-muted-foreground">
                {method === 'otp'
                  ? t('admin.brandingPage.settings.general.signupMethodOtpHint' as TranslationKey)
                  : t('admin.brandingPage.settings.general.signupMethodLinkHint' as TranslationKey)}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label>{t('admin.brandingPage.settings.general.signupGate' as TranslationKey)}</Label>
              <Select value={gate} disabled={saving} onValueChange={(v) => { setGate(v as Gate); setDirty(true); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="before">{t('admin.brandingPage.settings.general.signupGateBefore' as TranslationKey)}</SelectItem>
                  <SelectItem value="after">{t('admin.brandingPage.settings.general.signupGateAfter' as TranslationKey)}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {gate === 'after'
                  ? t('admin.brandingPage.settings.general.signupGateAfterHint' as TranslationKey)
                  : t('admin.brandingPage.settings.general.signupGateBeforeHint' as TranslationKey)}
              </p>
            </div>
          </div>
        )}
    </AdminPanel>
  );
}
