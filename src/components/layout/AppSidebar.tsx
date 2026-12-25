import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useI18n } from '@/i18n';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Locale } from '@/i18n/config';
import { LOCALE_CONFIG } from '@/i18n/config';
import { usePanelLanguages } from '@/hooks/usePlatformRegion';
import {
  Inbox, Users, Eye, BookOpen, MessageSquare,
  Bot, Settings, Rocket, Search, Package, LayoutDashboard,
  LogOut, Shield, ChevronDown, UserPlus, Plus,
  Zap, ShieldAlert, ExternalLink, Bell, EyeOff,
  Clock, UserCog, HelpCircle, Sparkles,
  AlertCircle, Archive, Check, Ban, Lock, Minus,
  PhoneCall, Radar, BarChart3,
  PanelLeftClose, PanelLeftOpen,
  Plug, Mail,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/skeleton';
import { WorkspaceMark } from '@/components/ui/workspace-mark';
import { useAuth } from '@/features/auth/AuthContext';
import { useIsGlobalAdmin } from '@/hooks/useAdmin';
import { useBrandingContext } from '@/features/branding/BrandingContext';
import { useActiveWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { useProfile } from '@/hooks/useProfile';
import { useWorkspaceSite } from '@/hooks/useWorkspaceSite';
import { useState, useRef, useEffect } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { CreateWorkspaceDialog } from '@/features/workspace/CreateWorkspaceDialog';
import { useWorkspaceCapacity } from '@/features/workspace/useWorkspaceCapacity';
import { useQuery } from '@tanstack/react-query';
import { useBranding } from '@/hooks/useBranding';
import { useInboxCounts, useInboxUnread } from '@/hooks/useConversations';
import { useColleagues, useTeamNews } from '@/hooks/useTeamChat';
import { TeamNewsMark } from '@/components/layout/TeamNewsMark';
import { useWorkspaceSections } from '@/hooks/useWorkspaceSections';
import {
  aiQueueVisible,
  channelInboxVisible,
  colleaguesQueueVisible,
  needsHumanQueueVisible,
  teamChatPageVisible,
  teamNewsVisible,
} from '@/lib/planAccess';
import { PlanStatusBanner } from '@/components/layout/PlanStatusBanner';
import { navItemActive } from '@/components/layout/navActive';
import { artSubPath } from '@/themes/art/shell/layout';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { AI_ACCENT, type AiAccent } from '@/components/ai-agent/AiPageHeader';
import { pluginsApi } from '@/lib/plugins-api';
import { channelLabel, type ChannelKey } from '@/components/inbox/ChannelBadge';
import { useBridgeSettings } from '@/features/widget-bridge/hooks';

/** Colorful icon chip shared by every sidebar entry; `dot` marks news on a collapsed rail, `teamDot` the colleagues'. */
function NavChip({
  icon: Icon,
  accent,
  active,
  collapsed,
  dot = false,
  teamDot = false,
}: { icon: React.ElementType; accent: AiAccent; active: boolean; collapsed: boolean; dot?: boolean; teamDot?: boolean }) {
  const a = AI_ACCENT[accent];
  return (
    <span
      data-nav-chip
      data-active={active}
      className={cn(
        'relative flex shrink-0 items-center justify-center rounded-xl transition-all duration-300',
        collapsed ? 'h-10 w-10' : 'h-8 w-8',
        active
          ? cn('bg-gradient-to-br text-white shadow-glow', a.grad)
          : cn('bg-sidebar-accent/70 ring-1 ring-sidebar-border text-sidebar-muted-foreground group-hover:-translate-y-0.5 group-hover:ring-0 group-hover:bg-brand group-hover:text-white group-hover:shadow-glow'),
      )}
    >
      {active && <span aria-hidden data-shell-decor className={cn('absolute inset-0 -z-10 rounded-xl blur-md opacity-60', a.glow)} />}
      <Icon className={collapsed ? 'h-[19px] w-[19px]' : 'h-[17px] w-[17px]'} strokeWidth={2} />
      {dot && <span data-nav-dot aria-hidden className="absolute -top-0.5 -end-0.5 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-sidebar" />}
      {teamDot && <span data-team-news aria-hidden className="absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full bg-success ring-2 ring-sidebar" />}
    </span>
  );
}

function NavTip({ label, enabled, children }: { label: string; enabled: boolean; children: React.ReactElement }) {
  if (!enabled) return children;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="right" className="text-sm font-medium">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function AppSidebar({
  variant = 'rail',
  onNavigate,
}: {
  /** 'rail' = the permanent desktop nav column (default, unchanged behavior).
   *  'drawer' = full-width content for the mobile Sheet drawer: always
   *  expanded (no collapse toggle), no fixed rail width/height. */
  variant?: 'rail' | 'drawer';
  /** Drawer mode only — called once per navigation so the caller can close
   *  the Sheet. Not used in rail mode. */
  onNavigate?: () => void;
}) {
  const { t, dir } = useTranslation();
  const { locale, setLocale } = useI18n();
  // Keeps the UI language inside the panel's languages.
  usePanelLanguages();
  const location = useLocation();
  const navigate = useNavigate();
  const { signOut, user } = useAuth();
  const { data: isAdmin } = useIsGlobalAdmin();
  const { platformName } = useBrandingContext();
  const { workspace, workspaces } = useActiveWorkspace();
  const bridgeSettings = useBridgeSettings(workspace?.id, !!isAdmin && workspace?.owner_id === user?.id);
  const bridgeAvailable = !!isAdmin && workspace?.owner_id === user?.id && !!bridgeSettings.data && !bridgeSettings.error;
  const { data: profile } = useProfile();
  const wsPath = useWorkspacePath();
  const { data: branding } = useBranding(workspace?.id);
  // Every plan / role / platform rule for what this member sees:
  // src/lib/planAccess.ts via useWorkspaceSections. Until the plan snapshot
  // has resolved, plan-gated entries are NOT rendered — showing them first
  // and removing them a moment later is worse than waiting.
  const sections = useWorkspaceSections();
  // Asked for once the role is known: the Inbox is shown while it loads, but
  // staff without one get 403 from its routes.
  const inboxData = sections.roleKnown && sections.visible('inbox');
  const { data: inboxCounts } = useInboxCounts(inboxData ? workspace?.id : undefined);
  // Conversations with a visitor message nobody has read: a count after
  // Inbox, a dot on its chip when the rail is collapsed.
  const { data: inboxUnread } = useInboxUnread(inboxData ? workspace?.id : undefined);
  const unreadChats = inboxUnread?.conversations ?? 0;
  const teamNews = useTeamNews(teamNewsVisible(sections) ? workspace?.id : undefined);
  const inboxLabel = [
    unreadChats > 0 ? `${t('nav.inbox')} (${unreadChats} ${t('inbox.unread')})` : t('nav.inbox'),
    ...(teamNews ? [t('notifications.teamMessage')] : []),
  ].join(' · ');
  const { plan } = sections;
  const entsReady = sections.ready;
  // The queues inside the inbox follow the same rules as the inbox's own tabs.
  const automatedInboxVisible = aiQueueVisible(sections, inboxCounts?.automated ?? 0);
  const needsHumanVisible = needsHumanQueueVisible(plan);
  const colleaguesVisible = colleaguesQueueVisible(plan);
  // Staff have no Inbox, but keep the team chat: on a page of its own.
  const teamChatVisible = teamChatPageVisible(sections);
  const { data: teamChatDir } = useColleagues(teamChatVisible ? workspace?.id : undefined);
  const teamChatUnread = teamChatDir?.total_unread ?? 0;

  // Channel inboxes — one entry per inbox-capable plugin the workspace has
  // installed (Telegram, Bale, ...) and its plan allows. Catalog is an admin surface.
  const { data: pluginCatalog } = useQuery({
    queryKey: ['sidebar-plugin-channels', workspace?.id],
    enabled: !!workspace?.id && sections.isAdmin,
    staleTime: 60_000,
    queryFn: async () => (await pluginsApi.catalog(workspace!.id)).items || [],
  });
  const pluginChannels = (pluginCatalog || [])
    .filter((p) => channelInboxVisible(p, plan))
    .map((p) => ({ key: (p.slug || p.id).toLowerCase(), label: p.slug || p.id }));


  // Shown under the workspace's name and linked in its menu.
  const workspaceSite = useWorkspaceSite(workspace);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [createWsOpen, setCreateWsOpen] = useState(false);
  const [wsLimitNotice, setWsLimitNotice] = useState(false);
  const { data: wsCapacity, isLoading: wsCapacityLoading } = useWorkspaceCapacity(wsMenuOpen);
  const [collapsedPref, setCollapsedPref] = useState<boolean>(
    () => localStorage.getItem('sidebar_collapsed') === '1',
  );
  const toggleCollapsed = () => {
    setCollapsedPref((v) => {
      localStorage.setItem('sidebar_collapsed', v ? '0' : '1');
      return !v;
    });
  };

  // Settings is a dense two-pane workspace: collapse the nav rail while it is
  // open, then restore the user's own preference on leaving. The Inbox keeps
  // the sidebar exactly as the user left it (its sub-inboxes live there).
  // The SEO suite has its own two-column nav, so the main rail collapses there too.
  // Anchored on the workspace's own segment (/:slug/settings, /:slug/seo):
  // a section's inner settings page (/:slug/ai-agent/settings,
  // /:slug/call-center/settings) is one tab among its siblings and must not
  // fold the rail when the member moves between them.
  const onInbox = /^\/[^/]+\/(settings|seo)(\/|$)/.test(location.pathname);
  useEffect(() => {
    if (onInbox) setCollapsedPref(true);
    else setCollapsedPref(localStorage.getItem('sidebar_collapsed') === '1');
  }, [onInbox]);

  // Drawer variant (mobile Sheet) is always fully expanded -- there is no
  // narrow-rail state to collapse into, and the toggle button is hidden
  // below. Every existing `collapsed` reference in the JSX below reads this
  // derived value, so the rest of the component needs no further changes.
  const collapsed = variant === 'drawer' ? false : collapsedPref;

  // Drawer variant only: close the Sheet on every navigation. Effect (not a
  // per-Link onClick) so it works uniformly for the ~20 Link/button
  // destinations below without touching each one individually. The drawer
  // remounts this component fresh every time it opens (SheetContent doesn't
  // forceMount), so the effect's first run on that mount is NOT a
  // navigation — it must be skipped, or the drawer closes itself the
  // instant it opens.
  const drawerLocationKey = useRef<string | null>(null);
  useEffect(() => {
    if (variant !== 'drawer') return;
    const key = `${location.pathname}${location.search}`;
    if (drawerLocationKey.current === null) {
      drawerLocationKey.current = key;
      return;
    }
    if (drawerLocationKey.current !== key) {
      drawerLocationKey.current = key;
      onNavigate?.();
    }
  }, [variant, location.pathname, location.search, onNavigate]);

  const wsMenuRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  // Close menus on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wsMenuRef.current && !wsMenuRef.current.contains(e.target as Node)) {
        setWsMenuOpen(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    if (wsMenuOpen || userMenuOpen) document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [wsMenuOpen, userMenuOpen]);

  // Collapsible inbox sub-groups
  const [internalInboxOpen, setInternalInboxOpen] = useState(true);
  const [otherInboxesOpen, setOtherInboxesOpen] = useState(true);

  const sub = artSubPath(location.pathname, wsPath(''));
  const isActive = (subPath: string) => navItemActive(sub, subPath);

  // Operators (agents/viewers) never see AI assistant, widget or plugins.
  const isWsAdmin = sections.isAdmin;

  // A top-level menu whose section is not in the plan is not rendered at all
  // (no locked placeholder); the route behind it refuses too.
  const mainNav = [
    ...(sections.visible('aiAgent')
      ? [{ key: 'aiAgent', path: '/ai-agent', icon: Sparkles, accent: 'violet', locked: false } as const]
      : []),
    ...(sections.visible('callCenter')
      ? [{ key: 'callCenter', path: '/call-center', icon: PhoneCall, accent: 'emerald', locked: false } as const]
      : []),
    ...(sections.visible('visitors')
      ? [{ key: 'visitors', path: '/visitors', icon: Eye, accent: 'sky', locked: false } as const]
      : []),
    ...(sections.visible('contacts')
      ? [{ key: 'contacts', path: '/contacts', icon: Users, accent: 'amber', locked: false } as const]
      : []),
    ...(sections.visible('seo')
      ? [{ key: 'seo', path: '/seo', icon: Radar, accent: 'sky', locked: false } as const]
      : []),
    ...(sections.visible('webAnalytics')
      ? [{ key: 'webAnalytics', path: '/analytics', icon: BarChart3, accent: 'violet', locked: false } as const]
      : []),
    ...(sections.visible('emailInbox')
      ? [{ key: 'emailInbox', path: '/email', icon: Mail, accent: 'indigo', locked: false } as const]
      : []),
    // Knowledge Base and Team are CORE products — never plan-gated.
    { key: 'knowledgeBase', path: '/knowledge-base', icon: BookOpen, accent: 'cyan', locked: false },
    { key: 'team', path: '/team', icon: UserCog, accent: 'rose', locked: false },
  ] as const;

  const bottomNav = [
    { key: 'search', path: '#', icon: Search, accent: 'sky' },
    ...(sections.visible('widget')
      ? [{ key: 'widget', path: '/widget', icon: Package, accent: 'violet' } as const]
      : []),
    ...(sections.visible('plugins') ? [{ key: 'plugins', path: '/plugins', icon: Plug, accent: 'emerald' } as const] : []),
    { key: 'settings', path: isWsAdmin ? '/settings/general' : '/settings/profile', icon: Settings, accent: 'indigo' },
  ] as const;



  const userName = (user?.metadata?.full_name as string) || user?.email?.split('@')[0] || '';
  const userEmail = user?.email || '';
  const companyName = workspace?.name || profile?.company_name || platformName || 'Workspace';
  const workspaceIconUrl = (branding?.logo_url as string | null | undefined) || '';

  return (
    <>
    {/* The aside clips its content while its width moves; the rail's toggle,
        half outside its edge, stands beside it and over the page. */}
    <div className={variant === 'rail' ? 'relative z-20 shrink-0' : 'contents'}>
    <aside
      data-shell="sidebar"
      data-collapsed={collapsed}
      className={cn(
        'relative flex flex-col overflow-hidden bg-sidebar/80 backdrop-blur-xl',
        variant === 'drawer'
          ? 'h-full w-full'
          : 'h-screen h-dvh border-e border-sidebar-border transition-[width] duration-200',
        variant === 'rail' && (collapsed ? 'w-[68px]' : 'w-[220px]'),
      )}
    >
      <div aria-hidden data-shell-decor className="pointer-events-none absolute inset-0 -z-0 overflow-hidden">
        <div className="animate-aurora absolute -top-24 -start-16 h-56 w-56 rounded-full bg-brand-teal/15 blur-3xl" />
        <div className="animate-aurora absolute bottom-10 -end-20 h-56 w-56 rounded-full bg-brand-violet/15 blur-3xl" style={{ animationDelay: '-8s' }} />
      </div>
      {/* Plan status notice — trial countdown / free-plan upgrade prompt. */}
      {!collapsed && <PlanStatusBanner workspaceId={workspace?.id} />}

      {/* Workspace header with dropdown */}
      <div className="relative px-3 pt-3 pb-2" ref={wsMenuRef}>
        <button
          onClick={() =>
            collapsed ? toggleCollapsed() : setWsMenuOpen(!wsMenuOpen)
          }
          aria-label={collapsed ? `${companyName}: ${t('artShell.expandSidebar')}` : undefined}
          aria-expanded={collapsed ? undefined : wsMenuOpen}
          className={cn(
            'flex items-center gap-2.5 w-full rounded-lg px-2 py-2 transition-colors',
            'hover:bg-sidebar-accent/50',
          )}
        >
          <WorkspaceMark
            data-shell="workspace-mark"
            logoUrl={workspaceIconUrl}
            className="h-9 w-9 rounded-xl bg-brand text-primary-foreground shadow-glow"
          />
          {!collapsed && (
            <>
              <div className="min-w-0 text-start flex-1">
                <p className="text-sm font-semibold text-sidebar-foreground truncate">{companyName}</p>
                <p className="text-[11px] text-sidebar-muted-foreground truncate">{workspaceSite || workspace?.slug}</p>
              </div>
              <ChevronDown className={cn('h-3.5 w-3.5 text-sidebar-muted-foreground shrink-0 transition-transform', wsMenuOpen && 'rotate-180')} />
            </>
          )}
        </button>

        {/* Dropdown menu */}
        {wsMenuOpen && !collapsed && (
          <div className="absolute start-3 end-3 top-full mt-1 z-50 bg-popover border border-border rounded-xl shadow-xl py-2 animate-fade-in max-h-[60vh] overflow-y-auto">
            {/* Workspace list */}
            {workspaces.map(ws => {
              const isCurrentWs = workspace?.id === ws.id;
              return (
                <button
                  key={ws.id}
                  onClick={() => { navigate(`/${ws.slug}`); setWsMenuOpen(false); }}
                  className={cn(
                    'flex items-center gap-2.5 w-full px-3 py-2 text-sm rounded-md transition-colors',
                    isCurrentWs ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-accent'
                  )}
                >
                  <WorkspaceMark
                    logoUrl={ws.logo_url}
                    className="h-8 w-8 rounded-xl bg-gradient-to-br from-primary to-primary/70 text-primary-foreground ring-1 ring-primary/20"
                  />
                  <div className="min-w-0 flex-1 text-start">
                    <p className="text-[13px] font-medium truncate">{ws.name}</p>
                    <p className="text-[11px] text-muted-foreground truncate">{ws.slug}</p>
                  </div>
                  {isCurrentWs && <Check className="h-4 w-4 text-primary shrink-0" />}
                </button>
              );
            })}

            {isWsAdmin && (
            <div className="border-t border-border mt-1.5 pt-1.5">
              {wsLimitNotice ? (
                <div className="mx-1 my-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 space-y-2">
                  <div className="flex items-start gap-2">
                    <Lock className="h-3.5 w-3.5 text-destructive mt-0.5 shrink-0" />
                    <div className="text-start min-w-0">
                      <p className="text-[12px] font-semibold text-destructive">{t('workspaceCreate.limitTitle')}</p>
                      <p className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">
                        {t('workspaceCreate.limitDesc')
                          .replace('{limit}', wsCapacity?.limit == null ? t('workspaceCreate.unlimited') : String(wsCapacity.limit))
                          .replace('{used}', String(wsCapacity?.used ?? 0))}
                      </p>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      className="text-[11px] px-2 py-1 rounded-md hover:bg-accent text-muted-foreground"
                      onClick={() => setWsLimitNotice(false)}
                    >
                      {t('workspaceCreate.cancel')}
                    </button>
                    <button
                      className="text-[11px] px-2.5 py-1 rounded-md bg-primary text-primary-foreground hover:opacity-90"
                      onClick={() => { setWsLimitNotice(false); setWsMenuOpen(false); navigate(wsPath('/billing')); }}
                    >
                      {t('workspaceCreate.upgrade')}
                    </button>
                  </div>
                </div>
              ) : (
              <button
                disabled={wsCapacityLoading}
                onClick={() => {
                  if (wsCapacity && !wsCapacity.canCreate) { setWsLimitNotice(true); return; }
                  setWsMenuOpen(false);
                  setCreateWsOpen(true);
                }}
                className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-foreground hover:bg-accent rounded-md transition-colors"
              >
                <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                  <Plus className="h-3.5 w-3.5 text-primary" />
                </div>
                <div className="text-start">
                  <p className="text-[13px] font-medium">{t('workspaceCreate.menuAction')}</p>
                  {wsCapacity?.limit != null && (
                    <p className="text-[11px] text-muted-foreground tabular-nums">{wsCapacity.used} / {wsCapacity.limit}</p>
                  )}
                </div>
              </button>
              )}

              <RouterLink
                to={wsPath('/team')}
                className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-foreground hover:bg-accent rounded-md transition-colors"
                onClick={() => setWsMenuOpen(false)}
              >
                <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                  <UserPlus className="h-3.5 w-3.5 text-primary" />
                </div>
                <div className="text-start">
                  <p className="text-[13px] font-medium">{t('nav.inviteOperator') || 'Invite an operator'}</p>
                </div>
              </RouterLink>
            </div>
            )}

            {workspaceSite && (
              <div className="border-t border-border mt-1.5 pt-1.5">
                <a
                  href={`https://${workspaceSite}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground rounded-md transition-colors"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span className="text-[13px]" dir="ltr">{workspaceSite}</span>
                </a>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Get Started button */}
      <div className="px-3 mb-1">
        <NavTip label={t('nav.dashboard')} enabled={collapsed}>
        <Link
          to={wsPath('')}
          data-nav-item
          data-active={isActive('')}
          title={collapsed ? undefined : t('nav.dashboard')}
          aria-label={collapsed ? t('nav.dashboard') : undefined}
          className={cn(
            'flex items-center rounded-xl px-3 py-2 text-sm font-semibold transition-all',
            isActive('')
              ? 'nav-glow text-sidebar-foreground'
              : 'text-sidebar-foreground hover:bg-sidebar-accent/50',
            collapsed && 'justify-center px-0'
          )}
        >
          <div className="group flex items-center gap-2.5">
            <NavChip icon={LayoutDashboard} accent="indigo" active={isActive('')} collapsed={collapsed} />
            {!collapsed && <span>{t('nav.dashboard')}</span>}
          </div>
        </Link>
        </NavTip>
      </div>

      {/* Inbox section — the owner, admins and the chat team only (shared/chatRoles.ts). */}
      {sections.visible('inbox') && (
      <div className="px-3 mt-2">
        <NavTip label={inboxLabel} enabled={collapsed}>
        <Link
          to={wsPath('/inbox')}
          data-nav-item
          data-nav-key="inbox"
          data-tour="nav-inbox"
          data-active={isActive('/inbox')}
          title={collapsed ? undefined : t('nav.inbox')}
          aria-label={collapsed || unreadChats > 0 || teamNews ? inboxLabel : undefined}
          className={cn(
            'group flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium transition-all',
            isActive('/inbox')
              ? 'nav-glow text-sidebar-foreground font-semibold'
              : 'text-sidebar-foreground hover:bg-sidebar-accent/50',
            collapsed && 'justify-center px-0'
          )}
        >
          <NavChip icon={Inbox} accent="emerald" active={isActive('/inbox')} collapsed={collapsed} dot={collapsed && unreadChats > 0} teamDot={collapsed && teamNews} />
          {!collapsed && <span className="flex-1 whitespace-nowrap">{t('nav.inbox')}</span>}
          {!collapsed && teamNews && <TeamNewsMark label={t('notifications.teamMessage')} className="-mx-1.5" />}
          {!collapsed && unreadChats > 0 && (
            <span data-nav-count className="ms-auto bg-primary text-primary-foreground text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center tabular-nums">
              {unreadChats > 99 ? '99+' : unreadChats}
            </span>
          )}
        </Link>
        </NavTip>

        {isActive('/inbox') && !collapsed && (() => {
          const sp = new URLSearchParams(location.search);
          const q = sp.get('queue');
          const f = sp.get('filter');
          const st = sp.get('status');
          const ch = sp.get('channel');
          const itemCls = (on: boolean) => cn(
            'flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px] transition-colors',
            on
              ? 'nav-glow text-sidebar-foreground font-semibold'
              : 'text-sidebar-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
          );
          return (
          <div className="ms-5 mt-0.5 space-y-0.5 border-s border-sidebar-border ps-3">
            <Link to={wsPath('/inbox')} className={itemCls(location.pathname.endsWith('/inbox') && !q && !f && !ch && (!st || st === 'open'))}>
              <MessageSquare className="h-3.5 w-3.5 shrink-0" />
              <span>{t('inbox.open') || 'Open'}</span>
            </Link>

            {automatedInboxVisible && (
              <Link to={wsPath('/inbox?queue=automated')} className={itemCls(q === 'automated')}>
                <Bot className="h-3.5 w-3.5 shrink-0" />
                <span>{t('inbox.aiTab') || 'AI'}</span>
                {(inboxCounts?.automated ?? 0) > 0 && (
                  <span className="ms-auto bg-secondary text-foreground/70 text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center">
                    {inboxCounts!.automated}
                  </span>
                )}
              </Link>
            )}

            {needsHumanVisible && (
              <Link to={wsPath('/inbox?filter=needs_human')} className={itemCls(f === 'needs_human')}>
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{t('inbox.needsHuman') || 'Needs human'}</span>
                {(inboxCounts?.needs_human ?? 0) > 0 && (
                  <span className="ms-auto bg-destructive text-destructive-foreground text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center">
                    {inboxCounts!.needs_human}
                  </span>
                )}
              </Link>
            )}

            <Link to={wsPath('/inbox?status=pending')} className={itemCls(!q && !f && st === 'pending')}>
              <Clock className="h-3.5 w-3.5 shrink-0" />
              <span>{t('inbox.pending') || 'Pending'}</span>
            </Link>

            <Link to={wsPath('/inbox?status=resolved')} className={itemCls(!q && !f && st === 'resolved')}>
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>{t('inbox.resolved') || 'Resolved'}</span>
            </Link>

            <Link to={wsPath('/inbox?status=closed')} className={itemCls(!q && !f && st === 'closed')}>
              <Archive className="h-3.5 w-3.5 shrink-0" />
              <span>{t('inbox.closedBox') || 'Closed'}</span>
            </Link>


            <Link to={wsPath('/inbox?queue=spam')} className={itemCls(q === 'spam')}>
              <Ban className="h-3.5 w-3.5 shrink-0" />
              <span>{t('inbox.spamInbox') || 'Spam'}</span>
              {(inboxCounts?.spam ?? 0) > 0 && (
                <span className="ms-auto bg-secondary text-foreground/70 text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center">
                  {inboxCounts!.spam}
                </span>
              )}
            </Link>

            {/* Internal inbox — operator-to-operator threads. */}
            {colleaguesVisible && (
            <div className="pt-1.5">
              <button
                type="button"
                onClick={() => setInternalInboxOpen((v) => !v)}
                aria-expanded={internalInboxOpen}
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-sidebar-muted-foreground/70 transition-colors hover:text-sidebar-foreground"
              >
                {internalInboxOpen ? <Minus className="h-3 w-3 shrink-0" /> : <Plus className="h-3 w-3 shrink-0" />}
                <span className="truncate">{t('inbox.internalInbox') || 'Internal inbox'}</span>
              </button>
              {internalInboxOpen && (
                <Link to={wsPath('/inbox?filter=colleagues')} className={itemCls(f === 'colleagues')}>
                  <Users className="h-3.5 w-3.5 shrink-0" />
                  <span>{t('inbox.colleagues') || 'Colleagues'}</span>
                </Link>
              )}
            </div>
            )}

            {/* Other inboxes — one per installed inbox-capable channel plugin. */}
            {(pluginChannels.length > 0 || bridgeAvailable) && (
              <div className="pt-1.5">
                <button
                  type="button"
                  onClick={() => setOtherInboxesOpen((v) => !v)}
                  aria-expanded={otherInboxesOpen}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-sidebar-muted-foreground/70 transition-colors hover:text-sidebar-foreground"
                >
                  {otherInboxesOpen ? <Minus className="h-3 w-3 shrink-0" /> : <Plus className="h-3 w-3 shrink-0" />}
                  <span className="truncate">{t('inbox.otherInboxes') || 'Other inboxes'}</span>
                </button>
                {otherInboxesOpen && pluginChannels.map((c) => (
                  <Link
                    key={c.key}
                    to={wsPath(`/inbox?channel=${encodeURIComponent(c.key)}`)}
                    className={itemCls(ch === c.key)}
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{channelLabel(c.key as ChannelKey) || c.label}</span>
                  </Link>
                ))}
                {otherInboxesOpen && bridgeAvailable && <Link
                  to={wsPath('/inbox/widget-bridge')}
                  className={itemCls(location.pathname.endsWith('/inbox/widget-bridge'))}
                ><MessageSquare className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{t('widgetBridge.title')}</span></Link>}
              </div>
            )}
          </div>

          );
        })()}

      </div>
      )}

      {/* Team chat for a member without the Inbox (its Colleagues tab is everyone else's way in). */}
      {teamChatVisible && (
      <div className="px-3 mt-2">
        <NavTip label={t('nav.teamChat')} enabled={collapsed}>
        <Link
          to={wsPath('/team-chat')}
          data-nav-item
          data-nav-key="teamChat"
          data-tour="nav-teamChat"
          data-active={isActive('/team-chat')}
          title={collapsed ? undefined : t('nav.teamChat')}
          aria-label={collapsed ? t('nav.teamChat') : undefined}
          className={cn(
            'group flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium transition-all',
            isActive('/team-chat')
              ? 'nav-glow text-sidebar-foreground font-semibold'
              : 'text-sidebar-foreground hover:bg-sidebar-accent/50',
            collapsed && 'justify-center px-0'
          )}
        >
          <NavChip icon={Users} accent="emerald" active={isActive('/team-chat')} collapsed={collapsed} />
          {!collapsed && <span className="flex-1">{t('nav.teamChat')}</span>}
          {!collapsed && teamChatUnread > 0 && (
            <span className="ms-auto bg-primary text-primary-foreground text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center">
              {teamChatUnread > 99 ? '99+' : teamChatUnread}
            </span>
          )}
        </Link>
        </NavTip>
      </div>
      )}

      {/* Main navigation */}
      <nav className="flex-1 overflow-y-auto pt-3 px-3 space-y-0.5">
        {!entsReady ? (
          <div className="space-y-1.5 px-1 py-1" aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-2.5 px-2 py-1.5">
                <Skeleton className="h-5 w-5 rounded-md" />
                {!collapsed && <Skeleton className="h-3.5 flex-1 rounded" />}
              </div>
            ))}
          </div>
        ) : null}
        {mainNav.map(item => (
          <NavTip key={item.key} label={t(`nav.${item.key}` as TranslationKey)} enabled={collapsed}>
          <Link
            to={wsPath(item.path)}
            data-nav-item
            data-tour={`nav-${item.key}`}
            data-active={isActive(item.path)}
            title={collapsed ? undefined : t(`nav.${item.key}` as TranslationKey)}
            aria-label={collapsed ? t(`nav.${item.key}` as TranslationKey) : undefined}
            className={cn(
              'group flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium transition-all',
              isActive(item.path)
                ? 'nav-glow text-sidebar-foreground font-semibold'
                : 'text-sidebar-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
              collapsed && 'justify-center px-0'
            )}
          >
            <NavChip icon={item.icon} accent={item.accent} active={isActive(item.path)} collapsed={collapsed} />
            {!collapsed && <span className="flex-1">{t(`nav.${item.key}` as TranslationKey)}</span>}
            {item.locked && !collapsed && (
              <Lock className="h-3.5 w-3.5 shrink-0 opacity-60" aria-label="locked" />
            )}
          </Link>
          </NavTip>
        ))}
      </nav>

      {/* Bottom section */}
      <div className="px-3 pb-2 space-y-0.5">
        {bottomNav.map(item => {
          // Every settings page is Settings', whichever one the item opens.
          const active = isActive(item.key === 'settings' ? '/settings' : item.path);
          return (
          <NavTip key={item.key} label={t(`nav.${item.key}` as TranslationKey)} enabled={collapsed}>
          <Link
            to={item.path === '#' ? '#' : wsPath(item.path)}
            data-nav-item
            data-tour={`nav-${item.key}`}
            data-active={active}
            title={collapsed ? undefined : t(`nav.${item.key}` as TranslationKey)}
            aria-label={collapsed ? t(`nav.${item.key}` as TranslationKey) : undefined}
            onClick={item.key === 'search' ? (e) => {
              e.preventDefault();
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
            } : undefined}
            className={cn(
              'group flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium transition-all',
              active
                ? 'nav-glow text-sidebar-foreground font-semibold'
                : 'text-sidebar-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
              collapsed && 'justify-center px-0'
            )}
          >
            <NavChip icon={item.icon} accent={item.accent} active={active} collapsed={collapsed} />
            {!collapsed && <span>{t(`nav.${item.key}` as TranslationKey)}</span>}
          </Link>
          </NavTip>
          );
        })}

        {isAdmin && (
          <NavTip label="Super Admin" enabled={collapsed}>
          <Link
            to="/admin"
            data-nav-item
            title={collapsed ? undefined : 'Super Admin'}
            aria-label={collapsed ? 'Super Admin' : undefined}
            className={cn(
              'group flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium text-sidebar-primary hover:bg-sidebar-accent transition-all',
              collapsed && 'justify-center px-0'
            )}
          >
            <NavChip icon={Shield} accent="rose" active={false} collapsed={collapsed} />
            {!collapsed && <span>Super Admin</span>}
          </Link>
          </NavTip>
        )}
      </div>

    </aside>
    {/* Collapse toggle — centered on the sidebar divider line. Rail only:
        the drawer variant has no collapsed state to toggle into. */}
    {variant === 'rail' && (
      <button
        onClick={toggleCollapsed}
        data-shell="sidebar-toggle"
        aria-label={collapsed ? t('artShell.expandSidebar') : t('artShell.collapseSidebar')}
        aria-expanded={!collapsed}
        className="absolute top-1/2 end-0 z-30 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-sidebar-border bg-sidebar text-sidebar-muted-foreground shadow-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground ltr:translate-x-1/2 rtl:-translate-x-1/2"
      >
        {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
      </button>
    )}
    </div>
    <CreateWorkspaceDialog open={createWsOpen} onOpenChange={setCreateWsOpen} upgradeHref={wsPath('/billing')} />
    </>
  );
}
