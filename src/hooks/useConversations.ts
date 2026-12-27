import { useCallback, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { keepPreviousForSame } from '@/lib/keepPreviousForSame';
import type { Conversation, ConversationMessage } from '@/types/models';
import type { TranslationView } from '../../shared/messageTranslation';
import type { MissingFile } from '../../shared/channels/missingFile';
import type { DeliveryFailureReason } from '../../shared/channels/deliveryFailure';
import type { ConversationTicket } from '../../shared/visitorTickets';
import { composerDraftsEpoch } from '@/lib/composerDrafts';
import { conversationsApi, type InboxUnread, type PostSendAction } from '@/lib/conversations-api';
import { dedupeById } from '@/realtime/dedupe';
import { THREAD_PAGE_SIZE, mergeNewestPage, mergeOlderPage, type ThreadCursor } from '@/lib/threadPages';
import { applyReactionToggle } from '../../shared/messageReactions';
import { refreshConversations } from '@/hooks/inboxListCache';
import {
  addVisitorNetwork,
  type VisitorNetworkProfile,
} from '@/hooks/useVisitorNetwork';

/**
 * Inbox queue selector.
 *   - undefined/'main'   → status-based default inbox (existing behavior)
 *   - 'automated'        → ai_state='ai_managed' AND status != 'closed' AND
 *                          assigned_to IS NULL (AI-managed queue)
 *   - 'spam'             → is_spam=true (operator-flagged conversations)
 *
 * Routing rules:
 *   • Spam is excluded from EVERY non-spam queue.
 *   • Main Inbox excludes ai_state='ai_managed' (those live in Automated)
 *     but INCLUDES needs_human + human_active because those are
 *     human-actionable threads. `needs_human` is NOT a separate queue —
 *     it is exposed as a Main Inbox filter chip / badge / count.
 *
 * Queue mode bypasses the `status` argument so the AI / Spam queues are not
 * accidentally narrowed by the operator's open/pending/resolved chip.
 */
export type InboxQueue = 'main' | 'automated' | 'spam';

export interface InboxExtraFilter {
  /** Restrict Main Inbox to ai_state='needs_human'. */
  needsHuman?: boolean;
  /** Restrict Main Inbox to conversations assigned to this user id. */
  assignedToMe?: string | null;
  /**
   * Assignment scope. 'mine' (default) hides conversations assigned to other
   * operators — a transferred thread leaves the sender's Inbox. 'all' is the
   * full-workspace view and only privileged roles get it server-side.
   */
  scope?: 'mine' | 'all';
}

export type InboxListRow = Conversation & {
  contacts: {
    name: string | null;
    email: string | null;
    /** With the server that sends it (searched, not shown). */
    phone?: string | null;
    avatar_url: string | null;
    visitor_code: string | null;
    metadata: Record<string, unknown> | null;
    /**
     * Over the plan's contact limit (phase 4, D4): the server sent it
     * redacted. The chat stays usable; the contact's details and its
     * page are not offered.
     */
    locked?: boolean;
  } | null;
  /**
   * Older than the plan's chat retention (phase 4): listed without its
   * content; it cannot be opened, answered or changed. A message from
   * the visitor reopens it.
   */
  locked_by_retention?: boolean;
  /** The plan's data_retention_days, on a locked row. */
  retention_days?: number | null;
  last_visitor_message?: { body: string; created_at: string; seen_at: string | null } | null;
  last_message?: {
    body: string;
    created_at: string;
    sender_type: string;
    /** The customer's files that did not come: the row says so when the message is nothing else. */
    missing_files?: MissingFile[] | null;
    /** Why this reply did not reach the customer. */
    delivery_failure?: DeliveryFailureReason | null;
  } | null;
  unread_count?: number;
  /** The visitor's ticket this conversation is; absent for every other one, and on a locked row. */
  ticket?: ConversationTicket | null;
  visitor_os?: string | null;
  visitor_device?: string | null;
  visitor_country_code?: string | null;
  visitor_country_name?: string | null;
  visitor_network?: VisitorNetworkProfile | null;
};

/** Where the list's next page starts, as GET /api/conversations gave it (null: the end). */
export type InboxListCursor = { before: string; before_id: string };

interface InboxListArgs {
  workspaceId: string;
  queue: InboxQueue;
  status?: string;
  needsHuman: boolean;
  assignedToMe: string | null;
  scope: 'mine' | 'all';
}

/** One page of the list with its visitors' network profiles, newest activity first. */
async function readListPage(a: InboxListArgs, before: InboxListCursor | null): Promise<{ rows: InboxListRow[]; older: InboxListCursor | null }> {
  // List + queue filtering + message enrichment (last message, last visitor
  // message, unread count) + the "unanswered AI-intro thread" exclusion are
  // all computed server-side: GET /api/conversations in
  // server/routes/conversations.ts.
  const page = await conversationsApi.list({
    workspace_id: a.workspaceId,
    queue: a.queue,
    status: a.status,
    needsHuman: a.needsHuman,
    assignedToMe: a.assignedToMe,
    scope: a.scope,
    ...(before ? { before } : {}),
  });
  const convos = page.conversations as InboxListRow[];

  // Enrich with the visitor's network profile (geo + IP + device).
  //
  // This goes through the canonical server resolver
  // (services/visitors/networkProfile.ts) in ONE batched request — the
  // browser no longer reads `visitor_sessions` directly, so the IP
  // privacy / entitlement decision is never made client-side, and Inbox
  // can't disagree with Visitors or the Call Center.
  //
  // The server keys each conversation off its OWN `visitor_session_id`
  // (the contact's newest session is only a legacy fallback), so a
  // returning visitor no longer makes older threads show the newest
  // visit's country.
  await addVisitorNetwork(a.workspaceId, convos);

  // An older server sends no `older`: what it answers is the list.
  return { rows: convos, older: page.older ?? null };
}

/** The pages held: how many were read, and where the next one starts. */
interface InboxListPages { pages: number; older: InboxListCursor | null }

/** Next to the list ('conversations' entries hold its rows, a flat array). */
export const inboxListPagesKey = (listKey: readonly unknown[]) => ['conversations-pages', ...listKey.slice(1)];

/**
 * A further page after the rows held, one row per id: the page's copy is the
 * newer read. Newest activity first, as the server orders the list (a row a
 * push added past the end of the pages held keeps its place).
 */
export function appendListPage<T extends { id: string; updated_at?: string | null }>(held: T[], page: T[]): T[] {
  const inPage = new Set(page.map((r) => r.id));
  const at = new Map<string, number>();
  const rows = [...held.filter((r) => !inPage.has(r.id)), ...page];
  for (const r of rows) at.set(r.id, Date.parse(String(r.updated_at ?? '')) || 0);
  return rows.sort((x, y) => at.get(y.id)! - at.get(x.id)!);
}

/**
 * The Inbox list. The server answers it a page at a time (its cap on one
 * read, 1000 rows): `loadOlder()` adds the next page while `hasOlder`, and
 * every later read of the list reads as many pages as were loaded, so a
 * refetch never takes them away again.
 */
export function useConversations(
  workspaceId: string | undefined,
  status?: string,
  queue: InboxQueue = 'main',
  extra: InboxExtraFilter = {},
) {
  const qc = useQueryClient();
  const needsHuman = !!extra.needsHuman;
  const assignedToMe = extra.assignedToMe || null;
  const scope = extra.scope ?? 'mine';
  const queryKey = ['conversations', workspaceId, queue, status, needsHuman, assignedToMe, scope];
  const pagesKey = inboxListPagesKey(queryKey);
  const args: InboxListArgs = { workspaceId: workspaceId!, queue, status, needsHuman, assignedToMe, scope };
  const { data, isLoading, isPending, isPlaceholderData, isFetching, isError, error, refetch } = useQuery({
    queryKey,
    // Tab switching must feel instant: keep showing the previous tab's rows
    // while the new one loads instead of flashing the skeleton, and treat
    // recently fetched data as fresh so going back to a tab is free. Never
    // another workspace's rows, though: a workspace switch starts empty.
    placeholderData: keepPreviousForSame(queryKey, 2),
    staleTime: 15_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const asked = qc.getQueryData<InboxListPages>(pagesKey);
      let { rows, older } = await readListPage(args, null);
      let pages = 1;
      while (older && pages < (asked?.pages ?? 1)) {
        const next = await readListPage(args, older);
        rows = appendListPage(rows, next.rows);
        older = next.older;
        pages += 1;
      }
      // A page added meanwhile (loadOlder below) stopped this read: its rows
      // are dropped, and so is what it says about the pages.
      if (qc.getQueryData<InboxListPages>(pagesKey) === asked) qc.setQueryData<InboxListPages>(pagesKey, { pages, older });
      return rows;
    },
    enabled: !!workspaceId,
  });
  // Observed, so it lives as long as the list does.
  const { data: held } = useQuery<InboxListPages | null>({
    queryKey: pagesKey,
    queryFn: () => qc.getQueryData<InboxListPages>(pagesKey) ?? null,
    enabled: false,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  });
  // Per list: a page still loading for the tab left behind never blocks this one.
  const listId = JSON.stringify(queryKey);
  const [loadingFor, setLoadingFor] = useState<string | null>(null);
  const busy = useRef(new Set<string>());
  const loadOlder = async (): Promise<void> => {
    if (!workspaceId || busy.current.has(listId)) return;
    busy.current.add(listId);
    setLoadingFor(listId);
    try {
      // A page can hold nothing this list shows (the server leaves some rows
      // out after reading them): it is read past, a few pages at most.
      for (let hop = 0; hop < 5; hop++) {
        const from = qc.getQueryData<InboxListPages>(pagesKey);
        if (!from?.older) return;
        const page = await readListPage(args, from.older);
        // A refresh still out was asked for the pages held before this one
        // and would take it away: it is stopped, and asked again after.
        const refreshing = qc.isFetching({ queryKey, exact: true }) > 0;
        if (refreshing) await qc.cancelQueries({ queryKey, exact: true });
        const now = qc.getQueryData<InboxListPages>(pagesKey);
        // The list was read again meanwhile and ends elsewhere now: this page
        // no longer follows it, the one after its new end is read instead.
        const follows = now?.older?.before === from.older.before && now?.older?.before_id === from.older.before_id;
        if (follows) {
          qc.setQueryData<InboxListRow[]>(queryKey, (rows) => appendListPage(rows ?? [], page.rows));
          qc.setQueryData<InboxListPages>(pagesKey, { pages: now.pages + 1, older: page.older });
        }
        if (refreshing) void qc.invalidateQueries({ queryKey, exact: true });
        if (follows && page.rows.length > 0) return;
      }
    } catch (err) {
      console.warn('[conversations] further page failed', err);
    } finally {
      busy.current.delete(listId);
      setLoadingFor((now) => (now === listId ? null : now));
    }
  };
  return {
    data, isLoading, isPending, isPlaceholderData, isFetching, isError, error, refetch,
    // Only next to its own rows, not under another tab's still on screen.
    hasOlder: !!held?.older && !!data && !isPlaceholderData, loadingOlder: loadingFor === listId, loadOlder,
  };
}

