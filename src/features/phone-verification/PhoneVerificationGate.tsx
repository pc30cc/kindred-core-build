/**
 * Generic gate for any registered verification purpose.
 *
 * This is UX only — the real enforcement lives in the backend (RLS policies
 * and the `assertPhoneVerificationSatisfied` guard). `full_page` is implemented
 * in this phase; `inline` and `dialog` reuse the same hooks and backend.
 */
import type { ReactNode } from 'react';
import { useTranslation } from '@/i18n';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { PhoneVerificationPurpose } from '@/lib/api';
import { PhoneVerificationFlow } from './PhoneVerificationFlow';
import { usePhoneVerificationStatus } from './hooks';
import type { PhoneVerificationMode } from './types';
import { useEdition } from '@/hooks/useEdition';

export interface PhoneVerificationGateProps {
  purpose: PhoneVerificationPurpose;
  workspaceId?: string;
  workspaceSlug?: string;
  mode?: PhoneVerificationMode;
  children: ReactNode;
}

export function PhoneVerificationGate({
  purpose,
  workspaceId,
  workspaceSlug,
  mode = 'full_page',
  children,
}: PhoneVerificationGateProps) {
  const { t } = useTranslation();
  const ctx = {
    purpose,
    ...(workspaceId ? { workspaceId } : {}),
    ...(workspaceSlug ? { workspaceSlug } : {}),
  };
  // SMS verification is always on in the Iranian edition; in International
  // only while Telnyx is configured and enabled (public config
  // `sms_verification`). Off, nothing is gated, and the server never requires
  // it either (server/services/phoneVerification).
  const { features } = useEdition();
  const { data, isLoading, isError, isFetching, refetch } = usePhoneVerificationStatus(ctx, features.smsVerification);

  if (!features.smsVerification) return <>{children}</>;

  if (isLoading || (!data && !isError)) {
    return (
      <div className="flex items-center justify-center p-16 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  // Fail closed: a status never read does not unlock the surface. One read
  // before stands while a later read fails (the server checks every write).
  if (isError && !data) {
    return (
      <div className="space-y-3 p-8 text-center text-sm text-muted-foreground">
        <p>{t('phoneVerification.errors.phone_verification_unavailable')}</p>
        <Button variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch(); }}>
          {t('common.retry')}
        </Button>
      </div>
    );
  }

  if (data?.satisfied) return <>{children}</>;

  // Non-owner members are never asked for a number and can never send an OTP.
  if (!data?.canVerify) {
    return (
      <div className={mode === 'full_page' ? 'max-w-xl mx-auto py-16' : 'py-6'}>
        <Card data-gate="member" className="card-elevated overflow-hidden border-warning/30">
          <div data-gate-strip className="h-1 w-full bg-gradient-to-r from-warning/70 via-warning to-warning/70" />
          <CardHeader className="items-center text-center pt-8 pb-8">
            <div className="relative mb-3">
              <div data-gate-halo className="absolute inset-0 rounded-2xl bg-warning/20 blur-xl" aria-hidden />
              <div data-gate-icon className="relative p-4 rounded-2xl bg-warning/10 ring-1 ring-warning/30">
                <ShieldAlert className="h-7 w-7 text-warning" />
              </div>
            </div>
            <CardTitle className="text-lg">{t('phoneVerification.memberLockedTitle')}</CardTitle>
            <CardDescription className="max-w-sm">{t('phoneVerification.memberLockedBody')}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className={mode === 'full_page' ? 'max-w-xl mx-auto py-12' : 'py-6'}>
      <Card data-gate="owner" className="card-elevated overflow-hidden">
        <div data-gate-strip className="h-1 w-full bg-gradient-to-r from-primary/60 via-primary to-primary/60" />
        <CardHeader className="items-center text-center pt-8 pb-4">
          <div className="relative mb-3">
            <div data-gate-halo className="absolute inset-0 rounded-2xl bg-primary/25 blur-xl" aria-hidden />
            <div data-gate-icon className="relative p-4 rounded-2xl bg-primary/10 ring-1 ring-primary/25">
              <ShieldCheck className="h-7 w-7 text-primary" />
            </div>
          </div>
          <CardTitle className="text-xl">{t('phoneVerification.ownerTitle')}</CardTitle>
          <CardDescription className="max-w-sm">{t('phoneVerification.ownerBody')}</CardDescription>
        </CardHeader>
        <CardContent className="pb-8">
          <PhoneVerificationFlow
            context={ctx}
            initialPhoneMasked={data?.phoneMasked ?? null}
            initialResendAfterSeconds={data?.resendAfterSeconds ?? 0}
            initialChallengeId={data?.activeChallengeId ?? null}
            initialChallengeExpiresInSeconds={data?.challengeExpiresInSeconds ?? null}
            initialRemainingAttempts={data?.remainingAttempts ?? null}
            onVerified={() => { void refetch(); }}
          />
        </CardContent>
      </Card>
    </div>
  );
}