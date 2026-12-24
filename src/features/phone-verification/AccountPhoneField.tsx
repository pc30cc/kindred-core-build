/**
 * Account-settings phone field wired to the SAME verification pipeline used by
 * the widget gate. Whether the user starts verification here or in the gate,
 * it is one challenge, one state, one source of truth (the backend).
 *
 * When the user is not the one who verifies (no workspace context, or not the
 * owner) the legacy plain profile-phone field is rendered instead.
 */
import { useState, type ReactNode } from 'react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CheckCircle2, Loader2, ShieldAlert, Smartphone } from 'lucide-react';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { PhoneVerificationFlow } from './PhoneVerificationFlow';
import { usePhoneVerificationStatus } from './hooks';
import { PHONE_STATUS_LABEL_KEY, resolvePhoneStatus } from './status';
import { useEdition } from '@/hooks/useEdition';

interface Props {
  /** Rendered when verification is not available for this user/context. */
  fallback: ReactNode;
}

export function AccountPhoneField({ fallback }: Props) {
  const { t } = useTranslation();
  const { workspace } = useActiveWorkspace();
  const [open, setOpen] = useState(false);

  const ctx = { purpose: 'widget_access' as const, ...(workspace?.slug ? { workspaceSlug: workspace.slug } : {}) };
  // SMS verification is always on in the Iranian edition, and in International
  // only while Telnyx is on: otherwise (or when the server says it is not
  // required) the plain profile-phone field shows.
  const { features } = useEdition();
  const { data, isLoading, isError, refetch } = usePhoneVerificationStatus(
    ctx,
    Boolean(workspace?.slug) && features.smsVerification,
  );

  // The status is the owner's. Only the owner is told that they can verify or
  // when they did; for a member `satisfied` is about somebody else's number.
  const isSubject = Boolean(data?.canVerify || data?.verifiedAt);

  if (
    !features.smsVerification ||
    data?.required === false ||
    !workspace?.slug ||
    (isError && !data) ||
    (!isLoading && !isSubject)
  ) {
    return <>{fallback}</>;
  }

  if (isLoading) {
    return (
      <div className="space-y-2">
        <Label className="text-xs font-medium text-muted-foreground">{t('account.phone')}</Label>
        <div className="flex h-10 items-center rounded-md border border-border/60 px-3 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      </div>
    );
  }

  // The time of the verification is what makes it verified, even where the
  // masked number is not in the answer.
  const status = data?.verifiedAt ? 'verified' : resolvePhoneStatus({ phoneMasked: data?.phoneMasked });
  const verified = status === 'verified';

  return (
    <div className="space-y-2">
      <Label className="text-xs font-medium text-muted-foreground">{t('account.phone')}</Label>

      <div
        className={`flex min-h-10 w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border px-3 py-2 ${
          verified ? 'border-success/40 bg-success/5' : 'border-warning/40 bg-warning/5'
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${
              verified ? 'bg-success/10 text-success' : 'bg-warning/10 text-warning'
            }`}
          >
            {verified ? <CheckCircle2 className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {data?.phoneMasked ? (
              <p className="truncate font-mono text-sm text-foreground" dir="ltr">
                {data.phoneMasked}
              </p>
            ) : null}
            <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px]">
              {t(PHONE_STATUS_LABEL_KEY[status] as never)}
            </Badge>
          </div>
        </div>


        {!verified && (
          <Button size="sm" className="h-7 shrink-0 px-2.5 text-xs" onClick={() => setOpen(true)}>
            <Smartphone className="h-3.5 w-3.5 me-1.5" />
            {t('phoneVerification.accountVerifyCta')}
          </Button>
        )}
      </div>


      <p className="text-xs text-muted-foreground">
        {verified ? t('phoneVerification.accountVerifiedNote') : t('phoneVerification.accountUnverifiedNote')}
      </p>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('phoneVerification.ownerTitle')}</DialogTitle>
            <DialogDescription>{t('phoneVerification.accountDialogBody')}</DialogDescription>
          </DialogHeader>
          <PhoneVerificationFlow
            context={ctx}
            initialPhoneMasked={data?.phoneMasked ?? null}
            initialResendAfterSeconds={data?.resendAfterSeconds ?? 0}
            initialChallengeId={data?.activeChallengeId ?? null}
            initialChallengeExpiresInSeconds={data?.challengeExpiresInSeconds ?? null}
            initialRemainingAttempts={data?.remainingAttempts ?? null}
            onVerified={() => {
              setOpen(false);
              void refetch();
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
