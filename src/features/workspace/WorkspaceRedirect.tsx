import { BrandLoaderScreen } from '@/components/brand/BrandLoader';
/**
 * WorkspaceRedirect: Redirects /app to /:slug using the user's first workspace.
 * If user has no workspaces, auto-provisions one.
 */
import { Navigate, useLocation } from 'react-router-dom';
import { useWorkspaces } from '@/hooks/useWorkspace';
import { useAuth } from '@/features/auth/AuthContext';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LogOut, RefreshCw, HeadsetIcon, Mail } from 'lucide-react';
import { WorkspaceGlyph } from '@/components/ui/avatar-glyphs';
import { resendMyVerificationEmail } from '@/lib/api';
import { isDomainRefusal, settingsErrorMessage } from '@/lib/settingsErrors';
import { inAppRedirect } from '@/lib/inAppRedirect';
import { toast } from '@/lib/toast';
import { useLayoutEffect, useRef, useState } from 'react';
// Same-origin in dev/preview (Vite proxy), configured origin in production.
// Using import.meta.env directly here bypassed that and produced blocked
// cross-origin calls in the preview.
import { API_BASE } from '@/lib/apiBase';


export function WorkspaceRedirect() {
  const { data: workspaces, isLoading, refetch } = useWorkspaces();
  const { signOut, user } = useAuth();
  const { t, dir, locale } = useTranslation();
  const [provisioning, setProvisioning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [resending, setResending] = useState(false);
  // The owner's website, asked for when provisioning refused the one stored
  // (missing, or taken meanwhile): required for an account of one's own.
  const [askWebsite, setAskWebsite] = useState(false);
  const [website, setWebsite] = useState('');
  // Bumped by "Try again": a refetch that finds no workspace again returns
  // the same empty list, which alone would not run the provisioning again.
  const [attempt, setAttempt] = useState(0);
  const attempted = useRef(false);
  const location = useLocation();

  // Preserve any legacy non-workspace path (e.g. a payment-gateway callback
  // landing on /app/billing?callback=true) so the redirect keeps the target
  // page and its query string instead of dumping the user on the overview.
  const legacySuffix = (() => {
    const p = location.pathname;
    if (!p.startsWith('/app')) return '';
    const rest = p.slice('/app'.length).replace(/\/+$/, '');
    if (!rest || rest.startsWith('/w/')) return '';
    return rest;
  })();


  // Auto-provision workspace if user has account but no workspaces. Before
  // the page is painted: a new account would see "No workspace found" first.
  useLayoutEffect(() => {
    if (isLoading || attempted.current || provisioning) return;
    if (workspaces && workspaces.length === 0 && user) {
      attempted.current = true;
      setProvisioning(true);

      (async () => {
        try {
          // One server-owned operation handles both a fresh signup and any
          // account/workspace that was only partially provisioned earlier.
          const res = await fetch(`${API_BASE}/api/workspaces/provision-account`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(website.trim() ? { website: website.trim() } : {}),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({ error: res.statusText }));
            throw new Error(body.error || `API error: ${res.status}`);
          }
          await refetch();
        } catch (err: unknown) {
          console.error('Auto-provision failed:', err);
          const raw = String((err instanceof Error && err.message) || '');
          if (raw === 'email_verification_required') {
            setNeedsVerification(true);
          } else if (err instanceof TypeError || /failed to fetch|network/i.test(raw)) {
            setError(t('workspaceRedirect.connectionFailed'));
          } else if (isDomainRefusal(err)) {
            // The owner's website is missing, invalid or verified by another
            // workspace already: the existing sentence, and the website field.
            setAskWebsite(true);
            setError(settingsErrorMessage(err, t));
          } else {
            setError(raw || t('workspaceRedirect.createFailed'));
          }
        } finally {

          setProvisioning(false);
        }
      })();
    }
  }, [isLoading, workspaces, user, provisioning, refetch, t, website, attempt]);

  if (isLoading || provisioning) {
    return <BrandLoaderScreen />;
  }

  if (workspaces?.length) {
    // Sent to /app itself by a page that cannot do without a workspace: back to it.
    const sentFrom = /^\/app\/*$/.test(location.pathname) && inAppRedirect(new URLSearchParams(location.search).get('redirect'), '');
    return <Navigate to={sentFrom || `/${workspaces[0].slug}${legacySuffix}${location.search}`} replace />;
  }

  if (needsVerification) {
    const handleResend = async () => {
      setResending(true);
      try {
        await resendMyVerificationEmail(locale);
        toast.success(t('auth.verificationResent'));
      } catch {
        toast.error(t('auth.error'));
      }
      setResending(false);
    };

    return (
      <div dir={dir} className="flex min-h-screen items-center justify-center bg-background p-4">
        <div className="w-full max-w-md text-center space-y-6">
          <div className="mx-auto w-20 h-20 rounded-full bg-primary/10 flex items-center justify-center">
            <Mail className="h-10 w-10 text-primary" />
          </div>

          <div className="space-y-2">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              {t('auth.checkEmailTitle')}
            </h1>
            <p className="text-muted-foreground text-sm leading-relaxed max-w-sm mx-auto">
              {t('workspaceRedirect.emailVerificationRequired')}
            </p>
            {user?.email && (
              <p className="text-sm font-medium text-foreground" dir="ltr">{user.email}</p>
            )}
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <Button
              variant="default"
              onClick={() => {
                attempted.current = false;
                setNeedsVerification(false);
                setError(null);
                setAttempt((n) => n + 1);
                refetch();
              }}
              className="w-full sm:w-auto gap-2"
            >
              <RefreshCw className="h-4 w-4" />
              {t('workspaceRedirect.tryAgain')}
            </Button>
            <Button variant="outline" onClick={handleResend} disabled={resending} className="w-full sm:w-auto gap-2">
              <RefreshCw className={`h-4 w-4 ${resending ? 'animate-spin' : ''}`} />
              {t('auth.resendEmail')}
            </Button>
            <Button variant="ghost" onClick={() => signOut()} className="w-full sm:w-auto gap-2">
              <LogOut className="h-4 w-4" />
              {t('workspaceRedirect.signOut')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div dir={dir} className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-md text-center space-y-6">
        <div className="mx-auto w-20 h-20 rounded-2xl bg-muted flex items-center justify-center">
          <WorkspaceGlyph className="h-10 w-10 text-muted-foreground/60" />
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t('workspaceRedirect.title')}
          </h1>
          <p className="text-muted-foreground text-sm leading-relaxed max-w-sm mx-auto">
            {error
              ? t('workspaceRedirect.errorPrefix', { message: error })
              : t('workspaceRedirect.description')}
          </p>
        </div>

        {askWebsite && (
          <div className="space-y-2 text-start">
            <Label htmlFor="websiteDomain">{t('auth.websiteDomainLabel')}</Label>
            <Input
              id="websiteDomain"
              type="text"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              dir="ltr"
              className="text-left"
              maxLength={255}
              required
            />
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <Button
            variant="default"
            onClick={() => { attempted.current = false; setError(null); setAttempt((n) => n + 1); refetch(); }}
            disabled={askWebsite && !website.trim()}
            className="w-full sm:w-auto gap-2"
          >
            <RefreshCw className="h-4 w-4" />
            {t('workspaceRedirect.tryAgain')}
          </Button>
          <Button
            variant="outline"
            onClick={() => signOut()}
            className="w-full sm:w-auto gap-2"
          >
            <LogOut className="h-4 w-4" />
            {t('workspaceRedirect.signOut')}
          </Button>
        </div>

        <div className="pt-4 border-t border-border">
          <p className="text-xs text-muted-foreground flex items-center justify-center gap-1.5">
            <HeadsetIcon className="h-3.5 w-3.5" />
            {t('workspaceRedirect.help')}
          </p>
        </div>
      </div>
    </div>
  );
}

