import { Outlet, useLocation, useParams } from 'react-router-dom';
import { AppSidebar } from './AppSidebar';
import { AppShellSkeleton } from './AppShellSkeleton';
import { useAppShellReady } from '@/features/workspace/useAppShellReady';
import { AppTopBar } from './AppTopBar';
import { CommandPalette } from './CommandPalette';
import { MobileBottomNav } from './MobileBottomNav';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';
import { useI18n } from '@/i18n';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { WorkspaceNotFound } from '@/features/workspace/WorkspaceNotFound';
import { WorkspaceAccessNotice } from '@/features/workspace/WorkspaceAccessNotice';
import { useWorkspaceAccess } from '@/hooks/useWorkspaceAccess';
import { WorkspaceRedirect } from '@/features/workspace/WorkspaceRedirect';
import { useAuth } from '@/features/auth/AuthContext';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Locale } from '@/i18n/config';
import { SUPPORTED_LOCALES, LOCALE_CONFIG } from '@/i18n/config';
import { AlertTriangle, CheckCircle2, Loader2, MailCheck, X } from 'lucide-react';
import { resendMyVerificationEmail, ResendVerificationError } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useState, useEffect } from 'react';
import DegradedModeBanner from '@/components/realtime/DegradedModeBanner';
import { LockedDataBanner } from '@/components/layout/LockedDataBanner';
import { SeatLockGate } from '@/components/members/SeatLocked';
import { OperatorCallProvider } from '@/features/calls/OperatorCallContext';
import { DeskCallProvider } from '@/features/calls/DeskCallContext';
import { FloatingOperatorCallWindow } from '@/features/calls/FloatingOperatorCallWindow';
import { OnboardingHost } from '@/features/onboarding/OnboardingHost';
import { TeamCallProvider } from '@/features/teamCalls/TeamCallContext';
import { useOperatorHeartbeat } from '@/hooks/useOperatorHeartbeat';
import { useOperatorPresenceChannel } from '@/hooks/useOperatorPresenceChannel';
import { useOperatorInboxAlerts } from '@/features/notifications/useOperatorInboxAlerts';
import { fetchSignupPolicy } from '@/lib/emailOtp';
import { EmailOtpDialog } from '@/components/auth/EmailOtpDialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PhoneVerificationFlow } from '@/features/phone-verification/PhoneVerificationFlow';
import { useEdition } from '@/hooks/useEdition';
import { usePhoneVerificationStatus } from '@/features/phone-verification/hooks';
import { resolvePhoneStatus } from '@/features/phone-verification/status';
import { useApplyPanelTheme, usePanelTheme } from '@/themes/usePanelTheme';
import { isArtFamilySelection } from '../../../shared/panelThemes';
import { PanelThemePreviewBar } from '@/themes/PanelThemePreviewBar';
import { ArtShell } from '@/themes/art/shell/ArtShell';
import { ArtShellSkeleton } from '@/themes/art/shell/ArtShellSkeleton';
import { artSubPath, isArtEdgeToEdge, isArtFullBleed } from '@/themes/art/shell/layout';


// Cooldown between two resend attempts. The authoritative cooldown lives on
// the server (`/api/account/resend-verification` answers 429 with
// `retry_after_seconds`); this is only the optimistic client mirror so the
// button disables immediately and survives a page reload.
const RESEND_COOLDOWN_MS = 5 * 60 * 1000;
const RESEND_LS_KEY = 'verification_resend_until';
const BANNER_DISMISS_KEY = 'verification_banner_hidden_until';
const DISMISS_MS = 60 * 60 * 1000;

function readTimestamp(key: string): number {
  const raw = localStorage.getItem(key);
  const value = raw ? Number(raw) : 0;
  return Number.isFinite(value) ? value : 0;
}

function remainingMs(key: string): number {
  return Math.max(0, readTimestamp(key) - Date.now());
}

