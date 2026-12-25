/**
 * Native (iOS) login screen.
 *
 * Only rendered inside the Capacitor shell — the web login page is untouched.
 * Sign-up is intentionally absent: operators are invited from the dashboard.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, Loader2, Lock, Mail } from 'lucide-react';
import { useI18n, useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/features/auth/AuthContext';
import { authErrorText } from '@/features/auth/authErrorText';
import { usePlatformBrandingForLocale } from '@/hooks/usePublicBranding';
import { usePanelLanguages } from '@/hooks/usePlatformRegion';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { normalizeEmail } from './normalizeCredentials';
import { brandTokens } from '@/lib/brand';
import { BrandImage } from '@/components/brand/BrandLogo';
import { useSignInDestination } from '@/features/auth/loginPath';
import { SessionEndedNote } from '@/features/auth/SessionEndedNote';
import { withRedirect } from '@/lib/inAppRedirect';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const LANGUAGES: { code: Locale; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'tr', label: 'Türkçe' },
  { code: 'fa', label: 'فارسی' },
];

export default function MobileLoginPage() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { locale, setLocale, dir } = useI18n();
  const { signIn, user, isLoading: authLoading } = useAuth();
  const brand = usePlatformBrandingForLocale(locale);
  // Only the panel's languages (Super Admin → Branding), and no picker when
  // there is one language or the Super Admin hid the switcher.
  const panel = usePanelLanguages();
  const languages = panel.switcher ? LANGUAGES.filter((lang) => panel.locales.includes(lang.code)) : [];

  const { sessionEnded, destinationFor } = useSignInDestination();
  const [params] = useSearchParams();

  useEffect(() => {
    if (user && !authLoading) navigate(destinationFor(user.id), { replace: true });
  }, [user, authLoading, navigate, destinationFor]);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);

  // Before the platform's name arrives: "Webyar" in the Iranian edition (as
  // always), the International platform's own name otherwise.
  const brandName = brand?.platform_name || brandTokens(locale).brandLatin;
  const canSubmit = useMemo(
    () => EMAIL_RE.test(normalizeEmail(email)) && password.length > 0 && !loading,
    [email, password, loading],
  );

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    try {
      const { error, session } = await signIn({
        email: normalizeEmail(email),
        // As typed: the server knows the forms it may be stored in
        // (shared/latinKeyboard.ts).
        password,
      });
      if (error) {
        toast.error(t('auth.loginFailed'), { description: authErrorText(error, t) });
        return;
      }
      navigate(destinationFor(session?.user.id), { replace: true });
    } catch (err: unknown) {
      toast.error(t('auth.loginFailed'), { description: authErrorText(err, t) });
    } finally {
      setLoading(false);
    }
  };

  const field =
    'flex-1 min-w-0 h-[52px] bg-transparent border-0 outline-none text-[17px] text-foreground placeholder:text-muted-foreground/60 px-1';

  return (
    <div dir={dir} className="h-[100dvh] bg-background flex flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto px-6 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-4">
        <div className="mx-auto w-full max-w-[420px]">
          <div className="flex flex-col items-center gap-3 pt-2 pb-6">
            {/* The platform's symbol (the uploaded one, else the edition's
                kit), never a letter (owner, 2026-10-24). */}
            <BrandImage variant="symbol" alt={brandName} className="h-16 w-16 rounded-[1.25rem]" />
            <div className="text-center space-y-1">
              <h1 className="text-[28px] font-bold tracking-tight text-foreground">
                {t('auth.loginTitle')}
              </h1>
              <p className="text-[15px] text-muted-foreground">{t('auth.loginSubtitle')}</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            {sessionEnded && <SessionEndedNote />}
            <div className="rounded-2xl border border-border bg-card overflow-hidden divide-y divide-border">
              <div className="flex items-center px-4" dir="ltr">
                <Mail className="h-[18px] w-[18px] text-muted-foreground shrink-0" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className={cn(field, 'ml-3 text-left')}
                  autoComplete="username"
                  inputMode="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  required
                />
              </div>
              <div className="flex items-center px-4" dir="ltr">
                <Lock className="h-[18px] w-[18px] text-muted-foreground shrink-0" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className={cn(field, 'ml-3 text-left')}
                  autoComplete="current-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="p-2 -mr-2 text-muted-foreground active:opacity-60"
                  aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={!canSubmit}
              className={cn(
                'w-full h-14 rounded-2xl bg-primary text-primary-foreground text-[17px] font-semibold',
                'transition-all active:scale-[0.98] disabled:opacity-40 flex items-center justify-center gap-2',
              )}
            >
              {loading && <Loader2 className="h-5 w-5 animate-spin" />}
              {t('auth.login')}
            </button>

            <button
              type="button"
              onClick={() => navigate(withRedirect('/auth/forgot-password', sessionEnded ? null : params.get('redirect')))}
              className="w-full text-center text-[15px] text-primary py-2 active:opacity-60"
            >
              {t('auth.forgotPassword')}
            </button>
          </form>
        </div>
      </div>

      <div className="px-6 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-0">
        <div className="mx-auto w-full max-w-[420px] flex items-center justify-center gap-2">
          {languages.map((lang) => (
            <button
              key={lang.code}
              type="button"
              onClick={() => setLocale(lang.code)}
              className={cn(
                'px-4 py-2 rounded-full text-[15px] transition-colors',
                locale === lang.code
                  ? 'bg-primary/10 text-primary font-semibold'
                  : 'text-muted-foreground active:bg-muted',
              )}
            >
              {lang.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
