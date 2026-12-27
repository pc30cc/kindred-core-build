import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLiveUsageRefresh } from '@/hooks/useLiveUsageRefresh';

import { Link } from 'react-router-dom';
import { NumberTicker } from '@/components/magic/NumberTicker';
import { useTranslation } from '@/i18n';
import { useCurrentWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { useAuth } from '@/features/auth/AuthContext';
import { useConversations } from '@/hooks/useConversations';
import { useOnlineVisitors, useVisitsToday } from '@/hooks/useVisitors';
import { useKBArticles } from '@/hooks/useKnowledgeBase';
import { useContacts } from '@/hooks/useContacts';
import { useTeamPresence } from '@/hooks/useTeamPresence';
import { useWorkspaceMembers } from '@/hooks/useWorkspaceMembers';
import { useWorkspaceUsage } from '@/hooks/usePlans';
import { useWorkspaceEffectiveEntitlements } from '@/hooks/useEntitlements';
import { useWorkspaceSections } from '@/hooks/useWorkspaceSections';
import { planAccessOf } from '@/lib/planAccess';
import type { DisplayableContact, DisplayGeoInfo } from '@/lib/contact-display';
import { aiCreditTileText, useAiWalletSummary } from '@/hooks/useAiWalletSummary';
import { formatBytesAsMb, formatMb } from '@/lib/storageUnits';
import { BYTES_PER_MB } from '../../../shared/planLimits';
import { useEdition } from '@/hooks/useEdition';
import { useWorkspaceRole, isWorkspaceAdmin } from '@/hooks/useWorkspaceRole';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { OperatorAvatar } from '@/components/ui/operator-avatar';
import { contactDisplayName } from '@/lib/contact-display';
import { IdentityListSkeleton } from '@/components/common/IdentitySkeleton';
import { ReadPending } from '@/components/common/ReadPending';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Area, AreaChart, ResponsiveContainer, Tooltip as ReTooltip, XAxis, YAxis, CartesianGrid,
} from 'recharts';
import {
  MessageSquare, Users, BookOpen, Eye, Inbox, Bot, ArrowUpRight, ArrowRight,
  Phone, Sparkles, CheckCircle2, Clock, ShieldCheck, CreditCard, Radio, HardDrive, Timer, MessageSquareX,
} from 'lucide-react';
import { AI_ACCENT, type AiAccent } from '@/components/ai-agent/AiPageHeader';
import { valueAxisWidth } from '@/lib/chartAxis';
import { cn } from '@/lib/utils';
import { useArtCharts } from '@/themes/art/charts/useArtCharts';
import { ArtColumns } from '@/themes/art/charts/ArtColumns';
import { isPlaceholderSubject } from '../../../shared/conversationSubject';
import { conversationEndOf } from '../../../shared/inactivityClose';

/** English placeholder subjects persisted by the widget/AI — localized in the UI. */
/** The fields of a conversation the dashboard reads. */
interface DashboardConversation {
  id: string;
  status?: string | null;
  /** The visitor waits for our answer (server-derived, server/services/needsReply.ts). */
  needs_reply?: boolean | null;
  created_at?: string | null;
  last_message_at?: string | null;
  updated_at?: string | null;
  contacts?: (DisplayableContact & { avatar_url?: string | null }) | null;
  contact_id?: string | null;
  visitor_os?: string | null;
  visitor_device?: string | null;
  visitor_country_code?: string | null;
  visitor_network?: {
    geo?: DisplayGeoInfo | null;
    device?: { os?: string | null; device?: string | null } | null;
  } | null;
  visitor_name?: string | null;
  last_message_preview?: string | null;
  subject?: string | null;
  /** How a closed conversation was closed (shared/inactivityClose.ts). */
  metadata?: { closed_reason?: string | null; closed_from?: string | null } | null;
}

/** A presence row joined with the member directory. */
interface TeamRow {
  user_id?: string;
  state?: string;
  status?: string;
  presence_state?: string;
  /** `manual_away`: away by their own choice ("Away from desk"), not idle. */
  reason?: string;
  full_name?: string | null;
  name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
}

