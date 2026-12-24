/**
 * "A colleague wrote to you", in the web panel, on whatever page.
 *
 * Fed by the member's own realtime channel: TeamCallContext hears its
 * `team_message` (ids only) and passes it on as `team-chat:message`. Who
 * wrote is read from the colleague list, which the server answers without
 * the members hidden from this one (services/teamVisibility.ts): a sender it
 * does not name is told to nobody here.
 *
 * It rings the chime and shows the sender's name with "Open" (a browser
 * notification while the tab is not being looked at, as an assignment does,
 * operatorAssignmentAlert.ts), never the words of the message. Nothing for
 * the person's own messages, for the thread they are looking at, for a
 * message already read elsewhere, or for a colleague call's line (the call has
 * its own notices). A thread left open in a tab nobody looks at still rings.
 * The preferences decide as for an assignment: "disable all", quiet hours, the
 * team chat's switch and, for the sound, "play a sound".
 */
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/toast';
import { colleaguesQuery } from '@/hooks/useTeamChat';
import type { NotificationPrefs } from '@/lib/notifications-api';
import { assignmentAlertAllowed } from './operatorAssignmentAlert';
import { isBeingWatched, notificationIcon } from './operatorBrowserNotification';
import { chimeAllowedByPrefs, playOperatorChime } from './operatorMessageSound';

export const TEAM_MESSAGE_EVENT = 'team-chat:message';

export interface TeamMessageEventDetail {
  workspace_id?: string;
  message_id?: string;
  sender_id?: string;
  recipient_id?: string;
}

let openPeer: string | null = null;
/** The colleague whose thread this tab shows; null when none (TeamChatPanel.tsx). */
export function setOpenTeamThread(peerId: string | null): void {
  openPeer = peerId;
}

const isLookedAt = (peerId: string) => peerId === openPeer && isBeingWatched();

export function useTeamChatAlerts(options: {
  workspaceId: string | undefined;
  viewerId: string | undefined;
  body: string;
  fallbackName: string;
  openLabel: string;
  onOpenThread: (peerId: string) => void;
}): void {
  const qc = useQueryClient();
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const onMessage = async (evt: Event) => {
      const { workspace_id, sender_id: senderId, recipient_id: recipientId } = (evt as CustomEvent<TeamMessageEventDetail>).detail ?? {};
      const { workspaceId, viewerId } = latest.current;
      if (!workspaceId || !viewerId || workspace_id !== workspaceId) return;
      if (!senderId || senderId === viewerId || recipientId !== viewerId || isLookedAt(senderId)) return;
      const prefs = qc.getQueryData<{ prefs: NotificationPrefs }>(['notification-prefs'])?.prefs ?? null;
      if (!assignmentAlertAllowed(prefs, new Date(), 'push_team_chat')) return;

      // The same read the menu's mark is waiting for.
      const directory = await qc.fetchQuery(colleaguesQuery(workspaceId)).catch(() => null);
      const sender = directory?.colleagues.find((c) => c.user_id === senderId);
      if (!sender || !sender.unread || sender.last_message?.call || isLookedAt(senderId)) return;
      // Another workspace was opened meanwhile.
      if (latest.current.workspaceId !== workspaceId) return;

      if (chimeAllowedByPrefs(prefs)) playOperatorChime();
      const { body, fallbackName, openLabel, onOpenThread } = latest.current;
      const name = sender.full_name || sender.email || fallbackName;
      const open = () => onOpenThread(senderId);
      if (!isBeingWatched() && 'Notification' in window && Notification.permission === 'granted') {
        try {
          const n = new Notification(name, { body, tag: `team-${senderId}`, icon: notificationIcon(), badge: notificationIcon() } as NotificationOptions);
          n.onclick = () => {
            try { window.focus(); open(); } catch { /* tab gone */ } finally { n.close(); }
          };
          return;
        } catch {
          // Fall through to the toast: some browsers throw instead of no-op.
        }
      }
      // The open thread shows the message itself.
      if (senderId === openPeer) return;
      toast(name, { id: `team-${senderId}`, description: body, action: { label: openLabel, onClick: open }, duration: 10_000 });
    };
    const listener = (evt: Event) => { void onMessage(evt); };
    window.addEventListener(TEAM_MESSAGE_EVENT, listener);
    return () => window.removeEventListener(TEAM_MESSAGE_EVENT, listener);
  }, [qc]);
}