/**
 * Sidebar inbox counters — single hook, four small head-only queries.
 *
 * Counts are scoped to the workspace and align with the queue model:
 *   - main:        is_spam=false AND (ai_state IS NULL OR ai_state != 'ai_managed')
 *                  AND status != 'closed'
 *   - automated:   is_spam=false AND ai_state='ai_managed' AND status != 'closed'
 *   - needs_human: is_spam=false AND ai_state='needs_human' AND status != 'closed'
 *   - spam:        is_spam=true
 */
export function useInboxCounts(workspaceId: string | undefined, scope: 'mine' | 'all' = 'mine') {
  return useQuery({
    queryKey: ['inbox-counts', workspaceId, scope],
    enabled: !!workspaceId,
    staleTime: 15_000,
    queryFn: () => conversationsApi.getInboxCounts(workspaceId!, scope),
  });
}

/**
 * Per-tab counters for the Main Inbox status tabs.
 *
 * All tabs get their number up-front (no more "count appears only after you
 * click the tab"). Implemented as parallel HEAD count queries — the server
 * does the counting, no conversation rows travel over the wire.
 *
 * Scope matches `useConversations(queue='main')`: spam excluded, AI-managed
 * threads excluded.
 */
export function useInboxTabCounts(workspaceId: string | undefined, scope: 'mine' | 'all' = 'mine') {
  const queryKey = ['inbox-tab-counts', workspaceId, scope];
  return useQuery({
    queryKey,
    enabled: !!workspaceId,
    staleTime: 15_000,
    gcTime: 5 * 60_000,
    placeholderData: keepPreviousForSame(queryKey, 2),
    refetchOnWindowFocus: false,
    queryFn: () => conversationsApi.getInboxTabCounts(workspaceId!, scope),
  });
}