export default function OverviewPage() {
  const { t, locale, dir } = useTranslation();
  // Art draws the activity as daily columns (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const workspace = useCurrentWorkspace();
  const { user } = useAuth();
  const wsPath = useWorkspacePath();

  // Visitors and Contacts are plan sections: their numbers, cards and links
  // appear only when the plan includes them (the sidebar's rule), and their
  // data is not even fetched otherwise. Conversations are the Inbox's, which
  // staff without one (shared/chatRoles.ts) are not shown either.
  const sections = useWorkspaceSections();
  const inboxOk = sections.visible('inbox');
  // Read once the role is known: the Inbox shows while it loads, but staff
  // without one get 403 from its routes.
  const conversationList = useConversations(inboxOk && sections.roleKnown ? workspace?.id : undefined);
  const conversations = conversationList.data;
  const roleRead = useWorkspaceRole(workspace?.id);
  const wsRole = roleRead.data;
  /** The conversations wait for the role: one that failed is read again first. */
  const conversationsRead = sections.roleKnown ? conversationList : roleRead;
  const visitorsInPlan = sections.visible('visitors');
  const contactsInPlan = sections.visible('contacts');
  const { data: visitors } = useOnlineVisitors(visitorsInPlan ? workspace?.id : undefined);
  const { data: visitsToday } = useVisitsToday(visitorsInPlan ? workspace?.id : undefined);
  const { data: articles } = useKBArticles(workspace?.id);
  const { data: contacts } = useContacts(contactsInPlan ? workspace?.id : undefined);
  const presenceRead = useTeamPresence(workspace?.id);
  const teamData = presenceRead.data;
  const memberList = useWorkspaceMembers(workspace?.id);
  const members = memberList.data;
  /** The team card is drawn from both reads; one that failed is read again. */
  const teamRead = {
    isError: (presenceRead.isError && !teamData) || (memberList.isError && !members),
    refetch: () => Promise.all([presenceRead, memberList].filter((q) => q.isError).map((q) => q.refetch())),
  };
  // Presence only carries availability; identity comes from the member directory.
  const memberById = useMemo(() => {
    const m = new Map<string, { full_name: string | null; email: string | null; avatar_url: string | null }>();
    for (const x of members ?? []) m.set(x.user_id, x);
    return m;
  }, [members]);
  const team = useMemo(
    () =>
      ((teamData?.presence ?? []) as TeamRow[]).map((p): TeamRow => {
        const prof = memberById.get(p.user_id);
        return {
          ...p,
          full_name: p.full_name ?? prof?.full_name ?? null,
          email: p.email ?? prof?.email ?? null,
          avatar_url: p.avatar_url ?? prof?.avatar_url ?? null,
        };
      }),
    [teamData, memberById],
  );
  // Operators (agents/viewers) never see plan, billing or onboarding surfaces.
  const canSeeBilling = isWorkspaceAdmin(wsRole);
  // The plan card reads the same effective snapshot every gate reads
  // (override ?? plan ?? registry default), never the raw plan row.
  const { data: effective } = useWorkspaceEffectiveEntitlements(workspace?.id);
  const { data: usageRow } = useWorkspaceUsage(workspace?.id);
  const { data: aiWallet } = useAiWalletSummary(workspace?.id, canSeeBilling);
  const edition = useEdition();

  // Live usage: keep the "Plan & usage" card fresh without a page refresh.
  const queryClient = useQueryClient();
  const refreshUsage = useCallback(() => {
    if (!workspace?.id) return;
    queryClient.invalidateQueries({ queryKey: ['workspace-usage', workspace.id] });
    queryClient.invalidateQueries({ queryKey: ['ai-credit-snapshot', workspace.id] });
  }, [queryClient, workspace?.id]);
  useLiveUsageRefresh(!!workspace?.id, refreshUsage);



  const tr = t as unknown as (k: string) => string;
  const isRtl = dir === 'rtl';
  const numberLocale = locale === 'fa' ? 'fa-IR' : locale === 'tr' ? 'tr-TR' : 'en-US';
  const fmt = (v: number) => v.toLocaleString(numberLocale);
  /** A figure of a read: a dash until it has answered (and when it failed), never 0. */
  const figure = (read: unknown, v: number) => (read === undefined ? undefined : v);
  const shown = (v: number | undefined) => (v === undefined ? '—' : fmt(v));

  const list = (conversations ?? []) as unknown as DashboardConversation[];
  // Waiting for an answer from us: the server's needs-reply (an open thread
  // whose newest turn is the visitor's), not every open conversation — an
  // answered one is open too (finding I-01).
  const openConvos = list.filter((c) => c.status === 'open').length;
  const needsReplyConvos = list.filter((c) => c.status === 'open' && c.needs_reply === true).length;
  // How each one ended (shared/inactivityClose.ts): the timer's close of an
  // open or pending conversation is no resolve, and neither is its visitor's
  // end; a close of a resolved one stays the operator's.
  const ends = list.map((c) => conversationEndOf(c.status ?? '', c.metadata));
  const resolved = ends.filter((e) => e !== null && e !== 'closed_inactive' && e !== 'closed_visitor').length;
  const autoClosed = ends.filter((e) => e === 'closed_inactive').length;
  const visitorClosed = ends.filter((e) => e === 'closed_visitor').length;
  // Truly online right now: presence status online AND seen in the last 5 minutes
  const onlineVisitors = ((visitors ?? []) as Array<{ status?: string; updated_at?: string | null; last_seen_at?: string | null }>).filter((v) => {
    if (v.status !== 'online') return false;
    const ts = v.updated_at || v.last_seen_at;
    if (!ts) return true;
    return Date.now() - new Date(ts).getTime() < 5 * 60 * 1000;
  }).length;
  const teamOnline = team.filter((m) => m.state === 'online' || m.status === 'online').length;


  // 14-day conversation trend (falls back to the window around the latest data)
  const chartData = useMemo(() => {
    const localKey = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };
    const dateOf = (c: DashboardConversation) => {
      const ts = c.created_at || c.last_message_at || c.updated_at;
      if (!ts) return null;
      const d = new Date(ts);
      return Number.isNaN(d.getTime()) ? null : d;
    };

    const dates = list.map(dateOf).filter((d): d is Date => d !== null);
    const now = new Date();
    const latest = dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : now;
    // if nothing happened in the last 14 days, shift the window to the latest activity
    const cutoff = new Date(now);
    cutoff.setHours(0, 0, 0, 0);
    cutoff.setDate(cutoff.getDate() - 13);
    const anchor = latest.getTime() >= cutoff.getTime() ? now : latest;

    const days: { key: string; value: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(anchor);
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - i);
      days.push({ key: localKey(d), value: 0 });
    }
    const idx = new Map(days.map((d, i) => [d.key, i]));
    for (const d of dates) {
      const k = localKey(d);
      if (idx.has(k)) days[idx.get(k)!].value += 1;
    }
    return days;
  }, [list]);

  /** A day of the chart, in the panel's language of the moment. */
  const dayLabel = (key: string) => new Date(`${key}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

  const planLocalized = (effective?.plan?.localized || {}) as Record<string, { name?: string | null } | null | undefined>;
  const planName =
    planLocalized[locale]?.name?.trim() ||
    planLocalized['en']?.name?.trim() ||
    effective?.plan?.name ||
    '—';
  const planLimits = planAccessOf(effective, false);
  const usageNum = (k: string): number | undefined => {
    if (usageRow === undefined) return undefined;
    const v = (usageRow as Record<string, unknown> | null | undefined)?.[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };
  const storageBytes = usageNum('storage_bytes');
  // The effective limit (-1 = unlimited, 0 = not allowed, >0 = capped);
  // undefined while the snapshot is not read: neither capped nor unlimited.
  const limitNum = (key: string) => planLimits.limit(key) ?? (effective ? -1 : undefined);
  const isUnlimited = (v: number | undefined) => v !== undefined && v < 0;
  // Storage in MB.
  const storageLimitMb = limitNum('storage_mb');
  const storagePct = storageLimitMb !== undefined && storageLimitMb > 0 && storageBytes !== undefined
    ? Math.min(100, Math.round((storageBytes / (storageLimitMb * BYTES_PER_MB)) * 100))
    : 0;

  const seatLimit = limitNum('max_agents');
  const seatUsed = figure(teamData, team.length);
  const contactLimit = limitNum('max_contacts');
  const contactUsed = contacts?.length;


  // `undefined`: not known yet, or its read failed.
  const stats: { label: string; value: number | undefined; icon: React.ElementType; accent: AiAccent; path: string }[] = [
    ...(inboxOk
      ? [{ label: tr('dashboard.statOpenConversations'), value: figure(conversations, openConvos), icon: Inbox, accent: 'indigo' as AiAccent, path: '/inbox' }]
      : []),
    ...(visitorsInPlan
      ? [
          { label: tr('dashboard.statOnlineVisitors'), value: figure(visitors, onlineVisitors), icon: Radio, accent: 'emerald' as AiAccent, path: '/visitors' },
          { label: tr('dashboard.statVisitsToday'), value: visitsToday, icon: Eye, accent: 'sky' as AiAccent, path: '/visitors' },
        ]
      : []),
    ...(contactsInPlan
      ? [{ label: tr('dashboard.statContacts'), value: contactUsed, icon: Users, accent: 'amber' as AiAccent, path: '/contacts' }]
      : []),
    { label: tr('dashboard.statTeamOnline'), value: figure(teamData, teamOnline), icon: ShieldCheck, accent: 'rose', path: '/team' },
  ];

  const recent = list.slice(0, 6);

  return (
    <div dir={dir} className="blur-fade-stagger space-y-6">
      {/* ── Hero ─────────────────────────────────────────── */}
      <section data-page-hero="dashboard" className="relative overflow-hidden beam-border rounded-3xl border border-border/60 bg-brand-soft p-6 shadow-glow sm:p-7">
        <div className="pointer-events-none absolute -top-24 end-[-4rem] h-64 w-64 rounded-full bg-brand-violet/25 blur-3xl animate-aurora" />
        <div className="pointer-events-none absolute bottom-[-7rem] start-1/4 h-56 w-56 rounded-full bg-brand-teal/25 blur-3xl animate-aurora" />
        <div className="pointer-events-none absolute -bottom-16 end-1/3 h-40 w-40 rounded-full bg-brand-coral/15 blur-3xl" />
        <div className="bg-dots pointer-events-none absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_top_right,black,transparent_70%)]" />
        <span aria-hidden className="meteor" style={{ top: 10, insetInlineEnd: 80 }} />
        <span aria-hidden className="meteor" style={{ top: 40, insetInlineEnd: 260, animationDelay: "2.4s" }} />
        <span aria-hidden className="meteor" style={{ top: 0, insetInlineEnd: 420, animationDelay: "4.8s" }} />
        {/* The date, the greeting and the workspace line are gone (owner,
            2026-11-28); the page keeps its heading for screen readers. */}
        <h1 className="sr-only">{tr('nav.dashboard')}</h1>
        {canSeeBilling && (
        <div className="relative flex flex-wrap items-start justify-end gap-4">
          <Link
            to={wsPath('/billing')}
            data-hero-aside
            className="group flex items-center gap-3 rounded-2xl border border-border/60 bg-card/80 px-4 py-3 shadow-sm backdrop-blur transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white shadow-md shadow-violet-500/25">
              <Sparkles className="h-4 w-4" />
            </span>
            <span className="leading-tight">
              <span className="block text-[11px] text-muted-foreground">{tr('dashboard.currentPlan')}</span>
              <span className="block text-sm font-semibold text-foreground">{planName}</span>
            </span>
            <ArrowRight className={`h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 ${isRtl ? 'rotate-180' : ''}`} />
          </Link>
        </div>
        )}

        {/* quick actions */}
        <div data-hero-actions className={cn('relative flex flex-wrap gap-2', canSeeBilling && 'mt-5')}>
          {[
            { label: tr('dashboard.openInbox'), icon: Inbox, path: '/inbox', accent: 'emerald' as AiAccent, hidden: !inboxOk },
            { label: tr('dashboard.manageContacts'), icon: Users, path: '/contacts', accent: 'amber' as AiAccent, hidden: !contactsInPlan },
            { label: tr('dashboard.manageKb'), icon: BookOpen, path: '/knowledge-base', accent: 'cyan' as AiAccent },
            { label: tr('dashboard.aiAgent'), icon: Bot, path: '/ai-agent', accent: 'violet' as AiAccent, hidden: !sections.visible('aiAgent') },
          ].filter((a) => !a.hidden).map((a) => (
            <Link
              key={a.label}
              to={wsPath(a.path)}
              className="group inline-flex items-center gap-2 rounded-2xl border border-border/60 bg-card/70 py-1.5 pe-3.5 ps-1.5 text-xs font-semibold text-foreground shadow-sm backdrop-blur transition-all hover:-translate-y-0.5 hover:shadow-md"
            >
              <span className={cn(
                'flex h-7 w-7 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-sm transition-transform group-hover:scale-105',
                AI_ACCENT[a.accent].grad,
              )}>
                <a.icon className="h-3.5 w-3.5" />
              </span>
              {a.label}
            </Link>
          ))}
        </div>
      </section>

      {/* ── KPI cards ────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {stats.map((s) => {
          const a = AI_ACCENT[s.accent];
          return (
            <Link
              key={s.label}
              to={wsPath(s.path)}
              data-figure="kpi"
              className="group magic-card spotlight px-4 py-3.5 hover:-translate-y-1"
            >
              <span className={cn('pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r', a.grad)} />
              <span className={cn('pointer-events-none absolute -top-10 -end-8 h-20 w-20 rounded-full blur-2xl opacity-0 transition-opacity duration-300 group-hover:opacity-100', a.glow)} />
              <div className="relative flex items-center gap-2.5">
                <span data-figure-icon className={cn(
                  'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-sm transition-transform duration-300 group-hover:scale-110',
                  a.grad,
                )}>
                  <s.icon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-lg font-bold leading-none tabular-nums text-foreground">{typeof s.value === 'number' ? <NumberTicker value={s.value} format={(n) => fmt(n)} /> : '—'}</div>
                  <div className="mt-1 line-clamp-2 text-[11px] font-medium leading-tight text-muted-foreground">{s.label}</div>
                </div>
              </div>

            </Link>
          );
        })}
      </div>

      {/* ── Main grid ────────────────────────────────────── */}
      <div className="grid gap-4 xl:grid-cols-3">
        {/* Chart */}
        {inboxOk && (
        <div data-panel="chart" className="relative overflow-hidden magic-card spotlight p-5 xl:col-span-2">
          <div className="pointer-events-none absolute -top-16 -start-10 h-40 w-40 rounded-full bg-indigo-500/15 blur-3xl" />
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span data-panel-icon className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-md shadow-indigo-500/25">
                <MessageSquare className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-foreground">{tr('dashboard.activityTitle')}</h2>
                <p className="text-xs text-muted-foreground">{tr('dashboard.activitySubtitle')}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span data-panel-stat data-resolved className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {tr('dashboard.resolvedConversations')}: <b className="text-foreground">{shown(figure(conversations, resolved))}</b>
              </span>
              {autoClosed > 0 && (
                <span
                  data-panel-stat
                  data-auto-closed
                  title={tr('dashboard.autoClosedHint')}
                  className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-muted-foreground ring-1 ring-border"
                >
                  <Timer className="h-3.5 w-3.5" />
                  {tr('dashboard.autoClosedConversations')}: <b className="text-foreground">{fmt(autoClosed)}</b>
                </span>
              )}
              {visitorClosed > 0 && (
                <span
                  data-panel-stat
                  data-closed-by-visitor
                  title={tr('dashboard.visitorClosedHint')}
                  className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-muted-foreground ring-1 ring-border"
                >
                  <MessageSquareX className="h-3.5 w-3.5" />
                  {tr('dashboard.visitorClosedConversations')}: <b className="text-foreground">{fmt(visitorClosed)}</b>
                </span>
              )}
              <span data-panel-stat className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/10 px-2.5 py-1 text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-300">
                <Clock className="h-3.5 w-3.5" />
                {tr('dashboard.avgResponse')}: <b className="text-foreground">{shown(figure(conversations, needsReplyConvos))}</b>
              </span>
            </div>
          </div>
          <div className="relative h-[240px] w-full" dir="ltr">
            {!conversations ? (
              <ReadPending query={conversationsRead} skeleton={<Skeleton className="h-full w-full rounded-xl" />} />
            ) : art ? (
              <ArtColumns
                kit={art}
                data={chartData}
                xKey="key"
                valueKey="value"
                name={tr('dashboard.usageConversations')}
                empty={tr('dashboard.noConversations')}
              />
            ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                <defs>
                  {/* Violet-500, indigo-500, cyan-500 through the palette
                      variables, so a panel theme can repaint the chart. */}
                  <linearGradient id="convGrad" data-chart-gradient="fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" style={{ stopColor: 'rgb(var(--palette-violet-500))', stopOpacity: 0.45 }} />
                    <stop offset="60%" style={{ stopColor: 'rgb(var(--palette-indigo-500))', stopOpacity: 0.15 }} />
                    <stop offset="100%" style={{ stopColor: 'rgb(var(--palette-cyan-500))', stopOpacity: 0 }} />
                  </linearGradient>
                  <linearGradient id="convStroke" data-chart-gradient="stroke" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" style={{ stopColor: 'rgb(var(--palette-indigo-500))' }} />
                    <stop offset="50%" style={{ stopColor: 'rgb(var(--palette-violet-500))' }} />
                    <stop offset="100%" style={{ stopColor: 'rgb(var(--palette-cyan-500))' }} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="key" tickFormatter={dayLabel} tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} interval="preserveStartEnd" />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} width={valueAxisWidth(chartData.map((d) => d.value), 10)} />
                <ReTooltip
                  labelFormatter={dayLabel}
                  contentStyle={{
                    background: 'hsl(var(--popover))',
                    border: '1px solid hsl(var(--border))',
                    borderRadius: 12,
                    fontSize: 12,
                    color: 'hsl(var(--popover-foreground))',
                  }}
                  labelStyle={{ color: 'hsl(var(--muted-foreground))' }}
                />
                <Area type="monotone" dataKey="value" name={tr('dashboard.usageConversations')} stroke="url(#convStroke)" strokeWidth={2.5} fill="url(#convGrad)" />
              </AreaChart>
            </ResponsiveContainer>
            )}
          </div>
        </div>
        )}

        {/* Plan & usage — admins/owners only */}
        {canSeeBilling && (
        <div data-panel="plan" className="relative overflow-hidden magic-card spotlight p-5">
          <div className="pointer-events-none absolute -top-16 -end-10 h-40 w-40 rounded-full bg-emerald-500/15 blur-3xl" />
          <div className="relative mb-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span data-panel-icon className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-500 text-white shadow-md shadow-emerald-500/25">
                <CreditCard className="h-4 w-4" />
              </span>
              <h2 className="text-sm font-semibold text-foreground">{tr('dashboard.planUsage')}</h2>
            </div>
            <Link to={wsPath('/billing')} data-panel-link className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-300">
              <CreditCard className="h-3.5 w-3.5" />
              {tr('dashboard.manageBilling')}
            </Link>
          </div>

          <div data-plan-current className="relative rounded-2xl border border-primary/20 bg-brand-soft p-3.5">
            <p className="text-[11px] text-muted-foreground">{tr('dashboard.currentPlan')}</p>
            <p className="text-lg font-bold text-foreground">{planName}</p>
          </div>

          {/* Storage consumption (bytes vs. plan storage_mb), in MB */}
          <div data-plan-usage className="relative mt-4 rounded-2xl border border-border/60 bg-muted/30 p-3.5">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <HardDrive className="h-3.5 w-3.5" />
                {tr('dashboard.storageUsed')}
              </span>
              <span className="font-medium tabular-nums text-foreground">
                {storageBytes === undefined ? '—' : formatBytesAsMb(storageBytes, locale)}
                {isUnlimited(storageLimitMb) ? ' / ∞' : ` / ${storageLimitMb === undefined ? '—' : formatMb(storageLimitMb, locale)}`}
              </span>
            </div>
            <div data-unlimited={isUnlimited(storageLimitMb) || undefined} className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-500"
                style={{ width: `${isUnlimited(storageLimitMb) ? 6 : Math.max(storagePct, storageLimitMb && storageBytes !== undefined ? 3 : 0)}%` }}
              />
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {[
                { label: tr('dashboard.usageConversations'), value: shown(usageNum('conversations_count')) },
                { label: tr('dashboard.usageMessages'), value: shown(usageNum('messages_count')) },
                {
                  label: tr('dashboard.usageAiCredits'),
                  // As the billing page's AI card shows it (useAiWalletSummary.ts).
                  value: aiWallet ? aiCreditTileText(aiWallet, edition.isIran, numberLocale) : '—',
                },


              ].map((m) => (
                <div key={m.label} className="rounded-2xl border border-border/50 bg-card/70 px-2.5 py-2.5 text-center backdrop-blur">
                  <div className="text-sm font-bold tabular-nums text-foreground">{m.value}</div>
                  <div className="mt-0.5 line-clamp-2 text-[10px] leading-tight text-muted-foreground">{m.label}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="relative mt-4 space-y-4">
            {[
              ...(contactsInPlan
                ? [{ label: tr('dashboard.statContacts'), used: contactUsed, limit: contactLimit, grad: 'from-amber-500 to-orange-500' }]
                : []),
              { label: tr('dashboard.usageMembers'), used: seatUsed, limit: seatLimit, grad: 'from-rose-500 to-pink-500' },
              // The snapshot already reads the legacy KB keys enforcement falls back to.
              { label: tr('dashboard.statKbArticles'), used: articles?.length, limit: limitNum('max_kb_articles'), grad: 'from-cyan-500 to-sky-500' },
            ].map((row) => {
              const unlimited = isUnlimited(row.limit);
              const pct = unlimited || !row.limit || row.used === undefined ? 0 : Math.min(100, Math.round((row.used / row.limit) * 100));
              return (
                <div key={row.label}>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">{row.label}</span>
                    <span className="font-medium tabular-nums text-foreground">
                      {shown(row.used)}{unlimited ? ' / ∞' : ` / ${shown(row.limit)}`}
                    </span>
                  </div>
                  <div data-unlimited={unlimited || undefined} className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn('h-full rounded-full bg-gradient-to-r transition-all duration-500', row.grad)}
                      style={{ width: `${unlimited ? 6 : !row.limit || row.used === undefined ? 0 : Math.max(pct, 3)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

        </div>
        )}
      </div>

      {/* ── Recent + team ────────────────────────────────── */}
      <div className="grid gap-4 xl:grid-cols-3">
        {/* Recent conversations */}
        {inboxOk && (
        <div data-panel="list" className="magic-card spotlight xl:col-span-2">
          <div data-panel-header className="flex items-center justify-between border-b border-border/60 bg-gradient-to-r from-sky-500/[0.10] to-transparent px-5 py-3.5">
            <div className="flex items-center gap-3">
              <span data-panel-icon className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-blue-500 text-white shadow-md shadow-sky-500/25">
                <MessageSquare className="h-4 w-4" />
              </span>
              <h2 className="text-sm font-semibold text-foreground">{tr('dashboard.recentConversations')}</h2>
            </div>
            <Link to={wsPath('/inbox')} data-panel-link className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-300">
              {tr('dashboard.viewAll')}
            </Link>
          </div>
          {!conversations ? (
            <ReadPending query={conversationsRead} skeleton={<IdentityListSkeleton rows={5} avatarClassName="h-8 w-8" />} />
          ) : recent.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-5 py-12 text-center">
              <MessageSquare className="h-7 w-7 text-muted-foreground/50" />
              <p className="text-sm text-muted-foreground">{tr('dashboard.noConversations')}</p>
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {recent.map((c) => {
                const name = c.contacts
                  ? contactDisplayName(c.contacts, c.contact_id ?? c.id, tr, c.visitor_network?.geo, locale)
                  : (c.visitor_name || tr('contacts.conversationUntitled'));
                const rawPreview = (c.last_message_preview || c.subject || '').trim();
                const preview = rawPreview && isPlaceholderSubject(rawPreview)
                  ? tr('contacts.conversationUntitled')
                  : (rawPreview || '—');
                return (
                  <li key={c.id}>
                    <Link
                      to={wsPath(`/inbox?c=${c.id}`)}
                      className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-muted/50"
                    >
                      <ContactAvatar
                        name={name}
                        email={c.contacts?.email}
                        avatarUrl={c.contacts?.avatar_url}
                        os={c.visitor_os ?? c.visitor_network?.device?.os}
                        device={c.visitor_device ?? c.visitor_network?.device?.device}
                        countryCode={c.visitor_country_code ?? c.visitor_network?.geo?.country_code}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <p dir="auto" className="truncate text-sm font-medium text-foreground">{name}</p>
                        <p dir="auto" className="truncate text-xs text-muted-foreground">
                          {preview}
                        </p>
                      </div>

                      <span
                        data-status={c.status || 'open'}
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${
                          c.status === 'open'
                            ? 'bg-indigo-500/10 text-indigo-600 ring-indigo-500/20 dark:text-indigo-300'
                            : c.status === 'pending'
                            ? 'bg-amber-500/10 text-amber-600 ring-amber-500/20 dark:text-amber-300'
                            : 'bg-emerald-500/10 text-emerald-600 ring-emerald-500/20 dark:text-emerald-300'
                        }`}
                      >
                        {tr(`inbox.${c.status || 'open'}`)}
                      </span>
                      <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:block">
                        {c.updated_at
                          ? new Date(c.updated_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                          : ''}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        )}

        {/* Team presence */}
        <div data-panel="list" className="magic-card spotlight">
          <div data-panel-header className="flex items-center justify-between border-b border-border/60 bg-gradient-to-r from-rose-500/[0.10] to-transparent px-5 py-3.5">
            <div className="flex items-center gap-3">
              <span data-panel-icon className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500 to-pink-500 text-white shadow-md shadow-rose-500/25">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <h2 className="text-sm font-semibold text-foreground">{tr('dashboard.teamStatus')}</h2>
            </div>
            <span data-panel-live data-count={figure(teamData, teamOnline)} className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              {shown(figure(teamData, teamOnline))} {tr('dashboard.liveNow')}
            </span>
          </div>
          {!teamData || !members ? (
            <ReadPending query={teamRead} skeleton={<IdentityListSkeleton rows={4} avatarClassName="h-8 w-8" rowClassName="px-5 py-2.5" />} />
          ) : team.length === 0 ? (
            <div data-panel-empty="team" className="px-5 py-10 text-center text-sm text-muted-foreground">{tr('dashboard.noTeam')}</div>
          ) : (
            <ul className="max-h-[280px] divide-y divide-border/60 overflow-y-auto">
              {team.slice(0, 8).map((m) => {
                const st = m.state || m.status || 'offline';
                const label = m.full_name || m.name || m.email || '—';
                const presence: 'online' | 'idle' | 'offline' =
                  st === 'online' ? 'online' : st === 'away' || st === 'idle' ? 'idle' : 'offline';
                const stLabel =
                  presence === 'online'
                    ? tr('dashboard.statusOnline')
                    : presence === 'idle'
                    ? tr(m.reason === 'manual_away' ? 'dashboard.statusAway' : 'dashboard.statusIdle')
                    : tr('dashboard.statusOffline');
                return (
                  <li key={m.user_id || label} className="flex items-center gap-3 px-5 py-2.5">
                    <OperatorAvatar src={m.avatar_url} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-foreground">{label}</p>
                      <p className="truncate text-[11px] text-muted-foreground">{stLabel}</p>
                    </div>
                  </li>
                );

              })}
            </ul>
          )}
        </div>
      </div>

      {/* The "Get started" checklist (GetStartedWizard) is off for now (owner,
          2026-11-28): none of its steps is tracked, and the trial days it
          counts are never granted. Put it back here once they are. */}
    </div>
  );
}