/**
 * Bottom-anchored verification bar.
 *
 * Resending goes through the self-hosted backend endpoint, which mints a
 * fresh `auth_verify_tokens` row and delivers the mail through the workspace's
 * configured email provider — the exact same path used at signup.
 */
function EmailVerificationBar() {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [cooldownMs, setCooldownMs] = useState(() => remainingMs(RESEND_LS_KEY));
  const [hiddenMs, setHiddenMs] = useState(() => remainingMs(BANNER_DISMISS_KEY));
  const [otpMode, setOtpMode] = useState(false);
  const [otpOpen, setOtpOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetchSignupPolicy().then((p) => {
      if (alive) setOtpMode(p.method === 'otp');
    });
    return () => {
      alive = false;
    };
  }, []);


  useEffect(() => {
    const id = setInterval(() => {
      setCooldownMs(remainingMs(RESEND_LS_KEY));
      setHiddenMs(remainingMs(BANNER_DISMISS_KEY));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const isCoolingDown = cooldownMs > 0;

  const startCooldown = (ms: number) => {
    const until = Date.now() + ms;
    localStorage.setItem(RESEND_LS_KEY, String(until));
    setCooldownMs(ms);
  };

  const waitLabel = (seconds: number) =>
    seconds >= 60
      ? t('auth.resendCooldown').replace('{minutes}', String(Math.ceil(seconds / 60)))
      : t('auth.resendCooldownSeconds').replace('{seconds}', String(seconds));

  const handleResend = async () => {
    if (sending || isCoolingDown) return;
    setSending(true);
    try {
      const result = await resendMyVerificationEmail(locale);
      if (result.already_verified) {
        toast.success(t('auth.emailAlreadyVerified'));
        return;
      }
      startCooldown(RESEND_COOLDOWN_MS);
      setSentTo(result.email || user?.email || null);
      toast.success(t('auth.verificationResent'), {
        description: t('auth.resendCheckInbox').replace('{email}', result.email || user?.email || ''),
      });
    } catch (err) {
      if (err instanceof ResendVerificationError && err.code === 'too_many_requests') {
        const wait = err.retryAfterSeconds || 60;
        startCooldown(wait * 1000);
        toast.warning(waitLabel(wait));
      } else {
        toast.error(t('auth.resendFailed'));
      }
    } finally {
      setSending(false);
    }
  };

  const dismiss = () => {
    const until = Date.now() + DISMISS_MS;
    localStorage.setItem(BANNER_DISMISS_KEY, String(until));
    setHiddenMs(DISMISS_MS);
  };

  if (hiddenMs > 0) return null;

  const buttonLabel = sending
    ? t('auth.resendSending')
    : isCoolingDown
      ? waitLabel(Math.ceil(cooldownMs / 1000))
      : t('auth.resendEmail');

  return (
    <div data-shell="notice" data-notice="email" className="shrink-0 border-t border-amber-500/30 bg-amber-500/10 px-4 py-2.5 backdrop-blur-sm">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-3 gap-y-2">
        <span data-notice-icon className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400">
          {sentTo ? <MailCheck className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
        </span>
        <p data-notice-text className="min-w-0 flex-1 text-sm leading-snug text-foreground">
          {sentTo ? (
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              {t('auth.resendCheckInbox').replace('{email}', sentTo)}
            </span>
          ) : (
            <>
              <span className="font-medium">{t('auth.emailNotVerified')}</span>
              {user?.email ? (
                <span data-notice-detail className="ms-1.5 text-muted-foreground">({user.email})</span>
              ) : null}
            </>
          )}
        </p>
        {/* In OTP mode no link is ever mailed, so the bar must send the
            user to the code screen instead of re-sending a link. */}
        {otpMode ? (
          <>
            <button
              onClick={() => setOtpOpen(true)}
              data-notice-action
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-amber-950 shadow-sm transition-colors hover:bg-amber-500/90"
            >
              {t('auth.otpVerifyNow')}
            </button>
            <EmailOtpDialog open={otpOpen} onOpenChange={setOtpOpen} />
          </>
        ) : (
          <button
            onClick={handleResend}
            disabled={sending || isCoolingDown}
            data-notice-action
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-amber-950 shadow-sm transition-colors hover:bg-amber-500/90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {buttonLabel}
          </button>
        )}

        <button
          onClick={dismiss}
          aria-label={t('common.close')}
          data-notice-dismiss
          className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/**
 * Sibling notice for an unverified / missing mobile number. Same bar strip as
 * the email notice so the user sees one consolidated verification area.
 */
function PhoneVerificationBar() {
  const { t } = useI18n();
  const { workspace } = useActiveWorkspace();
  const [open, setOpen] = useState(false);
  const ctx = { purpose: 'widget_access' as const, ...(workspace?.slug ? { workspaceSlug: workspace.slug } : {}) };
  // No SMS verification (International without Telnyx on): no notice either.
  const { features } = useEdition();
  const { data, isLoading, isError, refetch } = usePhoneVerificationStatus(
    ctx,
    Boolean(workspace?.slug) && features.smsVerification,
  );

  if (!features.smsVerification || !workspace?.slug || isLoading || isError || !data?.canVerify) return null;

  const status = resolvePhoneStatus({
    phoneMasked: data.phoneMasked,
    verified: Boolean(data.satisfied || data.verifiedAt),
  });
  if (status === 'verified') return null;

  return (
    <div data-shell="notice" data-notice="phone" className="shrink-0 border-t border-amber-500/30 bg-amber-500/10 px-4 py-2.5 backdrop-blur-sm">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-3 gap-y-2">
        <span data-notice-icon className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400">
          <AlertTriangle className="h-4 w-4" />
        </span>
        <p data-notice-text className="min-w-0 flex-1 text-sm leading-snug text-foreground">
          <span className="font-medium">
            {status === 'no_phone' ? t('auth.phoneNotSet') : t('auth.phoneNotVerified')}
          </span>
          {data.phoneMasked ? (
            <span data-notice-detail className="ms-1.5 font-mono text-muted-foreground" dir="ltr">
              ({data.phoneMasked})
            </span>
          ) : null}
        </p>
        <button
          onClick={() => setOpen(true)}
          data-notice-action
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-amber-950 shadow-sm transition-colors hover:bg-amber-500/90"
        >
          {t('auth.phoneVerifyNow')}
        </button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('phoneVerification.ownerTitle')}</DialogTitle>
            <DialogDescription>{t('phoneVerification.accountDialogBody')}</DialogDescription>
          </DialogHeader>
          <PhoneVerificationFlow
            context={ctx}
            initialPhoneMasked={data.phoneMasked ?? null}
            initialResendAfterSeconds={data.resendAfterSeconds ?? 0}
            initialChallengeId={data.activeChallengeId ?? null}
            initialChallengeExpiresInSeconds={data.challengeExpiresInSeconds ?? null}
            initialRemainingAttempts={data.remainingAttempts ?? null}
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

/** The Live Desk's call goes on whatever the shell shows: another page, another workspace, its skeleton. */
export function AppLayout() {
  return <DeskCallProvider><AppShell /></DeskCallProvider>;
}

function AppShell() {
  const { t, dir } = useI18n();
  const { user } = useAuth();
  const { workspace, workspaces, notFound, isLoading } = useActiveWorkspace();
  const { slug: routeSlug } = useParams<{ slug: string }>();
  // Suspended here, or no member any more: said in place of the page.
  const access = useWorkspaceAccess({ workspace, workspaces, notFound, slug: routeSlug });
  // Boot gate: user + workspace + plan only. See useAppShellReady.
  const shellReady = useAppShellReady(workspace?.id, isLoading);
  // The panel theme the Super Admin chose (or this tab is previewing), with
  // its options (Art: layout and colour scheme) on <html> as well.
  const panelTheme = usePanelTheme();
  useApplyPanelTheme(panelTheme.theme, panelTheme.options);
  const showVerificationBanner = user && !user.emailVerified;
  // Presence heartbeat → powers the "Operator activity" report.
  useOperatorHeartbeat(workspace?.id);
  // Primary live-presence signal (Centrifugo channel membership while visible).
  useOperatorPresenceChannel(workspace?.id);
  // The live Inbox on every page: lists, sidebar counters, the chime, the
  // banners and "assigned to you" (members who have an Inbox only).
  useOperatorInboxAlerts(workspace?.id);
  // Inbox is a full-bleed workspace surface: no page gutters, no page scroll.
  const { pathname } = useLocation();
  const isFullBleed =
    /\/inbox(\/|$)/.test(pathname) ||
    /\/settings(\/|$)/.test(pathname) ||
    /\/visitors(\/|$)/.test(pathname) ||
    /\/ai-agent(\/|$)/.test(pathname) ||
    /\/seo(\/|$)/.test(pathname) ||
    /\/analytics(\/|$)/.test(pathname);

  // Mobile web / PWA: the permanent 220px desktop rail (AppSidebar) is
  // replaced by a bottom tab bar + an on-demand Sheet drawer holding the
  // exact same AppSidebar content (variant="drawer") — never a second,
  // divergent copy of the nav/entitlement logic. Native (Capacitor) gets
  // neither: it has its own MobileRoutes shell (see src/App.tsx).
  const isMobile = useIsMobile();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Strict: if slug doesn't match any workspace, show 404
  useEffect(() => {
    // Mouse-follow light for .spotlight cards (Magic UI style)
    const onMove = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('.spotlight') as HTMLElement | null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${e.clientX - r.left}px`);
      el.style.setProperty('--my', `${e.clientY - r.top}px`);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  if (access.lost) {
    return (
      <WorkspaceAccessNotice
        lost={access.lost}
        name={access.name}
        others={workspaces.filter((w) => w.id !== workspace?.id)}
      />
    );
  }

  if (!isLoading && notFound) {
    // `/app/<page>` (OAuth callbacks, payment returns) outranks `/app/*` as
    // `/:slug/<page>` in React Router, landing here with slug "app" — send it
    // to the user's workspace instead of a 404.
    if (routeSlug === 'app') return <WorkspaceRedirect />;
    return <WorkspaceNotFound />;
  }

  // Hold the chrome back until the workspace and its plan are known, so the
  // sidebar never paints gated items that disappear a moment later.

  // Where the route sits in Art's frame (layout.ts), anchored after the
  // workspace slug.
  const artSub = artSubPath(pathname, routeSlug ? `/${routeSlug}` : '');

  if (!shellReady) {
    return isArtFamilySelection(panelTheme) ? (
      <ArtShellSkeleton layout={panelTheme.options.layout} subPath={artSub} wide={isArtEdgeToEdge(artSub)} />
    ) : (
      <AppShellSkeleton />
    );
  }

  // Art has a frame of its own (a top menu, or the side menu, as the Super
  // Admin chose) around the same page, providers and notices:
  // src/themes/art/shell/ArtShell.tsx. Vivid, built on Art, wears it too.
  if (isArtFamilySelection(panelTheme)) {
    return (
      <div dir={dir} data-shell="app" className="app-scope flex h-screen h-dvh flex-col overflow-hidden bg-background text-foreground">
        <OperatorCallProvider>
          {/* Colleague calls: the ring on every page, the call window above it (TEAM_CALLS.md). */}
          <TeamCallProvider workspaceId={workspace?.id} userId={user?.id}>
          <CommandPalette />
          <ArtShell
            layout={panelTheme.options.layout}
            // Art's own rule (layout.ts): the email client fills the area
            // too, and `/call-center/settings` stays a normal page.
            fullBleed={isArtFullBleed(artSub)}
            edgeToEdge={isArtEdgeToEdge(artSub)}
            notices={
              <>
                {showVerificationBanner && <EmailVerificationBar />}
                <PhoneVerificationBar />
                {/* Data the plan's limits lock (phase 4): owner and admins only.
                    At the bottom here: the getting-started checklist keeps
                    above it (SetupChecklist; empty, it has no height). */}
                <div data-bottom-bar>
                  <LockedDataBanner workspaceId={workspace?.id} />
                </div>
              </>
            }
          >
            {/* A member whose seat the plan paused sees why instead of the page. */}
            <SeatLockGate workspaceId={workspace?.id}>
              <Outlet />
            </SeatLockGate>
          </ArtShell>
          <FloatingOperatorCallWindow />
          {/* The getting-started guide: first sign-in, replay, checklist (ONBOARDING_GUIDE.md). */}
          <OnboardingHost workspaceId={workspace?.id} />
          {panelTheme.preview && (
            <PanelThemePreviewBar preview={panelTheme.preview} onEnd={panelTheme.endPreview} />
          )}
          </TeamCallProvider>
        </OperatorCallProvider>
      </div>
    );
  }

  return (
    <div dir={dir} data-shell="app" className="app-scope app-aurora flex h-screen h-dvh overflow-hidden bg-background text-foreground">
      <OperatorCallProvider>
        {/* Colleague calls: the ring on every page, the call window above it (TEAM_CALLS.md). */}
        <TeamCallProvider workspaceId={workspace?.id} userId={user?.id}>
        <CommandPalette />
        {isMobile ? (
          <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
            <SheetContent side={dir === 'rtl' ? 'right' : 'left'} className="w-[280px] p-0">
              <SheetTitle className="sr-only">{t('nav.menu')}</SheetTitle>
              <AppSidebar variant="drawer" onNavigate={() => setMobileNavOpen(false)} />
            </SheetContent>
          </Sheet>
        ) : (
          <AppSidebar />
        )}
        <div data-shell="frame" className="flex flex-1 flex-col overflow-hidden">
          <AppTopBar />
          <DegradedModeBanner />
          {/* Data the plan's limits lock (phase 4): owner and admins only. */}
          <LockedDataBanner workspaceId={workspace?.id} />
          <main
            data-shell="main"
            className={
              isFullBleed
                ? 'flex-1 overflow-hidden p-0'
                : 'flex-1 overflow-y-auto px-4 pb-8 pt-4 sm:px-6 sm:pb-10 sm:pt-5 lg:px-8'
            }
          >
            {/* A member whose seat the plan paused sees why instead of the page. */}
            <SeatLockGate workspaceId={workspace?.id}>
              <Outlet />
            </SeatLockGate>
          </main>
          {/* Verification notice sits at the BOTTOM so it never pushes the
              page header down; resend is wired to the self-hosted mailer. */}
          {showVerificationBanner && <EmailVerificationBar />}
          <PhoneVerificationBar />
          {isMobile && (
            <div
              aria-hidden
              className="shrink-0"
              style={{ height: 'calc(60px + env(safe-area-inset-bottom))' }}
            />
          )}
        </div>
        {/* `fixed`, so it renders outside this column entirely — see
            MobileBottomNav.tsx for why. The spacer above keeps page content
            from ending up underneath it. */}
        {isMobile && <MobileBottomNav onMenuClick={() => setMobileNavOpen(true)} />}
        {/* Survives route changes — reads the same LiveKit room as the
            sidebar surface so navigation never disconnects the call. */}
        <FloatingOperatorCallWindow />
        {/* The getting-started guide: first sign-in, replay, checklist (ONBOARDING_GUIDE.md). */}
        <OnboardingHost workspaceId={workspace?.id} />
        {panelTheme.preview && (
          <PanelThemePreviewBar preview={panelTheme.preview} onEnd={panelTheme.endPreview} />
        )}
        </TeamCallProvider>
      </OperatorCallProvider>
    </div>
  );
}
