/**
 * /commerce/authorize?state=…
 *
 * Where a shop's owner agrees to connect it: our plugin on the shop opens this
 * page from the shop's own admin (docs/commerce/SECURITY.md §Pairing). The
 * approval gives a single-use code that goes back to the shop with the
 * browser. A request lives ten minutes and is used once, so what is left to do
 * is said for each way it can have ended.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { LanguageSelector } from '@/components/auth/LanguageSelector';
import { BrandLockup } from '@/components/brand/BrandLogo';
import { PluginLogo } from '@/components/plugins/PluginLogo';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { TLatin } from '@/features/aiModels/shared';
import { useAuth } from '@/features/auth/AuthContext';
import { Panel } from '@/features/calls/callCenterUi';
import { useGuideParams } from '@/features/plugins/guides/params';
import { usePluginErrors } from '@/features/plugins/pluginErrors';
import { usePluginNames } from '@/features/plugins/pluginNames';
import { pairingApi, type PairingRequest } from '@/features/plugins/stores/api';
import { ApproveForm } from '@/features/plugins/stores/ApproveForm';
import { backToShop, leaveTo } from '@/features/plugins/stores/leave';
import { shortAddress } from '@/features/plugins/stores/storeState';
import { useManagedWorkspaces } from '@/features/plugins/stores/useManagedWorkspaces';
import { Notice } from '@/features/plugins/ui';
import { usePlatformBrandingForLocale } from '@/hooks/usePublicBranding';
import { useTranslation } from '@/i18n';
import { withRedirect } from '@/lib/inAppRedirect';
import { PluginApiError } from '@/lib/plugins-api';

export default function CommerceAuthorizePage() {
  const { dir, locale } = useTranslation();
  const [searchParams] = useSearchParams();
  const state = searchParams.get('state') ?? '';
  const brandName = usePlatformBrandingForLocale(locale)?.platform_name;

  return (
    <div className="min-h-screen bg-background" dir={dir}>
      <div className="mx-auto flex max-w-xl flex-col gap-6 px-4 py-6 sm:py-10">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <BrandLockup name={brandName} />
          <LanguageSelector />
        </header>
        <main>{state ? <Request key={state} state={state} /> : <DeadEnd reason="missing" />}</main>
      </div>
    </div>
  );
}

function Request({ state }: { state: string }) {
  const { t } = useTranslation();
  // Ended while the page was open: the refused approval says how.
  const [over, setOver] = useState<string | null>(null);
  const request = useQuery({
    queryKey: ['commerce-pairing', state],
    queryFn: () => pairingApi.read(state),
    // This address is rate limited, and the approval is checked again anyway.
    staleTime: Infinity,
    retry: false,
  });
  const { data } = request;

  if (request.isLoading) return <Loading />;
  if (over === 'not_found' || (request.error instanceof PluginApiError && request.error.status === 404)) return <DeadEnd reason="unknown" />;
  if (!data) return <LoadFailed alone error={request.error} busy={request.isFetching} retry={() => void request.refetch()} />;
  if (over === 'already_used' || data.used) return <DeadEnd reason="used" />;

  const expired = over === 'expired' || data.expired;
  return (
    <Panel className="space-y-6 p-5 sm:p-6">
      <Heading request={data} asks={!expired} />
      {expired
        ? <Expired request={data} back={backToShop(data.providerType, data.redirectUri, state, 'expired')} />
        : <Question state={state} request={data} onOver={setOver} />}
      {expired && <p className="text-xs text-muted-foreground">{t('commerceAuthorize.expiredHint')}</p>}
    </Panel>
  );
}

/** Which plugin, and which site; what it asks, while that can still be answered. */
function Heading({ request, asks }: { request: PairingRequest; asks: boolean }) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const store = shortAddress(request.storeUrl ?? request.requestedOrigin);
  return (
    <div className="flex items-start gap-4">
      <PluginLogo id={request.providerType} />
      <div className="min-w-0 space-y-1.5">
        <h1 className="text-lg font-semibold leading-snug text-foreground">{t('commerceAuthorize.title', { plugin: nameOf(request.providerType) })}</h1>
        <p className="break-words text-sm leading-relaxed text-muted-foreground">
          <TLatin text={(vars) => (asks ? t('commerceAuthorize.asks', vars) : vars.store)} values={{ store }} />
        </p>
      </div>
    </div>
  );
}

