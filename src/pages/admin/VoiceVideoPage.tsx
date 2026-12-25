/**
 * Voice & Video Center — single hub for ALL platform call management.
 *
 * Replaces the scattered surfaces:
 *   • Providers page → "Voice / Video" tab (now links here)
 *   • Widget Platform Settings → "Voice & Video channels" block (now links here)
 *
 * Reuses existing panels — NO backend changes, NO duplicated logic:
 *   • CallControlPlanePanel  → Channels / Network / Recording / Agora / Permissions
 *   • RolePermissionsPanel   → Permissions matrix
 *   • call-queue-api         → Live operations (active queue snapshot)
 *   • admin-calls-api        → Channel state + readiness
 */
import { useEffect, useState } from 'react';
import type React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Phone,
  Video,
  Network,
  Disc,
  Users,
  Shield,
  Building2,
  Radio,
  FileText,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  GitBranch,
  Timer,
  Voicemail,
  CalendarClock,
  Archive,
  ChevronRight,
  Clock,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import {
  fetchCallControlPlane,
  fetchPlatformCallbackSummary,
  fetchUpcomingCallbacks,
  type CallControlPlane,
} from '@/lib/admin-calls-api';
import { CallControlPlanePanel } from '@/components/admin/calls/CallControlPlanePanel';
import { RolePermissionsPanel } from '@/components/admin/calls/RolePermissionsPanel';
import { AgoraExternalProviderPanel } from '@/components/admin/calls/AgoraExternalProviderPanel';
import { LiveKitSelfHostedProviderPanel } from '@/components/admin/calls/LiveKitSelfHostedProviderPanel';
import { RecordingRetentionPanel } from '@/components/admin/calls/RecordingRetentionPanel';
import { useAdminWorkspaces } from '@/hooks/useAdmin';
import { Link, useSearchParams } from 'react-router-dom';
import { callbacksApi } from '@/lib/callbacks-api';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ReadPending } from '@/components/common/ReadPending';
import { pollState } from '@/lib/queryRetry';

function Loading() {
  return (
    <div className="flex items-center justify-center py-12 text-muted-foreground">
      <Loader2 className="h-5 w-5 animate-spin" />
    </div>
  );
}