/**
 * The Inbox's unread number (owner request of 2026-10-23): this operator's
 * open conversations, nobody's or theirs, with a visitor message nobody has
 * read (GET /api/conversations/unread). The badge on Inbox in the sidebar,
 * the Art shell and the bottom bar, and the tab title's "(n)", all share this
 * entry. No poll: realtime refreshes it (useInboxListRealtime), and reading a
 * chat drops it at once (dropInboxUnread).
 */
export function useInboxUnread(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ['inbox-unread', workspaceId],
    enabled: !!workspaceId,
    staleTime: 15_000,
    queryFn: () => conversationsApi.getInboxUnread(workspaceId!),
  });
}

/**
 * A conversation was read (by this operator, or by a colleague: the
 * `conversation_seen` event): it leaves every cached unread number at once,
 * and its rows in the cached lists show no unread count, without waiting for
 * a refetch. A number past the ids it names (100) is left to its refetch.
 */
export function dropInboxUnread(qc: QueryClient, conversationId: string): void {
  for (const [key, data] of qc.getQueriesData<InboxUnread>({ queryKey: ['inbox-unread'] })) {
    if (!data || !Array.isArray(data.ids) || !data.ids.includes(conversationId)) continue;
    qc.setQueryData<InboxUnread>(key, {
      conversations: Math.max(0, (data.conversations || 0) - 1),
      ids: data.ids.filter((id) => id !== conversationId),
    });
  }
  type Row = { id?: string; unread_count?: number };
  for (const [key, rows] of qc.getQueriesData<Row[]>({ queryKey: ['conversations'] })) {
    if (!Array.isArray(rows)) continue;
    const idx = rows.findIndex((r) => r?.id === conversationId);
    if (idx < 0 || !rows[idx].unread_count) continue;
    const patched = rows.slice();
    patched[idx] = { ...rows[idx], unread_count: 0 };
    qc.setQueryData(key, patched);
  }
}

