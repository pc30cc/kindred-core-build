/**
 * What the Art shell offers, and when: the header's pills, the "More" menu,
 * the phone drawer and the inbox's queue bar.
 *
 * Source of truth: src/components/layout/AppSidebar.tsx. Every entry here and
 * the rule that shows it (the plan section via useWorkspaceSections, the
 * workspace role, Super Admin, the inbox queue rules, the channel inboxes from
 * the plugin catalog) is the sidebar's, with the same paths and the same
 * `nav.<key>` labels, so switching the panel theme never changes what a member
 * can reach. Change a rule there, change it here.
 *
 * Only the order differs: a top bar shows as many pills as fit and folds the
 * rest into "More", so the entries are listed by how often they are used.
 */
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle, Archive, Ban, BarChart3, BookOpen, Bot, Check, Clock, Eye, Inbox,
  LayoutDashboard, Mail, MessageSquare, MessagesSquare, Package, PhoneCall, Plug, Radar,
  Settings, Sparkles, UserCog, Users,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useActiveWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { useIsGlobalAdmin } from '@/hooks/useAdmin';
import { useInboxCounts, useInboxTabCounts, useInboxUnread } from '@/hooks/useConversations';
import { useColleagues } from '@/hooks/useTeamChat';
import { useWorkspaceSections } from '@/hooks/useWorkspaceSections';
import type { AppSection } from '@/lib/planAccess';
import { aiQueueVisible, channelInboxVisible, colleaguesQueueVisible, needsHumanQueueVisible, teamChatPageVisible } from '@/lib/planAccess';
import { pluginsApi } from '@/lib/plugins-api';
import { channelLabel, type ChannelKey } from '@/components/inbox/ChannelBadge';
import { artSubPath } from './layout';

export interface ArtNavItem {
  key: string;
  label: string;
  /** Full path, already scoped to the workspace. */
  to: string;
  icon: LucideIcon;
  active: boolean;
  /** Shown as a count badge when above zero. */
  badge?: number;
}

export interface ArtQueueItem extends ArtNavItem {
  /** InboxPage's own tabs, status queues, the internal inbox, then the channel inboxes. */
  group: 'tabs' | 'status' | 'internal' | 'channel';
  tone?: 'urgent';
}

type Entry = { key: string; path: string; icon: LucideIcon; section?: AppSection };

/** Settings' Team & Departments page (and its old aliases), where `/team` leads owners. */
const TEAM_PAGE = /^\/settings\/(team-departments|team|departments)(\/|$)/;

// Top-level destinations by priority; a plan-gated one carries its section.
const PRIMARY: Entry[] = [
  { key: 'dashboard', path: '', icon: LayoutDashboard },
  // Role-gated: the owner, admins and the chat team (shared/chatRoles.ts).
  { key: 'inbox', path: '/inbox', icon: Inbox, section: 'inbox' },
  // A member without the Inbox: the team chat on its own page (teamChatPageVisible).
  { key: 'teamChat', path: '/team-chat', icon: Users },
  { key: 'contacts', path: '/contacts', icon: Users, section: 'contacts' },
  { key: 'visitors', path: '/visitors', icon: Eye, section: 'visitors' },
  { key: 'aiAgent', path: '/ai-agent', icon: Sparkles, section: 'aiAgent' },
  // Knowledge Base and Team are core products: never plan-gated.
  { key: 'knowledgeBase', path: '/knowledge-base', icon: BookOpen },
  { key: 'callCenter', path: '/call-center', icon: PhoneCall, section: 'callCenter' },
  { key: 'emailInbox', path: '/email', icon: Mail, section: 'emailInbox' },
  { key: 'seo', path: '/seo', icon: Radar, section: 'seo' },
  { key: 'webAnalytics', path: '/analytics', icon: BarChart3, section: 'webAnalytics' },
  { key: 'team', path: '/team', icon: UserCog },
];

