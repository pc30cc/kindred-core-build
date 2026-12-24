/**
 * Email verification code screen.
 *
 * Used when the platform's signup verification METHOD is `otp`: no link is
 * ever mailed in that mode, so this page is the only redemption surface.
 * It works for both gates — reached right after signup when the gate is
 * `before`, or from the in-app banner when the gate is `after`.
 *
 * A code can only be requested for, and redeemed by, the signed-in account
 * it belongs to; the address is never taken from the URL.
 */
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { useEmailOtp } from '@/features/auth/useEmailOtp';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LanguageSelector } from '@/components/auth/LanguageSelector';
import { ShieldCheck, Loader2, RefreshCw, Home } from 'lucide-react';
import { inAppRedirect } from '@/lib/inAppRedirect';

export default function VerifyOtpPage() {
  const { t, dir } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const destination = inAppRedirect(params.get('redirect'), '/app');

  const otp = useEmailOtp({
    active: true,
    // A full load, so the session's verified flag (and the workspace the gate
    // may have been withholding) are re-resolved from the server.
    onVerified: () => { window.location.href = destination; },
  });

  return (
    <div className="auth-aurora min-h-screen flex items-center justify-center p-4" dir={dir}>
      <div className="w-full max-w-md">
        <div className="glass beam-border rounded-3xl shadow-glow p-8 space-y-6 text-center">
          <div className="mx-auto w-20 h-20 rounded-full bg-primary/10 flex items-center justify-center">
            <ShieldCheck className="w-10 h-10 text-primary" />
          </div>

          <div className="space-y-2">
            <h1 className="text-2xl font-bold text-foreground">{t('auth.otpTitle')}</h1>
            <p className="text-muted-foreground text-sm leading-relaxed">{t('auth.otpDesc')}</p>
            {otp.email && (
              <span className="inline-block text-sm font-medium text-foreground select-all" dir="ltr">
                {otp.email}
              </span>
            )}
          </div>

          {otp.starting ? (
            <div className="flex justify-center py-6">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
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
                className="btn-shimmer w-full h-12 text-base font-semibold"
                disabled={!otp.canSubmit}
              >
                {otp.submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : t('auth.otpVerifyButton')}
              </Button>
            </form>
          )}

          <div className="flex justify-center gap-3">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={otp.cooldown > 0 || otp.starting}
              onClick={otp.resend}
            >
              <RefreshCw className="w-4 h-4" />
              {otp.cooldown > 0
                ? t('auth.otpResendIn').replace('{seconds}', String(otp.cooldown))
                : t('auth.otpResend')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground gap-1.5"
              onClick={() => navigate(destination)}
            >
              <Home className="w-4 h-4" />
              {t('auth.otpLater')}
            </Button>
          </div>
        </div>

        <div className="mt-6">
          <LanguageSelector />
        </div>
      </div>
    </div>
  );
}