/**
 * Public-safe attachment shape mirrored from the server's message
 * enrichment. Provider URLs never reach the client — the Inbox streams
 * files through the operator proxy:
 *   GET /api/conversation-attachments/:id/file  (session auth + membership)
 */
export interface MessageAttachment {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'image' | 'audio' | 'video' | 'file';
}
/**
 * One emoji of a message's reactions, as GET /api/conversations/:id/messages
 * gives it to this operator: `mine` is their own, `visitor` the visitor's
 * (shared/messageReactions.ts). Never who else.
 */
export type MessageReaction = { emoji: string; count: number; mine: boolean; visitor: boolean };

export type ConversationMessageWithAttachment = ConversationMessage & {
  /** When the operator side read a visitor's message (null: not yet). */
  seen_at?: string | null;
  attachment?: MessageAttachment | null;
  attachments?: MessageAttachment[] | null;
  /** The customer's files that did not come (never among `attachments`). */
  missing_files?: MissingFile[] | null;
  sender_name?: string | null;
  sender_avatar?: string | null;
  /** Present only when the message has reactions. */
  reactions?: MessageReaction[];
  /** A visitor's message this operator may react to (the visitor sees reactions). */
  can_react?: boolean;
  /** In a translated conversation: a visitor's message in the reader's language, or what an operator wrote of a translated reply. */
  translation?: TranslationView | null;
};


type ThreadMessage = ConversationMessageWithAttachment & { id: string; created_at: string };

/** Where the page before the thread's loaded run starts (null: the thread's start). */
export const threadOlderKey = (conversationId: string | undefined) => ['messages-older', conversationId] as const;
/** Whether the conversation's channel is disconnected, as the thread's last read said. */
const threadChannelOffKey = (conversationId: string | undefined) => ['messages-channel-off', conversationId] as const;
/** Whether translation is on in it (null: the server could not read that), as the thread's last read said. */
const threadTranslatedKey = (conversationId: string | undefined) => ['messages-translated', conversationId] as const;

const sameCursor = (a: ThreadCursor | null | undefined, b: ThreadCursor | null | undefined) =>
  (a?.before ?? null) === (b?.before ?? null) && (a?.before_id ?? null) === (b?.before_id ?? null);

/**
 * The open thread, page by page (src/lib/threadPages.ts). The cache value of
 * ['messages', id] stays the flat list in thread order; ['messages-older', id]
 * holds where the page before it starts.
 *
 *   · Every read of the query (first open, a realtime message, a reaction, a
 *     focus) reads the newest THREAD_PAGE_SIZE messages and merges them into
 *     the run held, so the older pages loaded are kept and the newest range
 *     is the server's (edits, deletions, reactions). The merge runs in the
 *     queryFn, so every refetch path keeps them.
 *   · `loadOlder()` reads the page before the run and puts it first; a page
 *     with nothing visible (hidden menu taps) is read past.
 * Attachments, senders and reactions come with each page from the server
 * (GET /api/conversations/:id/messages).
 */