// The sidebar's bottom group (its "search" entry is the header's search pill).
const UTILITY: Entry[] = [
  { key: 'widget', path: '/widget', icon: Package, section: 'widget' },
  { key: 'plugins', path: '/plugins', icon: Plug, section: 'plugins' },
];

export function useArtNav() {
  const { t } = useTranslation();
  const location = useLocation();
  const wsPath = useWorkspacePath();
  const { workspace } = useActiveWorkspace();
  const { data: isGlobalAdmin } = useIsGlobalAdmin();
  const sections = useWorkspaceSections();
  // The Inbox's data is asked for once the role is known and has an Inbox
  // (staff without one get 403 from its routes).
  const inboxData = sections.roleKnown && sections.visible('inbox');
  const { data: inboxCounts } = useInboxCounts(inboxData ? workspace?.id : undefined);
  // The Inbox pill's badge, as the classic sidebar's: conversations with a
  // visitor message nobody has read. Needs-human keeps its queue entry.
  const { data: inboxUnread } = useInboxUnread(inboxData ? workspace?.id : undefined);
  const { plan } = sections;

  // Same query (and cache entry) as the sidebar's channel inboxes.
  const { data: pluginCatalog } = useQuery({
    queryKey: ['sidebar-plugin-channels', workspace?.id],
    enabled: !!workspace?.id && sections.isAdmin,
    staleTime: 60_000,
    queryFn: async () => (await pluginsApi.catalog(workspace!.id)).items || [],
  });

  // Anchored on the path after the workspace slug, so `/ai-agent/settings`
  // or `/call-center/settings` never light up the header's Settings too.
  // Owners reach Team through `/team`, which lands on Settings' Team &
  // Departments page: that page belongs to the Team pill, not to Settings.
  const sub = artSubPath(location.pathname, wsPath(''));
  const onTeamPage = TEAM_PAGE.test(sub);
  const isActive = (subPath: string) => {
    if (subPath === '') return sub === '';
    if (subPath === '/team' && onTeamPage) return true;
    if (subPath === '/settings' && onTeamPage) return false;
    return sub === subPath || sub.startsWith(`${subPath}/`);
  };

  const label = (key: string) => t(`nav.${key}` as TranslationKey);
  const teamChatPage = teamChatPageVisible(sections);
  const { data: teamChatDir } = useColleagues(teamChatPage ? workspace?.id : undefined);
  // Until the plan snapshot is known a plan-gated entry is not offered at all.
  const offered = (entry: Entry) => (entry.key === 'teamChat' ? teamChatPage : !entry.section || sections.visible(entry.section));
  const toItem = (entry: Entry): ArtNavItem => ({
    key: entry.key,
    label: label(entry.key),
    to: wsPath(entry.path),
    icon: entry.icon,
    active: isActive(entry.path),
  });

  const needsHuman = inboxCounts?.needs_human ?? 0;
  const primary = PRIMARY.filter(offered).map((entry) =>
    entry.key === 'inbox' ? { ...toItem(entry), badge: inboxUnread?.conversations ?? 0 }
      : entry.key === 'teamChat' ? { ...toItem(entry), badge: teamChatDir?.total_unread ?? 0 }
        : toItem(entry),
  );

  const settingsPath = sections.isAdmin ? '/settings/general' : '/settings/profile';
  const settings: ArtNavItem = {
    key: 'settings',
    label: label('settings'),
    to: wsPath(settingsPath),
    icon: Settings,
    active: isActive('/settings'),
  };
  const utility = UTILITY.filter(offered).map(toItem);

  // The inbox's views, while the inbox is open. `queues`: the status
  // queues, the internal inbox and the channel inboxes; the top menu's
  // context bar shows these, and InboxPage puts its own tabs (open, AI,
  // colleagues) in the same bar (#topbar-page-slot), right beside them.
  // `inboxTabs`: those tabs of InboxPage's as views too, for the side menu,
  // which lists every view of the inbox in one place (and hides the slot).
  // Same queries and cache entries as InboxPage's tabs; asked for only on
  // the inbox.
  const onInbox = isActive('/inbox');
  const { data: tabCounts } = useInboxTabCounts(onInbox && inboxData ? workspace?.id : undefined);
  const { data: colleagueDir } = useColleagues(onInbox && colleaguesQueueVisible(plan) ? workspace?.id : undefined);
  const queues: ArtQueueItem[] = [];
  const inboxTabs: ArtQueueItem[] = [];
  if (onInbox) {
    const sp = new URLSearchParams(location.search);
    const q = sp.get('queue');
    const f = sp.get('filter');
    const st = sp.get('status');
    const ch = sp.get('channel');
    const queue = (
      key: string,
      search: string,
      text: string,
      icon: LucideIcon,
      active: boolean,
      extra: Partial<ArtQueueItem> = {},
    ): ArtQueueItem => ({
      key,
      label: text,
      to: wsPath(`/inbox${search}`),
      icon,
      active,
      group: 'status',
      ...extra,
    });

    const isAi = q === 'automated' && aiQueueVisible(sections, inboxCounts?.automated ?? 0);
    const isColleagues = f === 'colleagues' && colleaguesQueueVisible(plan);
    const extraFilter = f === 'needs_human' || f === 'assigned_to_me' || isColleagues;
    inboxTabs.push(queue('open', '', t('inbox.open') || 'Open', MessagesSquare,
      sub === '/inbox' && !ch && !isAi && q !== 'spam' && !extraFilter && (!st || st === 'open'), {
        badge: (tabCounts as Record<string, number> | undefined)?.open ?? 0,
        group: 'tabs',
      }));
    if (aiQueueVisible(sections, inboxCounts?.automated ?? 0)) {
      inboxTabs.push(queue('automated', '?queue=automated&status=all', t('inbox.aiTab') || 'AI', Bot, isAi, {
        badge: inboxCounts?.automated ?? 0,
        group: 'tabs',
      }));
    }
    if (colleaguesQueueVisible(plan)) {
      inboxTabs.push(queue('colleagues', '?filter=colleagues', t('inbox.colleagues') || 'Colleagues', Users, isColleagues, {
        badge: colleagueDir?.total_unread ?? 0,
        group: 'tabs',
      }));
    }

    if (needsHumanQueueVisible(plan)) {
      queues.push(queue('needs_human', '?filter=needs_human', t('inbox.needsHuman') || 'Needs human', AlertCircle, f === 'needs_human', {
        badge: needsHuman,
        tone: 'urgent',
      }));
    }
    queues.push(queue('pending', '?status=pending', t('inbox.pending') || 'Pending', Clock, !q && !f && st === 'pending'));
    queues.push(queue('resolved', '?status=resolved', t('inbox.resolved') || 'Resolved', Check, !q && !f && st === 'resolved'));
    queues.push(queue('closed', '?status=closed', t('inbox.closedBox') || 'Closed', Archive, !q && !f && st === 'closed'));
    queues.push(queue('spam', '?queue=spam', t('inbox.spamInbox') || 'Spam', Ban, q === 'spam', {
      badge: inboxCounts?.spam ?? 0,
    }));
    for (const p of pluginCatalog || []) {
      if (!channelInboxVisible(p, plan)) continue;
      const key = (p.slug || p.id).toLowerCase();
      queues.push(queue(`channel:${key}`, `?channel=${encodeURIComponent(key)}`,
        channelLabel(key as ChannelKey) || p.slug || p.id, MessageSquare, ch === key, { group: 'channel' }));
    }
  }

  return {
    /** False until the plan snapshot is known; gated entries wait for it. */
    ready: sections.ready,
    primary,
    utility,
    settings,
    /** Platform admins also get the way to Super Admin. */
    superAdmin: !!isGlobalAdmin,
    /** Workspace admins can create workspaces and invite operators. */
    isWorkspaceAdmin: sections.isAdmin,
    onInbox,
    queues,
    /** InboxPage's own tabs (open, AI, colleagues) as views, for the side menu. */
    inboxTabs,
  };
}

export type ArtNav = ReturnType<typeof useArtNav>;
