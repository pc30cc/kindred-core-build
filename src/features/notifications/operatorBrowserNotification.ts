/**
 * Operator-side browser notifications.
 *
 * Settings → Notifications asked for the browser's permission and then never
 * used it: nothing in this app has ever constructed a `Notification`. An
 * operator granted it, closed the tab, missed a customer, and came back to a
 * settings page that said their notifications were on. The chime was the only
 * thing that ever fired, and a chime is no use to a tab in the background of
 * another window.
 *
 * So this is the other half. Same event as the chime —
 * `inbox:new-message`, dispatched by `useInboxListRealtime` — and the same
 * preferences, which are the operator's own row for THIS surface: the phone
 * keeps its own.
 *
 * Only while the tab is not being looked at. A banner over the very
 * conversation list that is already redrawing itself is noise, and every
 * messaging app in the world agrees.
 *
 * Mounted by the app shell (useOperatorInboxAlerts), not by the Inbox page:
 * an operator on the Visitors page or in Settings is still at their desk.
 */
import { useEffect, useRef } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { NotificationPrefs } from '@/lib/notifications-api';
import { conversationsApi } from '@/lib/conversations-api';
import { knownEdition } from '@/lib/edition';
import { INTL_BRAND } from '@/lib/internationalMode';
import { WEBYAR_BRAND } from '@/lib/webyarBrand';
import { currentBrandAssets } from '@/lib/brandAssets';
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';

/**
 * The platform's symbol the Super Admin uploaded (its 192 px PNG), else the
 * edition's own app icon (there was a shared /favicon-192.png, which never
 * existed).
 */
export function notificationIcon(): string {
  const uploaded = currentBrandAssets().icons?.png192;
  if (uploaded) return uploaded;
  return SHIPS_IRAN_KIT && knownEdition() !== 'international' ? WEBYAR_BRAND.pwa192 : INTL_BRAND.pwa192;
}

/** At most one banner per conversation per this long. */
const THROTTLE_MS = 4000;
/** Long enough to read at a glance; a lock-screen preview is not an essay. */
const PREVIEW_MAX = 140;

const lastShownAt = new Map<string, number>();

export interface IncomingMessageDetail {
  workspaceId?: string;
  conversation_id?: string;
  sender_type?: string;
  payload?: { text?: string; body?: string; sender_name?: string | null } | null;
}

/** Whether the operator is looking at this tab right now. */
export function isBeingWatched(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.visibilityState !== 'visible') return false;
  return document.hasFocus();
}

/**
 * Quiet hours, in the operator's own zone.
 *
 * The zone matters and used to be dropped: this page never sent one, so the
 * server evaluated a Tehran operator's 22:00–08:00 window in UTC and silenced
 * them from half past one in the morning. Here the browser's own clock is the
 * right one — it IS the operator's zone — so the comparison is local.
 */
export function isWithinQuietHours(
  prefs: Pick<NotificationPrefs, 'quiet_hours_enabled' | 'quiet_hours_start' | 'quiet_hours_end'>,
  now: Date = new Date(),
): boolean {
  if (!prefs.quiet_hours_enabled) return false;
  const start = parseHhMm(prefs.quiet_hours_start);
  const end = parseHhMm(prefs.quiet_hours_end);
  if (start == null || end == null || start === end) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  return start < end
    ? current >= start && current < end
    : current >= start || current < end; // wraps past midnight
}