function Question({ state, request, onOver }: { state: string; request: PairingRequest; onOver: (code: string) => void }) {
  const { pathname, search } = useLocation();
  const { workspaces, none, loading, failed, retry } = useManagedWorkspaces();
  const back = backToShop(request.providerType, request.redirectUri, state, 'access_denied');

  if (loading) return <Skeleton className="h-40 rounded-lg" aria-busy />;
  if (failed) return <LoadFailed retry={retry} />;
  // Signed up on the way here: /app makes the account's workspace, and comes back.
  if (none) return <Navigate to={withRedirect('/app', pathname + search)} replace />;
  if (workspaces.length === 0) return <ManagesNone back={back} />;
  return <ApproveForm state={state} request={request} workspaces={workspaces} back={back} onOver={onOver} />;
}

/** Somebody else has to approve it, or the same person with another account of theirs. */
function ManagesNone({ back }: { back: string | null }) {
  const { t } = useTranslation();
  const { user, signOut } = useAuth();
  const [leaving, setLeaving] = useState(false);
  // Without an account the page asks for one, and is come back to (RequireAuth).
  const switchAccount = async () => {
    setLeaving(true);
    await signOut();
    setLeaving(false);
  };
  return (
    <Notice tone="warning" title={t('commerceAuthorize.noWorkspace.title')}>
      <p>{t('commerceAuthorize.noWorkspace.body')}</p>
      {user?.email && (
        <p>
          {t('invite.wrongAccountSignedInAs')}:{' '}
          <span dir="ltr" data-latin-digits className="inline-block max-w-full break-all font-medium text-foreground">{user.email}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2 pt-1.5 text-foreground">
        <Button type="button" variant="outline" size="sm" disabled={leaving} onClick={() => void switchAccount()}>
          {leaving && <Loader2 className="animate-spin" aria-hidden />}
          {t('invite.signOutAndSwitch')}
        </Button>
        <Leave back={back} />
      </div>
    </Notice>
  );
}

const EXPIRED = {
  woocommerce: 'commerceAuthorize.expired',
  whmcs: 'commerceAuthorize.expiredWhmcs',
  opencart: 'commerceAuthorize.expiredOpencart',
} as const;

function Expired({ request, back }: { request: PairingRequest; back: string | null }) {
  const { t } = useTranslation();
  const params = useGuideParams(request.providerType);
  return <Notice tone="warning" title={t(EXPIRED[request.providerType], { ...params })} action={<Leave back={back} />} />;
}

/** The page's heading, where a notice is all there is on it. */
const NoticeHeading = ({ children }: { children: string }) => <span role="heading" aria-level={1}>{children}</span>;

/** A request there is nothing to do with here; the shop is where to go on. */
function DeadEnd({ reason }: { reason: 'missing' | 'unknown' | 'used' }) {
  const { t } = useTranslation();
  return (
    <Notice
      tone={reason === 'used' ? 'info' : 'warning'}
      title={<NoticeHeading>{t(`commerceAuthorize.${reason}.title`)}</NoticeHeading>}
      action={<Leave back={null} />}
    >
      <p>{t(`commerceAuthorize.${reason}.body`)}</p>
    </Notice>
  );
}

function LoadFailed({ alone = false, error, busy = false, retry }: {
  /** Nothing else is on the page. */
  alone?: boolean;
  error?: unknown;
  busy?: boolean;
  retry: () => void;
}) {
  const { t } = useTranslation();
  const { words } = usePluginErrors('');
  const title = t('commerceAuthorize.loadFailed');
  return (
    <Notice
      tone="danger"
      title={alone ? <NoticeHeading>{title}</NoticeHeading> : title}
      action={<Button type="button" variant="outline" size="sm" disabled={busy} onClick={retry}>{t('commerceAuthorize.retry')}</Button>}
    >
      {error && <p>{words(error).body}</p>}
    </Notice>
  );
}

/** Back to the shop where that is known, else into the panel. */
function Leave({ back }: { back: string | null }) {
  const { t } = useTranslation();
  return back
    ? <Button type="button" variant="outline" size="sm" onClick={() => leaveTo(back)}>{t('commerceAuthorize.back')}</Button>
    : <Button asChild variant="outline" size="sm"><Link to="/app">{t('commerceAuthorize.openPanel')}</Link></Button>;
}

function Loading() {
  return (
    <div aria-busy>
      <Skeleton className="h-80 rounded-xl" />
    </div>
  );
}
