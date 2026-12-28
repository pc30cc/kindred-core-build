/**
 * Inbox realtime subscription — provider-abstracted (Inbox-only).
 *
 * The hook delegates transport selection to `keepSubscribed()`, which asks
 * `resolveClientRealtimeProvider(workspaceId)` for one of:
 *   - CentrifugoClientProvider    (negotiated via /api/realtime/operator-connect)
 *   - SupabaseRealtimeClientProvider
 *   - PollingClientProvider       (graceful no-op; the open thread is then
 *                                  read again every NOT_LIVE_READ_MS)
 *
 * Stable contracts honored exactly as they exist in production:
 *   - channel:  ws:<workspace_id>:conv:<conversation_id>
 *   - envelope: { type: 'message' | 'typing' | 'seen', payload: { ... } }
 *
 * The thread's operator-only `event` envelopes (notes, status, tags,
 * assignee, timeline, AI suggestions, calls) come from the workspace inbox
 * channel `ws:<workspace_id>:inbox`, filtered to this conversation: the
 * server never publishes them on the conversation channel, which the
 * visitor's widget subscribes to (server/services/realtime/publish.ts,
 * WIDGET_EVENT_FIELDS). The few `event` kinds the widget acts on also reach
 * the conversation channel, cut down to the visitor's fields; they are taken
 * whole from the inbox channel, so the conversation channel's `event`
 * envelopes are ignored here.
 *
 * On `message` events we just invalidate React Query keys — no aggressive
 * local cache patching yet (that's a later phase).
 */

import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { NormalizedMessagePayload } from '@/realtime';
import { keepSubscribed } from '@/realtime/keepSubscribed';
import type { OperatorEventPayload } from '@/realtime/types';
import { rtDebug, rtWarn } from '@/realtime/debug';
import { invalidateThrottled } from '@/realtime/invalidationThrottle';
import { refreshConversations } from '@/hooks/inboxListCache';
import { threadTranslationKey } from '@/lib/translation-api';
import { TRANSLATION_SETTINGS_EVENT } from '../../shared/messageTranslation';
import { applyReactionsToThread, applySeenToThread } from '@/hooks/useConversations';

/**
 * The open thread's message list is small and latency-visible, so its burst
 * window is shorter than the lists' default: an isolated message still shows
 * at once, a burst lands within half a second.
 */
const MESSAGES_WINDOW_MS = 500;

/** How often the open thread is read while no push tells of a change. */
const NOT_LIVE_READ_MS = 15_000;

export interface InboxRealtimeOptions {
  workspaceId: string | undefined;
  conversationId: string | undefined;
  /** Called with the normalized message payload (envelope.payload). */
  onMessage?: (payload: NormalizedMessagePayload) => void;
  onTyping?: (payload: Record<string, unknown>) => void;
  /**
   * Phase 5 — operator-only events of this conversation (heard on the
   * workspace inbox channel). Polling/disabled adapters are no-ops; React
   * Query refetch keeps the UI fresh in that case.
   */
  onEvent?: (payload: OperatorEventPayload) => void;
  enabled?: boolean;
}