export function useConversationMessages(conversationId: string | undefined) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['messages', conversationId],
    queryFn: async ({ signal }) => {
      const page = await conversationsApi.getMessages(conversationId!, { limit: THREAD_PAGE_SIZE, signal });
      // A page can hold nothing visible (Telegram menu taps the server hides)
      // while earlier messages exist: read past it, a few pages at most, so a
      // thread never opens empty. The pages read form one run with `older`.
      for (let hop = 0; hop < 4 && page.messages.length === 0 && page.older; hop++) {
        const before = await conversationsApi.getMessages(conversationId!, { limit: THREAD_PAGE_SIZE, before: page.older, signal });
        page.messages = before.messages;
        page.older = before.older;
      }
      // The run held NOW (an older page may have landed while this read was out).
      const held = qc.getQueryData<ThreadMessage[]>(['messages', conversationId]);
      const heldOlder = qc.getQueryData<ThreadCursor | null>(threadOlderKey(conversationId));
      const merged = mergeNewestPage<ThreadMessage>(
        held && heldOlder !== undefined ? { rows: held, older: heldOlder } : null,
        { rows: page.messages as ThreadMessage[], older: page.older },
      );
      qc.setQueryData(threadOlderKey(conversationId), merged.older);
      qc.setQueryData(threadChannelOffKey(conversationId), page.channel_disconnected === true);
      qc.setQueryData(threadTranslatedKey(conversationId), page.translation_on === undefined ? false : page.translation_on);
      return merged.rows as ConversationMessageWithAttachment[];
    },
    select: (rows) => dedupeById(rows as ThreadMessage[]),
    enabled: !!conversationId,
  });
  // Observed, so the cursor lives as long as the thread does.
  const { data: older } = useQuery<ThreadCursor | null>({
    queryKey: threadOlderKey(conversationId),
    queryFn: () => qc.getQueryData<ThreadCursor | null>(threadOlderKey(conversationId)) ?? null,
    enabled: false,
    staleTime: Infinity,
  });
  const { data: channelOff } = useQuery<boolean>({
    queryKey: threadChannelOffKey(conversationId),
    queryFn: () => qc.getQueryData<boolean>(threadChannelOffKey(conversationId)) ?? false,
    enabled: false,
    staleTime: Infinity,
  });
  const { data: translated } = useQuery<boolean | null>({
    queryKey: threadTranslatedKey(conversationId),
    queryFn: () => qc.getQueryData<boolean | null>(threadTranslatedKey(conversationId)) ?? false,
    enabled: false,
    staleTime: Infinity,
  });
  // Per conversation: a page still loading for the thread left behind
  // never blocks the one opened now.
  const [loadingFor, setLoadingFor] = useState<string | null>(null);
  const busy = useRef(new Set<string>());
  /** `beforeApply` runs right before the page is written (e.g. to keep the scroll position). */
  const loadOlder = useCallback(async (beforeApply?: () => void): Promise<boolean> => {
    const cid = conversationId;
    if (!cid || busy.current.has(cid)) return false;
    busy.current.add(cid);
    setLoadingFor(cid);
    try {
      for (let hop = 0; hop < 5; hop++) {
        const cursor = qc.getQueryData<ThreadCursor | null>(threadOlderKey(cid));
        if (!cursor) return false;
        const page = await conversationsApi.getMessages(cid, { limit: THREAD_PAGE_SIZE, before: cursor });
        // A refresh of the newest page still out would write its answer over
        // this one: it is stopped, this page applied, and the refresh asked
        // again (it then keeps this page, as every refresh does).
        const refreshing = qc.isFetching({ queryKey: ['messages', cid] }) > 0;
        if (refreshing) await qc.cancelQueries({ queryKey: ['messages', cid] });
        // The run started again meanwhile (more new messages than a page):
        // this page no longer joins it.
        if (!sameCursor(qc.getQueryData<ThreadCursor | null>(threadOlderKey(cid)), cursor)) {
          if (refreshing) void qc.invalidateQueries({ queryKey: ['messages', cid] });
          return false;
        }
        const held = qc.getQueryData<ThreadMessage[]>(['messages', cid]) ?? [];
        const merged = mergeOlderPage<ThreadMessage>({ rows: held, older: cursor }, { rows: page.messages as ThreadMessage[], older: page.older });
        if (page.messages.length > 0) beforeApply?.();
        qc.setQueryData(['messages', cid], merged.rows);
        qc.setQueryData(threadOlderKey(cid), merged.older);
        if (refreshing) void qc.invalidateQueries({ queryKey: ['messages', cid] });
        if (page.messages.length > 0 || !page.older) return true;
      }
      return true;
    } catch (err) {
      console.warn('[messages] older page failed', err);
      return false;
    } finally {
      busy.current.delete(cid);
      setLoadingFor((now) => (now === cid ? null : now));
    }
  }, [qc, conversationId]);
  return { ...query, channelOff: !!channelOff, translated, hasOlder: !!older, loadingOlder: !!conversationId && loadingFor === conversationId, loadOlder };
}

/**
 * A message's new reactions (the `message_reactions` operator event: counts
 * and whether the visitor gave each, never who) patched into the open
 * thread. A refresh reads only the newest page again, so a message of an
 * older page the operator loaded would otherwise keep its old reactions.
 * `mine` is kept from the row's own list for an emoji still there (the event
 * cannot tell); the operator's own toggle answers with the full summary.
 */