/** One label / value line of a summary panel; long values wrap instead of widening the page. */
function SummaryLine({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-end font-mono text-xs [overflow-wrap:anywhere]" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

function OverviewTab() {
  const { t } = useTranslation();
  const cpQuery = useQuery({
    queryKey: ['admin', 'call-control-plane'],
    queryFn: fetchCallControlPlane,
    refetchInterval: 30_000,
  });
  const cp = cpQuery.data?.control_plane;
  const readiness = cpQuery.data?.readiness ?? {};
  const network = cpQuery.data?.network;
  const relayCountries = network?.turn?.countries ?? [];

  if (!cp) return <ReadPending query={pollState(cpQuery)} skeleton={<Loading />} title={t('admin.voiceVideo.loadFailed')} />;

  const onOff = (on: boolean) => (on ? t('admin.voiceVideo.enabled') : t('admin.voiceVideo.disabled'));

  return (
    <div className="space-y-4">
      {!cp.enabled && (
        <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/5 p-4">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
          <div className="min-w-0 text-sm">
            <strong className="text-foreground">{t('admin.voiceVideo.overview.disabledTitle')}</strong>
            <p className="mt-1 text-xs text-muted-foreground">{t('admin.voiceVideo.overview.disabledHint')}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatTile
          icon={Phone}
          tone={cp.voice_calls_enabled_global ? 'success' : 'neutral'}
          label={t('admin.voiceVideo.voice')}
          value={onOff(cp.voice_calls_enabled_global)}
        />
        <StatTile
          icon={Video}
          tone={cp.video_calls_enabled_global ? 'success' : 'neutral'}
          label={t('admin.voiceVideo.video')}
          value={onOff(cp.video_calls_enabled_global)}
        />
        <StatTile
          icon={Users}
          tone={cp.call_queue_enabled_global ? 'success' : 'neutral'}
          label={t('admin.voiceVideo.queue')}
          value={onOff(cp.call_queue_enabled_global)}
        />
        <StatTile
          icon={Disc}
          tone="violet"
          label={t('admin.voiceVideo.overview.recordingDefault')}
          value={cp.recording_default_enabled ? t('admin.voiceVideo.on') : t('admin.voiceVideo.off')}
          hint={t('admin.voiceVideo.overview.retentionDays', { count: cp.retention_default_days })}
        />
        <StatTile
          icon={Shield}
          tone="sky"
          label={t('admin.voiceVideo.verification')}
          value={cp.verification_required_for_visitor_calls ? t('admin.voiceVideo.required') : t('admin.voiceVideo.optional')}
        />
        <StatTile
          icon={Activity}
          tone="info"
          label={t('admin.voiceVideo.overview.primaryProvider')}
          value={<bdi className="capitalize">{cp.primary_provider}</bdi>}
          hint={
            <>
              {t('admin.voiceVideo.overview.fallback')}:{' '}
              {cp.fallback_policy === 'strict'
                ? t('admin.voiceVideo.control.strict')
                : <>{t('admin.voiceVideo.control.lenient')} · <bdi>{cp.secondary_provider}</bdi></>}
            </>
          }
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <AdminPanel
          icon={CheckCircle2}
          tone="success"
          title={t('admin.voiceVideo.overview.providerReadiness')}
          description={t('admin.voiceVideo.overview.providerReadinessHint')}
        >
          <div className="flex flex-wrap gap-2">
            {Object.keys(readiness).length === 0 && (
              <span className="text-xs text-muted-foreground">{t('admin.voiceVideo.overview.noProviders')}</span>
            )}
            {Object.entries(readiness).map(([name, ready]) => (
              <StatusPill key={name} tone={ready ? 'success' : 'warning'} icon={ready ? CheckCircle2 : AlertTriangle}>
                <bdi>{name}</bdi>
              </StatusPill>
            ))}
          </div>
        </AdminPanel>

        {network && (
          <AdminPanel icon={Network} tone="sky" title={t('admin.voiceVideo.overview.networkSummary')}>
            <dl className="divide-y">
              <SummaryLine label="RTC URL">
                {network.rtc_url ? (
                  <bdi dir="ltr">{network.rtc_url}</bdi>
                ) : (
                  <em className="font-sans text-muted-foreground">{t('admin.voiceVideo.notSet')}</em>
                )}
              </SummaryLine>
              <SummaryLine label={t('admin.voiceVideo.overview.icePolicy')}>{network.ice_policy}</SummaryLine>
              <SummaryLine label="TURN URLs">{network.turn?.urls?.length ?? 0}</SummaryLine>
              <SummaryLine label={t('admin.voiceVideo.overview.turnCredentials')}>
                {/* A shared secret is stored, to mint each call's credentials
                    from (an older backend sends only static_secret_present);
                    the static pair is the username and password typed in as
                    they are. */}
                {[
                  (network.turn?.shared_secret_present ?? network.turn?.static_secret_present)
                    ? t('admin.voiceVideo.overview.staticSecret')
                    : null,
                  network.turn?.username ? t('admin.voiceVideo.overview.staticPair') : null,
                ]
                  .filter(Boolean)
                  .join(' + ') || t('admin.voiceVideo.unset')}
              </SummaryLine>
              {(network.turn?.urls?.length ?? 0) > 0 && (
                <SummaryLine label={t('admin.voiceVideo.overview.relayFor')} testId="overview-relay-countries">
                  {/* Empty or '*' is everyone; anyone outside a listed
                      country keeps LiveKit's own relay. */}
                  {relayCountries.length > 0 && !relayCountries.includes('*')
                    ? relayCountries.join(', ')
                    : t('admin.voiceVideo.overview.relayEveryone')}
                </SummaryLine>
              )}
            </dl>
          </AdminPanel>
        )}
      </div>
    </div>
  );
}

/** The workspace's page in Super Admin: its own panel is for its members, and an admin is not one. */
const workspaceHref = (id: string) => `/admin/workspaces?id=${encodeURIComponent(id)}`;

/** A workspace line of a list: its mark, name, a second line and what is on its end. */
function WorkspaceLink({ to, name, sub, end }: { to: string; name: string; sub?: React.ReactNode; end: React.ReactNode }) {
  return (
    <Link to={to} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/40 sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Building2 className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{name}</div>
          {sub && <div className="truncate text-xs text-muted-foreground">{sub}</div>}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">{end}</div>
    </Link>
  );
}

function EmptyLine({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-8 text-center text-xs text-muted-foreground">{children}</div>;
}

function WorkspaceOverridesTab() {
  const { t } = useTranslation();
  // Lightweight visibility list — the actual per-workspace toggles live in
  // the workspace's own Widget Behavior page. This admin view just lets
  // platform managers see which workspaces exist and open the workspace in Super Admin.
  const list = useAdminWorkspaces(50, 0, '', 'newest');
  const workspaces = list.data;

  if (!workspaces) return <ReadPending query={list} skeleton={<Loading />} />;

  return (
    <AdminPanel
      icon={Building2}
      title={t('admin.voiceVideo.overrides.title')}
      description={t('admin.voiceVideo.overrides.description')}
      flush
    >
      <div className="divide-y">
        {(workspaces ?? []).map((w) => (
          <WorkspaceLink
            key={w.id}
            to={workspaceHref(w.id)}
            name={w.name}
            sub={
              <>
                <bdi>{w.slug}</bdi> · {t('admin.voiceVideo.overrides.members', { count: w.member_count })}
              </>
            }
            end={
              <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                {t('admin.voiceVideo.open')}
                <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
              </span>
            }
          />
        ))}
        {workspaces?.length === 0 && <EmptyLine>{t('admin.voiceVideo.noWorkspaces')}</EmptyLine>}
      </div>
    </AdminPanel>
  );
}

function LiveOperationsTab() {
  const { t } = useTranslation();
  // Aggregate "live operations" view. We do not introduce new APIs; we
  // surface the existing call-queue snapshot per workspace.
  const list = useAdminWorkspaces(20, 0, '', 'newest');
  const workspaces = list.data;
  return (
    <AdminPanel
      icon={Radio}
      tone="danger"
      title={t('admin.voiceVideo.live.title')}
      description={t('admin.voiceVideo.live.description')}
      flush
    >
      <div className="divide-y">
        {!workspaces && <ReadPending query={list} skeleton={<Loading />} />}
        {(workspaces ?? []).slice(0, 10).map((w) => (
          <WorkspaceLink
            key={w.id}
            to={workspaceHref(w.id)}
            name={w.name}
            end={
              <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                {t('admin.voiceVideo.open')}
                <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
              </span>
            }
          />
        ))}
        {workspaces?.length === 0 && <EmptyLine>{t('admin.voiceVideo.noWorkspaces')}</EmptyLine>}
      </div>
    </AdminPanel>
  );
}

function AuditTab() {
  const { t } = useTranslation();
  return (
    <AdminPanel
      icon={FileText}
      tone="neutral"
      title={t('admin.voiceVideo.audit.title')}
      description={t('admin.voiceVideo.audit.description')}
    >
      <Button asChild variant="outline" size="sm">
        <Link to="/admin/audit-logs">{t('admin.voiceVideo.audit.openLogs')}</Link>
      </Button>
    </AdminPanel>
  );
}

function RoutingTab() {
  const { t } = useTranslation();
  const cpQuery = useQuery({
    queryKey: ['admin', 'call-control-plane'],
    queryFn: fetchCallControlPlane,
    refetchInterval: 60_000,
  });
  const cp = cpQuery.data?.control_plane;
  const yesNo = (v: boolean) => (v ? t('admin.voiceVideo.yes') : t('admin.voiceVideo.no'));
  const code = 'rounded bg-muted px-1 py-0.5 font-mono text-[11px] [overflow-wrap:anywhere]';
  return (
    <div className="space-y-4">
      {!cp && <ReadPending query={pollState(cpQuery)} skeleton={<Loading />} title={t('admin.voiceVideo.loadFailed')} />}
      {cp && (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <StatTile icon={Users} tone={cp.call_queue_enabled_global ? 'success' : 'neutral'} label={t('admin.voiceVideo.routing.queueGlobal')} value={yesNo(cp.call_queue_enabled_global)} />
          <StatTile icon={Phone} tone={cp.voice_calls_enabled_global ? 'success' : 'neutral'} label={t('admin.voiceVideo.routing.voiceEnabled')} value={yesNo(cp.voice_calls_enabled_global)} />
          <StatTile icon={Video} tone={cp.video_calls_enabled_global ? 'success' : 'neutral'} label={t('admin.voiceVideo.routing.videoEnabled')} value={yesNo(cp.video_calls_enabled_global)} />
          <StatTile
            icon={Shield}
            tone="sky"
            label={t('admin.voiceVideo.verification')}
            value={cp.verification_required_for_visitor_calls ? t('admin.voiceVideo.required') : t('admin.voiceVideo.optional')}
          />
        </div>
      )}
      <AdminPanel icon={GitBranch} title={t('admin.voiceVideo.routing.title')} description={t('admin.voiceVideo.routing.description')}>
        <div className="grid gap-4 text-sm lg:grid-cols-2">
          <div className="rounded-lg border bg-muted/20 p-4">
            <div className="mb-2 font-semibold">{t('admin.voiceVideo.routing.eligibility')}</div>
            <ul className="list-disc space-y-1.5 ps-5 text-xs text-muted-foreground">
              <li>{t('admin.voiceVideo.routing.memberRule')}</li>
              <li>
                {t('admin.voiceVideo.routing.audioRule')} → <code className={code}>can_receive_audio_call</code>
              </li>
              <li>
                {t('admin.voiceVideo.routing.videoRule')} → <code className={code}>can_receive_video_call</code>
              </li>
              <li>
                {t('admin.voiceVideo.routing.queueRule')} → <code className={code}>can_join_queue_calls</code>
              </li>
              <li>
                {t('admin.voiceVideo.routing.notInCall')} (<code className={code}>in_call=false</code>)
              </li>
              <li>{t('admin.voiceVideo.routing.readinessRule')}</li>
            </ul>
          </div>
          <div className="rounded-lg border bg-muted/20 p-4">
            <div className="mb-2 font-semibold">{t('admin.voiceVideo.routing.decisionOrder')}</div>
            <ol className="space-y-2 text-xs text-muted-foreground">
              {(['direct', 'enqueue', 'callback', 'unavailable'] as const).map((k, i) => (
                <li key={k} className="flex items-start gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                    {(i + 1).toLocaleString()}
                  </span>
                  <span className="pt-0.5">{t(`admin.voiceVideo.routing.${k}`)}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </AdminPanel>
    </div>
  );
}

/**
 * The queue's timings, which the server's control plane carries
 * (server/services/calls/controlPlane.ts) beside the fields the client type
 * names. Partial: the tab shows the server's defaults when one is missing.
 */
interface QueueSlaFields {
  queue_offer_timeout_seconds: number;
  queue_max_wait_seconds: number;
  auto_expire_queue_after_seconds: number;
  callback_offer_after_timeout: boolean;
}

function QueueSlaTab() {
  const { t, locale } = useTranslation();
  const cpQuery = useQuery({
    queryKey: ['admin', 'call-control-plane'],
    queryFn: fetchCallControlPlane,
    refetchInterval: 60_000,
  });
  const cp = cpQuery.data?.control_plane as (CallControlPlane & Partial<QueueSlaFields>) | undefined;
  const secs = (n: number) => `${n.toLocaleString(locale)} ${t('admin.voiceVideo.seconds')}`;
  return (
    <AdminPanel icon={Timer} tone="warning" title={t('admin.voiceVideo.queueSla.title')} description={t('admin.voiceVideo.queueSla.description')}>
      {!cp ? (
        <ReadPending query={pollState(cpQuery)} skeleton={<Loading />} title={t('admin.voiceVideo.loadFailed')} />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile icon={Timer} label={t('admin.voiceVideo.queueSla.offerTimeout')} value={secs(cp.queue_offer_timeout_seconds ?? 25)} hint={t('admin.voiceVideo.queueSla.offerHint')} />
          <StatTile icon={Clock} tone="warning" label={t('admin.voiceVideo.queueSla.maxWait')} value={secs(cp.queue_max_wait_seconds ?? 180)} hint={t('admin.voiceVideo.queueSla.maxWaitHint')} />
          <StatTile icon={Archive} tone="neutral" label={t('admin.voiceVideo.queueSla.autoExpire')} value={secs(cp.auto_expire_queue_after_seconds ?? 600)} hint={t('admin.voiceVideo.queueSla.autoExpireHint')} />
          <StatTile
            icon={Voicemail}
            tone={cp.callback_offer_after_timeout ? 'success' : 'neutral'}
            label={t('admin.voiceVideo.queueSla.callbackFallback')}
            value={cp.callback_offer_after_timeout ? t('admin.voiceVideo.enabled') : t('admin.voiceVideo.disabled')}
            hint={t('admin.voiceVideo.queueSla.callbackHint')}
          />
        </div>
      )}
    </AdminPanel>
  );
}

function CallbacksTab() {
  const { t, locale } = useTranslation();
  const list = useAdminWorkspaces(50, 0, '', 'newest');
  const workspaces = list.data;
  const [counts, setCounts] = useState<Record<string, { open: number; total: number }>>({});
  const [loading, setLoading] = useState(true);
  const summaryQuery = useQuery({
    queryKey: ['admin', 'callbacks-summary'],
    queryFn: fetchPlatformCallbackSummary,
    refetchInterval: 30_000,
  });
  const summary = summaryQuery.data;
  const completionPct = summary ? Math.round((summary.completion_rate || 0) * 100) : 0;
  const upcomingQuery = useQuery({
    queryKey: ['admin', 'callbacks-upcoming'],
    queryFn: fetchUpcomingCallbacks,
    refetchInterval: 60_000,
  });
  const upcoming = upcomingQuery.data?.items ?? [];
  const scheduledCount = upcomingQuery.data?.scheduled_count;

  useEffect(() => {
    if (!workspaces) return;
    let cancelled = false;
    void (async () => {
      const out: Record<string, { open: number; total: number }> = {};
      for (const w of workspaces.slice(0, 25)) {
        try {
          const c = await callbacksApi.getCounts(w.id);
          if (cancelled) return;
          out[w.id] = {
            open: (c.requested ?? 0) + (c.scheduled ?? 0) + (c.in_progress ?? 0),
            total:
              (c.requested ?? 0) + (c.scheduled ?? 0) + (c.in_progress ?? 0) + (c.completed ?? 0) + (c.cancelled ?? 0),
          };
        } catch {
          /* skip */
        }
      }
      if (!cancelled) {
        setCounts(out);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaces]);

  return (
    <div className="space-y-4">
      {/* Phase 8D+ — Platform-wide summary cards */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile
          icon={Voicemail}
          label={t('admin.voiceVideo.callbacks.open')}
          value={summary?.open ?? '—'}
          hint={t('admin.voiceVideo.callbacks.acrossWorkspaces')}
        />
        <StatTile
          icon={CheckCircle2}
          tone="success"
          label={t('admin.voiceVideo.callbacks.completed')}
          value={summary?.counts?.completed ?? '—'}
          hint={t('admin.voiceVideo.callbacks.last30Days')}
        />
        <StatTile
          icon={AlertTriangle}
          tone="danger"
          label={t('admin.voiceVideo.callbacks.cancelled')}
          value={summary?.counts?.cancelled ?? '—'}
          hint={t('admin.voiceVideo.callbacks.last30Days')}
        />
        <StatTile
          icon={Activity}
          tone="violet"
          label={t('admin.voiceVideo.callbacks.completionRate')}
          value={summary && summary.total > 0 ? `${completionPct}%` : '—'}
          hint={
            summary
              ? t('admin.voiceVideo.callbacks.total', { count: summary.total })
              : t('admin.voiceVideo.callbacks.last30Days')
          }
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        {/* Phase 8E — Scheduled / upcoming callbacks (visitor-chosen times). */}
        <AdminPanel
          icon={CalendarClock}
          tone="sky"
          title={t('admin.voiceVideo.callbacks.upcoming')}
          description={t('admin.voiceVideo.callbacks.upcomingHint')}
          action={<StatusPill tone="info">{scheduledCount?.toLocaleString(locale) ?? '—'}</StatusPill>}
          flush
        >
          {!upcomingQuery.data ? (
            <ReadPending query={pollState(upcomingQuery)} skeleton={<Loading />} />
          ) : upcoming.length === 0 ? (
            <EmptyLine>{t('admin.voiceVideo.callbacks.noUpcoming')}</EmptyLine>
          ) : (
            <div className="divide-y">
              {upcoming.slice(0, 10).map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs sm:px-5">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400">
                      <CalendarClock className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{new Date(u.scheduled_for).toLocaleString(locale)}</div>
                      <div className="truncate text-muted-foreground">
                        {u.channel} ·{' '}
                        <bdi>{u.contact_phone || u.contact_email || t('admin.voiceVideo.callbacks.noContact')}</bdi>
                      </div>
                    </div>
                  </div>
                  <StatusPill tone="neutral">
                    {t(`admin.voiceVideo.callbacks.status.${u.status}` as TranslationKey)}
                  </StatusPill>
                </div>
              ))}
            </div>
          )}
        </AdminPanel>

        <AdminPanel
          icon={Voicemail}
          title={t('admin.voiceVideo.callbacks.requests')}
          description={t('admin.voiceVideo.callbacks.requestsHint')}
          flush
        >
          {!workspaces ? (
            <ReadPending query={list} skeleton={<Loading />} />
          ) : loading ? (
            <Loading />
          ) : (
            <div className="divide-y">
              {(workspaces ?? []).slice(0, 25).map((w) => {
                const c = counts[w.id];
                return (
                  <WorkspaceLink
                    key={w.id}
                    to={workspaceHref(w.id)}
                    name={w.name}
                    end={
                      <>
                        <StatusPill tone={c && c.open > 0 ? 'info' : 'neutral'}>
                          {c ? t('admin.voiceVideo.callbacks.openCount', { count: c.open }) : '—'}
                        </StatusPill>
                        <StatusPill tone="neutral">
                          {c ? t('admin.voiceVideo.callbacks.total30', { count: c.total }) : '—'}
                        </StatusPill>
                      </>
                    }
                  />
                );
              })}
              {workspaces?.length === 0 && <EmptyLine>{t('admin.voiceVideo.noWorkspaces')}</EmptyLine>}
            </div>
          )}
        </AdminPanel>
      </div>
    </div>
  );
}

const TABS: Array<[value: string, icon: React.ElementType, label: TranslationKey]> = [
  ['overview', Activity, 'admin.voiceVideo.tabs.overview'],
  ['channels', Phone, 'admin.voiceVideo.tabs.channels'],
  ['providers', Network, 'admin.voiceVideo.tabs.providers'],
  ['routing', GitBranch, 'admin.voiceVideo.tabs.routing'],
  ['queue-sla', Timer, 'admin.voiceVideo.tabs.queueSla'],
  ['callbacks', Voicemail, 'admin.voiceVideo.tabs.callbacks'],
  ['permissions', Shield, 'admin.voiceVideo.tabs.permissions'],
  ['overrides', Building2, 'admin.voiceVideo.tabs.overrides'],
  ['recordings', Archive, 'admin.voiceVideo.tabs.recordings'],
  ['live', Radio, 'admin.voiceVideo.tabs.live'],
  ['audit', FileText, 'admin.voiceVideo.tabs.audit'],
];

export default function VoiceVideoPage() {
  const { t } = useTranslation();
  // Controlled, so "Open RTC, TURN and network settings" on the Providers tab
  // can move to the Channels tab, where those settings live.
  // A link can name the tab it opens (?tab=recordings).
  const [params] = useSearchParams();
  const asked = params.get('tab');
  const [tab, setTab] = useState<string>(TABS.find(([value]) => value === asked)?.[0] ?? 'overview');
  return (
    <div className="space-y-6">
      <AdminPageHeader icon={Video} title={t('admin.voiceVideo.title')} description={t('admin.voiceVideo.subtitle')} />

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <AdminTabsList>
          {TABS.map(([value, Icon, label]) => (
            <AdminTabsTrigger key={value} value={value}>
              <Icon className="h-4 w-4" />
              {t(label)}
            </AdminTabsTrigger>
          ))}
        </AdminTabsList>

        <TabsContent value="overview" className="mt-0">
          <OverviewTab />
        </TabsContent>

        {/* Channels + recording: reuse the canonical control plane panel.
            It already covers master toggle, channel gates, recording defaults
            and verification policy — single source of truth. */}
        <TabsContent value="channels" className="mt-0">
          <CallControlPlanePanel />
        </TabsContent>

        {/* Providers & network: the same panel exposes provider selection,
            RTC/TURN endpoints and the external Agora adapter. Showing it
            again here would duplicate UI; instead we render only the Agora
            external adapter which is the only "extra" provider surface. */}
        <TabsContent value="providers" className="mt-0 space-y-4">
          <AdminPanel
            icon={Network}
            tone="sky"
            title={t('admin.voiceVideo.providers.title')}
            description={t('admin.voiceVideo.providers.description')}
          >
            {/* It used to click a tab found by a `value` attribute, which
                the tab buttons do not have, so it did nothing. */}
            <Button type="button" variant="outline" size="sm" onClick={() => setTab('channels')}>
              {t('admin.voiceVideo.providers.openNetwork')}
            </Button>
          </AdminPanel>
          <LiveKitSelfHostedProviderPanel />
          <AgoraExternalProviderPanel />
        </TabsContent>

        <TabsContent value="permissions" className="mt-0">
          <RolePermissionsPanel />
        </TabsContent>
        <TabsContent value="overrides" className="mt-0">
          <WorkspaceOverridesTab />
        </TabsContent>
        <TabsContent value="recordings" className="mt-0">
          <RecordingRetentionPanel />
        </TabsContent>
        <TabsContent value="live" className="mt-0">
          <LiveOperationsTab />
        </TabsContent>
        <TabsContent value="audit" className="mt-0">
          <AuditTab />
        </TabsContent>
        <TabsContent value="routing" className="mt-0">
          <RoutingTab />
        </TabsContent>
        <TabsContent value="queue-sla" className="mt-0">
          <QueueSlaTab />
        </TabsContent>
        <TabsContent value="callbacks" className="mt-0">
          <CallbacksTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
