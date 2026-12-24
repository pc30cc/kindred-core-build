/**
 * In-app email verification dialog.
 *
 * Used by the "email not verified" bar when the platform's signup
 * verification METHOD is `otp` and the GATE is `after`: the user is already
 * inside their workspace, so verification must happen in place instead of
 * bouncing them out to a full-page screen.
 *
 * Same self-hosted redemption path as the standalone page — Express only.
 */
import { useTranslation } from '@/i18n';
import { useEmailOtp } from '@/features/auth/useEmailOtp';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ShieldCheck, Loader2, RefreshCw } from 'lucide-react';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function EmailOtpDialog({ open, onOpenChange }: Props) {
  const { t, dir } = useTranslation();

  const otp = useEmailOtp({
    active: open,
    // A reload, so the session's verified flag is re-resolved server-side.
    onVerified: () => { window.location.reload(); },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm" dir={dir}>
        <DialogHeader className="items-center text-center">
          <div className="mx-auto mb-2 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
            <ShieldCheck className="h-7 w-7 text-primary" />
          </div>
          <DialogTitle>{t('auth.otpTitle')}</DialogTitle>
          <DialogDescription>
            {t('auth.otpDesc')}
            {otp.email ? (
              <span className="mt-1 block select-all font-medium text-foreground" dir="ltr">
                {otp.email}
              </span>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        {otp.starting ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <form onSubmit={otp.submit} className="space-y-4">
            <Input
              value={otp.code}
              onChange={(e) => otp.setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              dir="ltr"
              placeholder={'-'.repeat(otp.codeLength)}
              className="h-14 text-center text-2xl font-bold tracking-[0.5em]"
            />
            {otp.error && <p className="text-sm text-destructive" role="alert">{otp.error}</p>}
            <Button
              type="submit"
              className="h-11 w-full text-base font-semibold"
              disabled={!otp.canSubmit}
            >
              {otp.submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : t('auth.otpVerifyButton')}
            </Button>
          </form>
        )}

        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={otp.cooldown > 0 || otp.starting}
            onClick={otp.resend}
          >
            <RefreshCw className="h-4 w-4" />
            {otp.cooldown > 0
              ? t('auth.otpResendIn').replace('{seconds}', String(otp.cooldown))
              : t('auth.otpResend')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default EmailOtpDialog;