export function useInboxRealtime(opts: InboxRealtimeOptions) {
  const { workspaceId, conversationId, onMessage, onTyping, onEvent, enabled = true } = opts;
  const queryClient = useQueryClient();

  // Latest handlers in a ref so the subscription effect stays stable.
  const handlersRef = useRef({ onMessage, onTyping, onEvent });
  handlersRef.current = { onMessage, onTyping, onEvent };

  useEffect(() => {
    if (!enabled || !workspaceId || !conversationId) return;

    let threadWasDown = false;
    let threadConnecting = false;
    const channel = `ws:${workspaceId}:conv:${conversationId}`;
    const inboxChannel = `ws:${workspaceId}:inbox`;

    // Phase 5 — this conversation's operator-only events. Notes routes
    // publish ONLY note_added/_deleted (no duplicate timeline_event echo), so
    // we invalidate the notes cache for those kinds and the timeline cache
    // for everything else operator-side.
    const onOperatorEvent = (payload: OperatorEventPayload) => {
      const kind = (payload as { kind?: string })?.kind;
      rtDebug('inbox', 'event:event', { channel: inboxChannel, kind });
      if (kind === 'note_added' || kind === 'note_deleted') {
        invalidateThrottled(queryClient, ['conversation-notes', conversationId, workspaceId]);
        invalidateThrottled(queryClient, ['conversation-timeline', conversationId, workspaceId]);
      } else if (
        kind === 'conversation_updated' ||
        kind === 'conversation_resolved' ||
        kind === 'conversation_reopened' ||
        kind === 'timeline_event'
      ) {
        invalidateThrottled(queryClient, ['conversation-timeline', conversationId, workspaceId]);
        // Assignment transfers append an internal system message to the
        // thread — refresh the message list so it shows without reload.
        invalidateThrottled(queryClient, ['messages', conversationId], MESSAGES_WINDOW_MS);

      } else if (
        kind === 'ai_suggestion_created' ||
        kind === 'ai_suggestion_updated'
      ) {
        // Phase 2 — operator AI suggestion card refresh
        invalidateThrottled(queryClient, ['ai-agent', 'conv-suggestions', conversationId]);
      } else if (kind === TRANSLATION_SETTINGS_EVENT) {
        // Translation was turned on or off here, or the visitor's language chosen.
        invalidateThrottled(queryClient, threadTranslationKey(workspaceId, conversationId));
      } else if (kind === 'message_reactions') {
        // A reaction (the visitor's, or a teammate's): its counts are put on
        // the message held (an older page's too, which the refresh below
        // does not read again), and the thread re-reads its newest page,
        // where each message carries its reactions as this operator sees
        // them. The list shows none, so it stays as it is.
        applyReactionsToThread(queryClient, conversationId, payload as unknown as Record<string, unknown>);
        invalidateThrottled(queryClient, ['messages', conversationId], MESSAGES_WINDOW_MS);
      }
      handlersRef.current.onEvent?.(payload);
    };

    const leaveThread = keepSubscribed(workspaceId, channel, {
      onMessage: (payload) => {
        rtDebug('inbox', 'event:message', {
          channel,
          id: payload?.id,
          sender_type: payload?.sender_type,
        });
        // Default behavior: invalidate the message list so React Query
        // refetches and the Inbox renders the new row. Conservative —
        // no optimistic patching here.
        invalidateThrottled(queryClient, ['messages', conversationId], MESSAGES_WINDOW_MS);
        // The list re-reads just this conversation; coalesced with the
        // same message arriving on the workspace inbox channel.
        refreshConversations(queryClient, workspaceId, [conversationId]);
        handlersRef.current.onMessage?.(payload);
      },
      onTyping: (payload) => {
        rtDebug('inbox', 'event:typing', { channel });
        handlersRef.current.onTyping?.(payload);
      },
      onSeen: (payload) => {
        rtDebug('inbox', 'event:seen', { channel });
        // The server's ids and time, patched in; a news without them
        // (an older server) still re-reads the thread.
        if (!applySeenToThread(queryClient, conversationId, payload)) {
          invalidateThrottled(queryClient, ['messages', conversationId], MESSAGES_WINDOW_MS);
        }
      },
      // No onEvent: an `event` here is the visitor's copy of one the
      // inbox channel below delivers whole.
      onStatus: (status, info) => {
        if (status === 'error') {
          rtWarn('inbox', 'status=error', { channel, reason: info?.reason });
        } else {
          rtDebug('inbox', `status=${status}`, { channel });
        }
        // Messages sent while the socket was down are lost: after a
        // reconnect the open thread reads its newest page once (as the
        // lists do, useInboxListRealtime). So does a thread that
        // subscribed while the socket was down ('connecting' until the
        // socket is back): what its first read missed meanwhile.
        if (status === 'closed' || status === 'error') {
          threadWasDown = true;
        } else if (status === 'connecting') {
          threadConnecting = true;
        } else if (status === 'open') {
          const readAt = queryClient.getQueryState(['messages', conversationId])?.dataUpdatedAt ?? 0;
          const stale = threadConnecting && readAt > 0 && readAt < Date.now() - 1000;
          if (threadWasDown || stale) {
            invalidateThrottled(queryClient, ['messages', conversationId], MESSAGES_WINDOW_MS);
          }
          threadWasDown = false;
          threadConnecting = false;
        }
      },
    }, {
      whileNotLive: {
        everyMs: NOT_LIVE_READ_MS,
        read: () => {
          invalidateThrottled(queryClient, ['messages', conversationId], MESSAGES_WINDOW_MS);
          // Read only where the plan has translation (nobody asks for it otherwise).
          invalidateThrottled(queryClient, threadTranslationKey(workspaceId, conversationId));
        },
      },
    });
    const leaveInbox = keepSubscribed(workspaceId, inboxChannel, {
      onEvent: (payload) => {
        if (!payload || typeof payload !== 'object') return;
        if (payload.conversation_id !== conversationId) return;
        if (payload.workspace_id && payload.workspace_id !== workspaceId) return;
        onOperatorEvent(payload);
      },
    });

    return () => {
      leaveThread();
      leaveInbox();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, conversationId, enabled]);
}