export function applyReactionsToThread(qc: QueryClient, conversationId: string, payload: Record<string, unknown> | null | undefined): boolean {
  const messageId = typeof payload?.message_id === 'string' ? payload.message_id : null;
  const list = Array.isArray(payload?.reactions) ? payload!.reactions : null;
  // `at`: when the server read the counts; an older news arriving late is
  // ignored (the row remembers the newest it took, client-side only).
  const at = typeof payload?.at === 'number' && Number.isFinite(payload.at) ? payload.at : null;
  if (!messageId || !list) return false;
  let found = false;
  qc.setQueryData<ConversationMessageWithAttachment[]>(['messages', conversationId], (rows) => rows?.map((row) => {
    if (row.id !== messageId) return row;
    found = true;
    const heldAt = (row as { reactions_at?: number }).reactions_at;
    if (at !== null && typeof heldAt === 'number' && heldAt > at) return row;
    const mineBefore = new Map((row.reactions || []).map((r) => [r.emoji, !!r.mine]));
    const next: MessageReaction[] = list
      .filter((r): r is { emoji: string; count: number; visitor?: boolean } =>
        !!r && typeof (r as { emoji?: unknown }).emoji === 'string' && Number((r as { count?: unknown }).count) > 0)
      .map((r) => ({ emoji: r.emoji, count: Math.floor(Number(r.count)), visitor: !!r.visitor, mine: mineBefore.get(r.emoji) ?? false }));
    return { ...row, reactions: next.length ? next : undefined, ...(at !== null ? { reactions_at: at } : {}) };
  }));
  return found;
}

/**
 * The server's `seen` news for an open thread (POST /:id/seen's echo,
 * services/widget/visitorSeen.ts): those visitor messages read now, at the
 * server's time, patched into the cache instead of reading the thread again.
 */
export function applySeenToThread(qc: QueryClient, conversationId: string, payload: Record<string, unknown> | null | undefined): boolean {
  const seenAt = typeof payload?.seen_at === 'string' ? payload.seen_at : null;
  const ids = Array.isArray(payload?.message_ids) ? new Set(payload!.message_ids.filter((id): id is string => typeof id === 'string')) : null;
  if (!seenAt || !ids || ids.size === 0) return false;
  qc.setQueryData<ConversationMessageWithAttachment[]>(['messages', conversationId], (rows) => rows?.map((row) => (
    ids.has(row.id) && !row.seen_at ? { ...row, seen_at: seenAt } : row
  )));
  return true;
}

/** One agent reply, with everything its sending needs. */
export interface ReplyToSend {
  workspaceId: string;
  conversationId: string;
  body: string;
  attachmentId?: string | null;
  postSendAction?: PostSendAction;
  /** The server sends a message once per key: the same key only for the same message again. */
  clientMessageId: string;
  /** `body` is this translation of what the operator wrote (useThreadTranslation). */
  translationId?: string;
  /** One of the workspace's chat forms, in place of `body` and a file. */
  formId?: string;
  /** One of the workspace's discount codes, likewise. */
  couponId?: string;
  /** It was refused, or its answer never came. */
  onFailed: (error: unknown) => void;
}

/** Each conversation's last reply. The next one leaves once it is answered: a text would overtake the file sent just before it. */
const lastReply = new Map<string, Promise<unknown>>();

/**
 * Send an agent reply through the backend.
 *
 * Routes through POST /api/conversations/send-message which:
 *   1. Inserts into conversation_messages.
 *   2. Updates conversations.updated_at.
 *   3. Optionally binds an operator-uploaded attachment_id to the message.
 *   4. Publishes a `message` event so the visitor widget receives it live.
 *
 * If realtime is not configured, the publish is a no-op and the
 * widget falls back to polling (already wired in runtime.js).
 *
 * Nothing is taken from the page: when the reply goes out (offline it waits)
 * or is answered, the page may show another conversation, or be closed. That
 * is also why a failure is told here and not in `mutate`'s own `onError`,
 * which is not run for a closed page.
 */
