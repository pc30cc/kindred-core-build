/**
 * The operator's live Inbox, wherever they are in the panel.
 *
 * The workspace inbox subscription, the chime and the browser banner used to
 * be mounted by the Inbox page alone. An operator watching the Visitors page
 * or editing a canned reply in Settings is still "present" (the heartbeat
 * runs on every page, AppLayout), so routing hands them chats — and they
 * heard nothing, and the sidebar's counters stood still until the next focus.
 * The app shell mounts this once instead:
 *
 *   - useInboxListRealtime: the conversation lists and the sidebar's counters;
 *   - the chime and the banner for a visitor's message in a conversation that
 *     is this operator's to answer (concernsOperator);
 *   - the "assigned to you" alert, and the AI's hand-over to the team;
 *   - a colleague's message in the team chat (teamChatAlert.ts);
 *   - the Inbox's unread number in the tab title, "(3) …" (inboxTabTitle.ts);
 *   - the operator's notification preferences, read once, so all of them
 *     honour the settings without the Settings page having been opened.
 *
 * Only for members who have the Inbox (shared/chatRoles.ts): staff without
 * one are refused its channel and its routes.
 */
import { useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import { useAuth } from '@/features/auth/AuthContext';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { useInboxListRealtime } from '@/hooks/useInboxListRealtime';
import { useInboxUnread } from '@/hooks/useConversations';
import { fetchNotificationPrefs } from '@/lib/notifications-api';
import { canSeeAllConversations, readStoredInboxScope } from '@/lib/inboxAccess';
import { canUseInbox } from '../../../shared/chatRoles';
import { useOperatorMessageChime } from './operatorMessageSound';
import { useOperatorBrowserNotifications } from './operatorBrowserNotification';
import { useOperatorAssignmentAlerts } from './operatorAssignmentAlert';
import { useOperatorHandoffAlerts } from './operatorHandoffAlert';
import { useTeamChatAlerts } from './teamChatAlert';
import { useInboxTabTitle } from './inboxTabTitle';

export function useOperatorInboxAlerts(workspaceId: string | undefined): void {
  const { t, locale } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const wsPath = useWorkspacePath();
  const { data: role } = useWorkspaceRole(workspaceId);
  const ws = workspaceId && canUseInbox(role) ? workspaceId : undefined;

  // Same key and shape as Settings → Notifications, which shares the entry.
  useQuery({
    queryKey: ['notification-prefs'],
    queryFn: fetchNotificationPrefs,
    enabled: !!ws,
    staleTime: 5 * 60_000,
  });

  useInboxListRealtime(ws, user?.id);

  // The same entry as the sidebar's Inbox badge; staff ask for nothing.
  const { data: unread } = useInboxUnread(ws);
  useInboxTabTitle(ws ? unread?.conversations ?? 0 : 0, locale === 'fa');

  const roleRef = useRef(role);
  roleRef.current = role;
  // A supervisor who is watching "All conversations" hears colleagues' too.
  const othersVisible = useCallback(
    () => canSeeAllConversations(roleRef.current) && readStoredInboxScope() === 'all',
    [],
  );
  const openConversation = useCallback(
    (conversationId: string) => navigate(`${wsPath('/inbox')}?c=${encodeURIComponent(conversationId)}`),
    [navigate, wsPath],
  );

  useOperatorMessageChime(ws, { viewerId: user?.id, othersVisible });
  useOperatorBrowserNotifications({
    workspaceId: ws,
    viewerId: user?.id,
    title: t('notifications.browserTitle'),
    fallbackBody: t('notifications.browserFallback'),
    onOpenConversation: openConversation,
    othersVisible,
  });
  useOperatorAssignmentAlerts({
    workspaceId: ws,
    viewerId: user?.id,
    title: t('notifications.assignedTitle'),
    body: t('notifications.assignedBody'),
    openLabel: t('notifications.assignedOpen'),
    onOpenConversation: openConversation,
  });
  useTeamChatAlerts({
    workspaceId: ws,
    viewerId: user?.id,
    body: t('notifications.teamMessage'),
    fallbackName: t('inbox.unknownUser'),
    openLabel: t('notifications.assignedOpen'),
    onOpenThread: useCallback(
      (peerId: string) => navigate(`${wsPath('/inbox')}?filter=colleagues&peer=${encodeURIComponent(peerId)}`),
      [navigate, wsPath],
    ),
  });
  useOperatorHandoffAlerts({
    workspaceId: ws,
    viewerId: user?.id,
    title: t('notifications.handoffTitle'),
    body: t('notifications.handoffBody'),
    onOpenConversation: openConversation,
  });
}
