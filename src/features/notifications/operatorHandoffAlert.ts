/**
 * "The AI handed this conversation to your team", in the web panel.
 *
 * While the AI answers a conversation nobody holds, its messages ring for
 * nobody (concernsOperator), so its hand-over to people has to be heard on
 * its own, as on the phone (services/push/dispatch.ts notifyHandoff). The
 * server says it once per hand-over, after routing found nobody new to give
 * it to (chatRouting.ts, `reason: 'handoff_waiting'`); one that routing did
 * give to someone is the "assigned to you" alert.
 *
 * Like a visitor's message: the chime, and a browser notification while the
 * tab is not being looked at. The operator's preferences decide: "disable
 * all", quiet hours, the assignments switch, which conversations and, for
 * the sound, "play a sound".
 */
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { NotificationPrefs } from '@/lib/notifications-api';
import { assignmentAlertAllowed, type ConversationEventDetail } from './operatorAssignmentAlert';
import { concernsOperator, isBeingWatched, notificationIcon, resolveHolder } from './operatorBrowserNotification';
import { chimeAllowedByPrefs, playOperatorChime } from './operatorMessageSound';

export function useOperatorHandoffAlerts(options: {
  workspaceId: string | undefined;
  viewerId: string | undefined;
  title: string;
  body: string;
  onOpenConversation: (conversationId: string) => void;
}): void {
  const qc = useQueryClient();
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onEvent = async (evt: Event) => {
      const detail = (evt as CustomEvent<ConversationEventDetail>).detail;
      const { workspaceId, viewerId, title, body, onOpenConversation } = latest.current;
      const conversationId = detail?.payload?.conversation_id;
      if (!workspaceId || !conversationId || detail?.payload?.reason !== 'handoff_waiting') return;
      if (detail.workspaceId && detail.workspaceId !== workspaceId) return;

      const prefs = qc.getQueryData<{ prefs: NotificationPrefs }>(['notification-prefs'])?.prefs ?? null;
      if (!assignmentAlertAllowed(prefs)) return;
      // A colleague who already held it is told, and nobody else.
      const holder = await resolveHolder(qc, workspaceId, conversationId);
      // The event is newer than any list: the AI does not have it any more.
      const people = holder && { ...holder, ai_state: null };
      if (!concernsOperator(prefs?.push_scope ?? 'all', people, viewerId)) return;

      if (chimeAllowedByPrefs(prefs)) playOperatorChime();
      if (isBeingWatched() || !('Notification' in window) || Notification.permission !== 'granted') return;
      try {
        const n = new Notification(title, {
          body,
          tag: `conversation-${conversationId}`,
          icon: notificationIcon(),
          badge: notificationIcon(),
        } as NotificationOptions);
        n.onclick = () => {
          try { window.focus(); onOpenConversation(conversationId); } catch { /* tab gone */ } finally { n.close(); }
        };
      } catch {
        // Some browsers throw instead of no-op; the chime already rang.
      }
    };
    const listener = (evt: Event) => { void onEvent(evt); };
    window.addEventListener('inbox:conversation-event', listener);
    return () => window.removeEventListener('inbox:conversation-event', listener);
  }, [qc]);
}