export function useSendMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ workspaceId, conversationId, body, attachmentId, postSendAction, clientMessageId, translationId, formId, couponId }: ReplyToSend) => {
      const session = composerDraftsEpoch();
      const send = async () => {
        // Signed out while it waited its turn: it is nobody else's to send.
        if (session !== composerDraftsEpoch()) throw new Error('session_ended');
        return conversationsApi.sendMessage({
          workspace_id: workspaceId,
          conversation_id: conversationId,
          ...(formId ? { form_id: formId } : couponId ? { coupon_id: couponId } : { body, attachment_id: attachmentId ?? null }),
          post_send_action: postSendAction ?? 'none',
          client_message_id: clientMessageId,
          ...(translationId ? { translation: { id: translationId } } : {}),
          metadata: { source: 'inbox' },
        });
      };
      const answer = (lastReply.get(conversationId) ?? Promise.resolve()).then(send, send);
      lastReply.set(conversationId, answer);
      return answer;
    },

    onError: (error, { onFailed }) => onFailed(error),

    // After a failure too: a reply whose answer was lost shows in the thread
    // whether it went out.
    onSettled: (_sent, _error, { workspaceId, conversationId }) => {
      qc.invalidateQueries({ queryKey: ['messages', conversationId] });
      // Only this thread's row changed: re-read it, not every list.
      refreshConversations(qc, workspaceId, [conversationId]);
      // A post-send action moves the thread between Open/Pending/Resolved.
      qc.invalidateQueries({ queryKey: ['inbox-tab-counts'] });
    },
  });
}

/**
 * Set or take back the operator's reaction to a visitor's message, shown at
 * once (applyReactionToggle) and put back as it was when the server refuses
 * (`onError`, e.g. a toast). The server's answer is the truth: applied once
 * no other change of that message is on its way, then the thread is read
 * again. Each toggle stays with the thread it was made in, also when the
 * operator opens another one before the answer.
 */
export function useMessageReaction(
  conversationId: string | undefined,
  workspaceId: string | undefined,
  onError?: (err: Error) => void,
) {
  const qc = useQueryClient();
  const pending = useRef(new Map<string, number>());
  type Toggle = { conversationId?: string; workspaceId?: string; messageId: string; emoji: string; on: boolean };
  const setRow = (cid: string | undefined, messageId: string, reactions: MessageReaction[] | undefined) => {
    qc.setQueryData<ConversationMessageWithAttachment[]>(['messages', cid], (rows) => rows?.map((row) => (
      row.id === messageId ? { ...row, reactions: reactions && reactions.length ? reactions : undefined } : row
    )));
  };
  const mutation = useMutation({
    mutationFn: async ({ conversationId: cid, workspaceId: wsId, messageId, emoji, on }: Toggle) => {
      if (!cid || !wsId) throw new Error('Missing conversation or workspace');
      return conversationsApi.setReaction({
        workspace_id: wsId,
        conversation_id: cid,
        message_id: messageId,
        emoji,
        on,
      });
    },
    onMutate: async ({ conversationId: cid, messageId, emoji, on }) => {
      await qc.cancelQueries({ queryKey: ['messages', cid] });
      const row = qc.getQueryData<ConversationMessageWithAttachment[]>(['messages', cid])?.find((r) => r.id === messageId);
      const before = row?.reactions;
      pending.current.set(messageId, (pending.current.get(messageId) || 0) + 1);
      setRow(cid, messageId, applyReactionToggle(before, emoji, on, 'operator'));
      return { before };
    },
    onError: (err, { conversationId: cid, messageId }, ctx) => {
      // Put back only when nothing else of this message is on its way: the
      // state before this toggle would undo a later one's, whose answer (or
      // the re-read below) settles the row instead.
      if ((pending.current.get(messageId) || 0) <= 1) setRow(cid, messageId, ctx?.before);
      onError?.(err as Error);
    },
    onSuccess: (data, { conversationId: cid, messageId }) => {
      if ((pending.current.get(messageId) || 0) <= 1) setRow(cid, messageId, data.reactions);
    },
    onSettled: (_data, _err, { conversationId: cid, messageId }) => {
      const left = (pending.current.get(messageId) || 1) - 1;
      if (left > 0) pending.current.set(messageId, left);
      else pending.current.delete(messageId);
      void qc.invalidateQueries({ queryKey: ['messages', cid] });
    },
  });
  const { mutate } = mutation;
  return {
    ...mutation,
    /** Toggles in the thread open now (its ids are taken at the call). */
    mutate: useCallback(
      (toggle: { messageId: string; emoji: string; on: boolean }) => mutate({ ...toggle, conversationId, workspaceId }),
      [mutate, conversationId, workspaceId],
    ),
  };
}

export function useDeleteAllConversations() {
  const qc = useQueryClient();
  return useMutation({
    // Owner/admin only — see server/routes/conversations.ts DELETE /.
    mutationFn: (workspaceId: string) => conversationsApi.deleteAll(workspaceId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['conversations'] });
      qc.invalidateQueries({ queryKey: ['messages'] });
    },
  });
}