function parseHhMm(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** What decides whether a conversation is the operators' to answer. */
export interface ConversationHolder {
  assigned_to?: string | null;
  ai_state?: string | null;
  is_spam?: boolean | null;
}

/**
 * Who a conversation belongs to, from whatever the list has already cached.
 *
 * The realtime event carries a conversation id and nothing about assignment,
 * and refetching the row to decide whether to draw a banner would be a
 * network round trip per message. The inbox list is already in the cache and
 * already carries the row. A list marked stale (nobody is showing it, and
 * something happened since) does not know any more who has it.
 *
 * `undefined` means "not in the cache" — a conversation this operator has
 * never had on screen. That is NOT the same as unassigned, so a scope that
 * would otherwise filter it out lets it through: the cost of one banner too
 * many is nothing beside the cost of a missed customer.
 */
export function holderFromCache(
  qc: QueryClient,
  workspaceId: string | undefined,
  conversationId: string,
): ConversationHolder | undefined {
  const lists = qc.getQueryCache().findAll({
    queryKey: workspaceId ? ['conversations', workspaceId] : ['conversations'],
  });
  for (const list of lists) {
    if (list.state.isInvalidated) continue;
    for (const row of flattenConversations(list.state.data)) {
      if (String(row.id) === conversationId) return row;
    }
  }
  return undefined;
}

/**
 * Who a conversation belongs to: the lists' cache first, then one read of the
 * conversation, kept for a while. Off the Inbox page no list is cached, and
 * "not known" let a colleague's every message through.
 * `undefined` only when it cannot be read at all.
 */
export async function resolveHolder(
  qc: QueryClient,
  workspaceId: string | undefined,
  conversationId: string,
): Promise<ConversationHolder | undefined> {
  const cached = holderFromCache(qc, workspaceId, conversationId);
  if (cached !== undefined) return cached;
  if (!workspaceId) return undefined;
  try {
    return await qc.fetchQuery({
      queryKey: holderQueryKey(workspaceId, conversationId),
      queryFn: async (): Promise<ConversationHolder> => {
        const conversation = (await conversationsApi.getConversation(workspaceId, conversationId))
          .conversation as ConversationHolder | null;
        return {
          assigned_to: conversation?.assigned_to ?? null,
          ai_state: conversation?.ai_state ?? null,
          is_spam: conversation?.is_spam ?? false,
        };
      },
      staleTime: 30_000,
    });
  } catch {
    return undefined;
  }
}

/** The one-conversation cache resolveHolder fills (realtime keeps it current). */
export function holderQueryKey(workspaceId: string, conversationId: string) {
  return ['conversation-holder', workspaceId, conversationId] as const;
}

/** The list endpoint is paged and has been reshaped before; be forgiving. */
function flattenConversations(value: unknown): Array<ConversationHolder & { id: string }> {
  if (!value) return [];
  if (Array.isArray(value)) return value as Array<ConversationHolder & { id: string }>;
  const obj = value as Record<string, unknown>;
  if (Array.isArray(obj.conversations)) {
    return obj.conversations as Array<ConversationHolder & { id: string }>;
  }
  if (Array.isArray(obj.pages)) {
    return (obj.pages as unknown[]).flatMap(flattenConversations);
  }
  return [];
}

/**
 * Whether a customer's message is worth a banner or the chime, given the
 * operator's scope and who has the conversation.
 *
 *   - mine: always (unless the operator turned everything off);
 *   - unassigned: on 'all' and on 'assigned' ("Assigned to me, and
 *     unassigned"): somebody has to pick it up;
 *   - a colleague's: theirs, as on the phone (services/push/recipients.ts),
 *     except for a supervisor who is watching every conversation
 *     (`othersVisible`: the Inbox's "All conversations") with 'all'.
 *
 * The browser has no mention information on this event, so 'mentions' is the
 * one scope it cannot honour by itself — and rather than guess, it shows
 * nothing under that setting and leaves mentions to the phone, which is told
 * by the server. 'none' is the operator saying so outright.
 */
export function passesScope(
  scope: NotificationPrefs['push_scope'],
  assignedTo: string | null | undefined,
  viewerId: string | undefined,
  othersVisible = false,
): boolean {
  if (scope === 'none' || scope === 'mentions') return false;
  if (assignedTo === undefined) return true; // unknown — never silently drop
  if (assignedTo === null) return true;
  if (viewerId && assignedTo === viewerId) return true;
  return scope === 'all' && othersVisible;
}

/**
 * passesScope, for a conversation that is anybody's to answer. Spam is in no
 * inbox, and a conversation the AI is answering while nobody holds it stays
 * in the AI's own queue: neither alerts the team, as on the phone
 * (services/push/dispatch.ts). When the AI hands one over, that is its own
 * alert (operatorHandoffAlert.ts).
 */
export function concernsOperator(
  scope: NotificationPrefs['push_scope'],
  holder: ConversationHolder | undefined,
  viewerId: string | undefined,
  othersVisible = false,
): boolean {
  if (holder?.is_spam) return false;
  if (holder?.ai_state === 'ai_managed' && !holder.assigned_to) return false;
  return passesScope(scope, holder && (holder.assigned_to ?? null), viewerId, othersVisible);
}

/** The text a banner carries, or nothing when previews are off. */
export function previewText(detail: IncomingMessageDetail, showPreview: boolean): string | null {
  if (!showPreview) return null;
  const raw = detail.payload?.text ?? detail.payload?.body ?? '';
  const text = String(raw).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX - 1)}…` : text;
}

/**
 * Mount once at the workspace shell, beside the chime.
 *
 * `title` and `fallbackBody` come from the caller so the copy is translated
 * by the app's own i18n rather than by a second table in here.
 */
export function useOperatorBrowserNotifications(options: {
  workspaceId: string | undefined;
  viewerId: string | undefined;
  title: string;
  fallbackBody: string;
  onOpenConversation?: (conversationId: string) => void;
  /** A supervisor watching "All conversations" (see passesScope). */
  othersVisible?: () => boolean;
}): void {
  const qc = useQueryClient();
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;

    const onIncoming = async (evt: Event) => {
      const detail = (evt as CustomEvent<IncomingMessageDetail>).detail;
      if (!detail) return;

      const { workspaceId, viewerId, title, fallbackBody, onOpenConversation, othersVisible } = latest.current;
      if (!workspaceId) return;
      if (detail.workspaceId && detail.workspaceId !== workspaceId) return;
      // Customer messages only — never an echo of the operator's own reply,
      // and never the AI answering on their behalf.
      if (detail.sender_type && detail.sender_type !== 'contact') return;

      if (Notification.permission !== 'granted') return;
      // The tab is open and being read. The list in front of them is already
      // updating; a banner on top of it is noise.
      if (isBeingWatched()) return;

      const cached = qc.getQueryData<{ prefs: NotificationPrefs }>(['notification-prefs']);
      const prefs = cached?.prefs;
      if (prefs) {
        if (prefs.disable_all) return;
        if (isWithinQuietHours(prefs)) return;
      }
      // The scope applies with or without the preferences read: a
      // colleague's conversation is theirs either way.
      const conversationId = detail.conversation_id ? String(detail.conversation_id) : '';
      const holder = conversationId
        ? await resolveHolder(qc, workspaceId, conversationId)
        : undefined;
      if (!concernsOperator(prefs?.push_scope ?? 'all', holder, viewerId, othersVisible?.() ?? false)) return;
      // Looked at again: the tab may have been brought forward meanwhile.
      if (isBeingWatched()) return;

      const key = detail.conversation_id ? String(detail.conversation_id) : 'workspace';
      const now = Date.now();
      const previous = lastShownAt.get(key) ?? 0;
      if (now - previous < THROTTLE_MS) return;
      lastShownAt.set(key, now);

      const body = previewText(detail, prefs?.push_preview !== false) ?? fallbackBody;

      try {
        const notification = new Notification(title, {
          body,
          // One banner per conversation: a customer sending three lines
          // replaces its own notification rather than stacking three.
          tag: `conversation-${key}`,
          renotify: false,
          icon: notificationIcon(),
          badge: notificationIcon(),
        } as NotificationOptions);

        notification.onclick = () => {
          try {
            window.focus();
            if (detail.conversation_id && onOpenConversation) {
              onOpenConversation(String(detail.conversation_id));
            }
          } catch {
            /* the tab may already be gone */
          } finally {
            notification.close();
          }
        };
      } catch {
        // Permission can be revoked between the check and the construction,
        // and some browsers throw rather than no-op. A missing banner is not
        // worth an unhandled rejection in the inbox.
      }
    };

    const listener = (evt: Event) => { void onIncoming(evt); };
    window.addEventListener('inbox:new-message', listener);
    return () => window.removeEventListener('inbox:new-message', listener);
  }, [qc]);
}
