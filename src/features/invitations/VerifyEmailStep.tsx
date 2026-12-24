/**
 * An existing account whose e-mail address is not verified yet, on its way to
 * accept an invitation link that was handed over by hand: verify first, then
 * accept. The platform's own verification does the work (a six-digit code or
 * a mailed link, whichever the Super Admin chose for signup); the invitation
 * itself waits in its HttpOnly context cookie, so both ways lead back here.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { EmailOtpDialog } from '@/components/auth/EmailOtpDialog';
import { Loader2 } from 'lucide-react';
import { fetchSignupPolicy } from '@/lib/emailOtp';
import { resendMyVerificationEmail, ResendVerificationError } from '@/lib/api';
import { toast } from '@/lib/toast';

interface Props {
  email: string | null;
  /** The person says it is done: back to the invitation, which asks the server again. */
  onContinue: () => void;
}

export function VerifyEmailStep({ email, onContinue }: Props) {
  const { t, locale } = useTranslation();
  const [byCode, setByCode] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchSignupPolicy().then((p) => { if (alive) setByCode(p.method === 'otp'); });
    return () => { alive = false; };
  }, []);

  const sendLink = async () => {
    setSending(true);
    try {
      const result = await resendMyVerificationEmail(locale);
      if (result.already_verified) { onContinue(); return; }
      setSentTo(result.email || email || '');
    } catch (err) {
      if (err instanceof ResendVerificationError && err.code === 'too_many_requests') {
        toast.error(t('auth.resendCooldownSeconds').replace('{seconds}', String(err.retryAfterSeconds || 60)));
      } else {
        toast.error(t('auth.resendFailed'));
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-3">
      {email ? <p className="text-center text-xs text-muted-foreground" dir="ltr">{email}</p> : null}
      {byCode ? (
        <>
          <Button className="w-full" onClick={() => setCodeOpen(true)}>{t('auth.otpVerifyNow')}</Button>
          <EmailOtpDialog open={codeOpen} onOpenChange={setCodeOpen} />
        </>
      ) : (
        <>
          <Button className="w-full" onClick={sendLink} disabled={sending}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : t('invite.verifyEmailSend')}
          </Button>
          {sentTo !== null ? (
            <p className="text-center text-sm text-muted-foreground" role="status">
              {t('auth.resendCheckInbox').replace('{email}', sentTo)}
            </p>
          ) : null}
        </>
      )}
      <Button className="w-full" variant="outline" onClick={onContinue}>{t('invite.verifyEmailDone')}</Button>
    </div>
  );
}