/**
 * Phase 3 — Edit conversation fields via the authenticated backend route.
 *
 * Replaces the previous direct supabase.from('conversations').update(...)
 * path so:
 *   1. All edits flow through a workspace-membership-checked route.
 *   2. The server records normalized conversation_events + audit_logs.
 *   3. Tags get server-side normalization (trim/lowercase/dedupe).
 *
 * Optimistic update strategy:
 *   • We patch the cached row immediately for both ['conversations', wsId, *]
 *     list queries so the UI reflects the new value instantly.
 *   • On error we roll back to the snapshot.
 *   • On settle we invalidate to force a re-read so the cache is always
 *     reconciled with the authoritative server state (handles tag
 *     normalization, server-side rejections, and concurrent edits).
 */
export function useUpdateConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: {
      id: string;
      workspace_id: string;
      status?: 'open' | 'pending' | 'resolved' | 'closed';
      priority?: 'low' | 'normal' | 'high' | 'urgent';
      assigned_to?: string | null;
      /** With `assigned_to`: the assignee the panel showed (409 when it changed since). */
      expected_assigned_to?: string | null;
      tags?: string[];
    }) => {
      const result = await conversationsApi.patchConversation({
        workspace_id: vars.workspace_id,
        conversation_id: vars.id,
        status: vars.status,
        priority: vars.priority,
        assigned_to: vars.assigned_to,
        ...(vars.assigned_to !== undefined && vars.expected_assigned_to !== undefined
          ? { expected_assigned_to: vars.expected_assigned_to }
          : {}),
        tags: vars.tags,
      });
      return result.conversation;
    },
    onMutate: async (vars) => {
      // Snapshot every cached conversation list for this workspace.
      await qc.cancelQueries({ queryKey: ['conversations', vars.workspace_id] });
      const previous = qc.getQueriesData<Array<{ id?: string } & Record<string, unknown>>>({ queryKey: ['conversations', vars.workspace_id] });
      for (const [key, data] of previous) {
        if (!Array.isArray(data)) continue;
        qc.setQueryData(
          key,
          data.map((c) =>
            c?.id === vars.id
              ? {
                  ...c,
                  ...(vars.status !== undefined ? { status: vars.status } : {}),
                  ...(vars.priority !== undefined ? { priority: vars.priority } : {}),
                  ...(vars.assigned_to !== undefined ? { assigned_to: vars.assigned_to } : {}),
                  ...(vars.tags !== undefined ? { tags: vars.tags } : {}),
                  updated_at: new Date().toISOString(),
                }
              : c,
          ),
        );
      }
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      // Roll back optimistic patch.
      if (ctx?.previous) {
        for (const [key, data] of ctx.previous) qc.setQueryData(key, data);
      }
    },
    onSettled: (_data, _err, vars) => {
      // Always reconcile against the authoritative server state.
      qc.invalidateQueries({ queryKey: ['conversations', vars.workspace_id] });
      qc.invalidateQueries({ queryKey: ['conversation-events', vars.id] });
    },
  });
}

/**
 * Phase 7 — Operator-side "seen" trigger.
 *
 * Calls the `mark_conversation_seen` Postgres function, which:
 *   - verifies the caller is a member of the conversation's workspace
 *   - sets `seen_at = now()` on every visitor message in that conversation
 *     where `seen_at IS NULL` (monotonic — never moves backwards)
 *
 * The widget reads `seen_at` back via /poll, /history, /identity/history
 * and renders a "Seen" indicator on the visitor's own messages.
 *
 * Fire-and-forget: failure to mark seen must never break the inbox UI.
 */
export function useMarkConversationSeen() {
  const qc = useQueryClient();
  return useMutation({
    // Nobody waits for this one: read without a network, told once it is back.
    networkMode: 'online',
    // Server route (POST /:id/seen) reimplements the previous
    // mark_conversation_seen RPC's logic directly — that RPC checked
    // is_workspace_member(workspace_id, auth.uid()) internally, which
    // silently no-ops without a Supabase Auth session.
    mutationFn: async (conversationId: string) => {
      const { count } = await conversationsApi.markSeen(conversationId);
      return count;
    },
    // The Inbox badge drops the chat the moment it is opened; a read of the
    // number still in flight would put it back, so it is cancelled first.
    onMutate: async (conversationId) => {
      await qc.cancelQueries({ queryKey: ['inbox-unread'] });
      dropInboxUnread(qc, conversationId);
    },
    // The thread is not read again: nothing in it changes for the operator
    // but the visitor messages' seen_at, which the server's `seen` news
    // patches in (useInboxRealtime → applySeenToThread). Reading it again
    // here cost every open thread a full re-read per visitor message.
    onError: (err) => {
      console.warn('[seen] mark_conversation_seen failed', err);
    },
    // The server's number is the truth, also when the mark failed.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['inbox-unread'] });
    },
  });
}
