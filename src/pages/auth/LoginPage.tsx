import { BrandWordmark } from '@/components/brand/BrandLoader';
import { toLatinKeyboard } from '@/lib/latinKeyboard';
import { useState, useEffect, useMemo } from 'react';
import { AuthHeroPanel } from '@/components/auth/AuthHeroPanel';
import { AuthLegalLinks } from '@/components/auth/AuthLegalLinks';
import { BrandLockup } from '@/components/brand/BrandLogo';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { useAuth } from '@/features/auth/AuthContext';
import { authErrorText } from '@/features/auth/authErrorText';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { toast } from '@/lib/toast';
import { Eye, EyeOff, Loader2, ArrowRight, Mail, Lock, Check } from 'lucide-react';
import { usePlatformBrandingForLocale } from '@/hooks/usePublicBranding';
import { LanguageSelector } from '@/components/auth/LanguageSelector';
import { cn } from '@/lib/utils';
import { useSignupEnabled } from '@/hooks/useSignupEnabled';
import { useSignInDestination } from '@/features/auth/loginPath';
import { SessionEndedNote } from '@/features/auth/SessionEndedNote';
import { withRedirect } from '@/lib/inAppRedirect';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// iOS/Persian keyboards silently insert invisible bidi/zero-width marks and
// non-breaking spaces. They are never part of a real credential, but they do
// make an otherwise correct email/password mismatch on the server, which is
// why the native app could report "invalid email or password" for
// credentials that work in a desktop browser.
const INVISIBLE_RE = /[\u200B-\u200F\u061C\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const PERSIAN_DIGITS = /[\u06F0-\u06F9\u0660-\u0669]/g;

function stripInvisible(value: string): string {
  return value.replace(INVISIBLE_RE, '').replace(/\u00A0/g, ' ');
}

function normalizeEmail(value: string): string {
  return stripInvisible(value)
    .replace(PERSIAN_DIGITS, (d) => String(((d.codePointAt(0) as number) & 0xf)))
    .trim()
    .toLowerCase();
}


export default function LoginPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { t, locale, dir } = useTranslation();
  const { signIn, user, isLoading: authLoading } = useAuth();
  const brand = usePlatformBrandingForLocale(locale);
  const isRtl = dir === 'rtl';
  const { sessionEnded, destinationFor } = useSignInDestination();
  // Where to go afterwards, for the pages that lead here and back. Not a page
  // kept for the one person whose session ended.
  const onward = sessionEnded ? null : params.get('redirect');
  const invited = params.get('invited') === '1';

  useEffect(() => {
    if (user && !authLoading) {
      navigate(invited ? '/invite' : destinationFor(user.id), { replace: true });
    }
  }, [user, authLoading, navigate, invited, destinationFor]);

  const [email, setEmail] = useState('');
  const signupEnabled = useSignupEnabled();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const emailValid = useMemo(() => EMAIL_RE.test(email.trim()), [email]);

  const brandName = useMemo(() => brand?.platform_name || '', [brand]);

  const forgotHref = useMemo(
    () => withRedirect(emailValid ? `/auth/forgot-password?email=${encodeURIComponent(email.trim().toLowerCase())}` : '/auth/forgot-password', onward),
    [email, emailValid, onward],
  );

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setSetupRequired(false);
    try {
      // The password as typed: the server knows the forms it may be stored in
      // (shared/latinKeyboard.ts).
      const { error, session } = await signIn({ email: normalizeEmail(email), password });
      if (error) {
        // Migrated account with no first-party password yet — the backend
        // answers 403 { passwordSetupRequired: true }. Surface the real
        // remediation instead of a bare "login failed" toast.
        if ((error as Error & { passwordSetupRequired?: boolean }).passwordSetupRequired) {
          setSetupRequired(true);
          toast.error(t('auth.passwordSetupRequiredTitle'), {
            description: t('auth.passwordSetupRequiredDesc'),
          });
          return;
        }
        toast.error(t('auth.loginFailed'), { description: authErrorText(error, t) });
        return;
      }
      toast.success(t('auth.welcomeBack'));
      navigate(invited ? '/invite' : destinationFor(session?.user.id));
    } catch (err: unknown) {
      toast.error(t('auth.loginFailed'), { description: authErrorText(err, t) });
    } finally {
      setLoading(false);
    }
  };


  const fieldShell = (args: {
    id: string;
    icon: React.ReactNode;
    children: React.ReactNode;
    suffix?: React.ReactNode;
    state?: 'default' | 'success' | 'error';
  }) => {
    const isFocused = focused === args.id;
    const ringClass =
      args.state === 'error'
        ? 'border-destructive/60 ring-destructive/20'
        : args.state === 'success'
        ? 'border-success/60 ring-success/15'
        : 'border-border ring-primary/15';
    return (
      <div
        dir="ltr"
        className={cn(
          'group relative flex items-center h-12 rounded-xl border bg-background transition-all duration-200',
          'shadow-sm hover:border-foreground/20',
          isFocused && 'ring-4 border-primary',
          ringClass,
        )}
      >

        <span
          className={cn(
            'flex items-center justify-center w-12 h-full shrink-0 text-muted-foreground transition-colors',
            isFocused && 'text-primary',
            args.state === 'success' && !isFocused && 'text-success',
            args.state === 'error' && !isFocused && 'text-destructive',
          )}
          aria-hidden="true"
        >
          {args.icon}
        </span>
        {args.children}
        {args.suffix && (
          <span className="flex items-center justify-center w-11 h-full shrink-0">{args.suffix}</span>
        )}
      </div>
    );
  };

  const inputBase =
    'flex-1 min-w-0 h-full bg-transparent border-0 outline-none text-sm text-foreground placeholder:text-muted-foreground/70 disabled:opacity-50 px-1';

  return (
    <div className="fixed inset-0 flex" dir={dir}>
      <div className={`auth-aurora flex-1 flex flex-col overflow-y-auto ${isRtl ? 'order-2' : 'order-1'}`}>
        <div className="flex items-center justify-between px-8 py-5 shrink-0">
          <BrandLockup name={brandName} />
          <LanguageSelector />
        </div>

        <div className="flex-1 flex flex-col items-center justify-center px-6 pb-12">
          <div className="glass beam-border w-full max-w-[440px] space-y-8 rounded-3xl p-7 shadow-glow sm:p-9">
            <div className="space-y-2">
              <h1 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">{t('auth.loginTitle')}</h1>
              <p className="text-muted-foreground">{t('auth.loginSubtitle')}</p>
            </div>

            {sessionEnded && <SessionEndedNote />}

            <form onSubmit={handleLogin} className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="email" className="text-xs font-medium text-muted-foreground tracking-wide uppercase">
                  {t('auth.email')}
                </Label>
                {fieldShell({
                  id: 'email',
                  icon: <Mail className="w-4 h-4" />,
                  state: emailValid ? 'success' : 'default',
                  suffix: emailValid ? <Check className="w-4 h-4 text-success" /> : null,
                  children: (
                    <input
                      id="email"
                      type="text"
                      placeholder="you@company.com"
                      value={email}
                      onChange={(e) => setEmail(toLatinKeyboard(e.target.value))}
                      onFocus={() => setFocused('email')}
                      onBlur={() => setFocused(null)}
                      required
                      dir="ltr"
                      className={cn(inputBase, 'text-left')}
                      autoComplete="email"
                      inputMode="email"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  ),
                })}
              </div>

              <div className="space-y-2">
                <Label htmlFor="password" className="text-xs font-medium text-muted-foreground tracking-wide uppercase">
                  {t('auth.password')}
                </Label>
                {fieldShell({
                  id: 'password',
                  icon: <Lock className="w-4 h-4" />,
                  suffix: (
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="text-muted-foreground hover:text-foreground transition-colors p-1 -mr-1"
                      aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                      tabIndex={-1}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  ),
                  children: (
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onFocus={() => setFocused('password')}
                      onBlur={() => setFocused(null)}
                      required
                      dir="ltr"
                      className={cn(inputBase, 'text-left')}
                      autoComplete="current-password"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  ),
                })}
              </div>

              {setupRequired && (
                <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-3" role="alert">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-foreground">{t('auth.passwordSetupRequiredTitle')}</p>
                    <p className="text-xs text-muted-foreground leading-relaxed">{t('auth.passwordSetupRequiredDesc')}</p>
                  </div>
                  <Button asChild variant="outline" size="sm" className="w-full rounded-lg">
                    <Link to={forgotHref}>{t('auth.setPasswordAction')}</Link>
                  </Button>
                </div>
              )}

              <Button

                type="submit"
                className="btn-shimmer w-full h-12 text-base font-semibold gap-2 rounded-xl"
                disabled={loading}
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    {t('auth.login')}
                    <ArrowRight className={cn('w-4 h-4', isRtl && 'rotate-180')} />
                  </>
                )}
              </Button>
            </form>

            <div className="pt-2 text-center space-y-2">
              {signupEnabled !== false && (
                <p className="text-sm text-muted-foreground">
                  {t('auth.noAccount')}{' '}
                  <Link to={withRedirect('/auth/signup', onward)} className="text-primary hover:underline font-semibold">
                    {t('auth.signup')}
                  </Link>
                </p>
              )}
              <Link to={forgotHref} className="inline-block text-sm text-primary hover:underline font-medium">
                {t('auth.forgotPassword')}
              </Link>
            </div>
          </div>
          <BrandWordmark className="mt-6" />
        </div>
        <AuthLegalLinks className="shrink-0 px-6 pb-6" />
      </div>

      <AuthHeroPanel
        title={t('auth.loginPromoTitle')}
        subtitle={t('auth.loginPromoSubtitle')}
        className={`w-[44%] xl:w-[46%] ${isRtl ? 'order-1' : 'order-2'}`}
      />
    </div>
  );
}
