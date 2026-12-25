/**
 * Team chat — operator-to-operator direct messages inside a workspace.
 * All I/O goes through the self-hosted Express API (/api/team-chat).
 */
import { useCallback, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
import type { TeamChatCall } from '@/lib/team-calls-api';
import { mergeNewestPage, mergeOlderPage, type ThreadCursor } from '@/lib/threadPages';

const API_BASE = RESOLVED_API_BASE || '';

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json', ...((init?.headers as Record<string, string> | undefined) || {}) },
  });
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error || `Request failed: ${res.status}`);
  return body as T;
}

export interface TeamAttachment {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'image' | 'audio' | 'video' | 'file';
}

export interface Colleague {
  user_id: string;
  role: string;
  full_name: string | null;
  email: string | null;
  avatar_url: string | null;
  unread: number;
  last_message: {
    body: string;
    created_at: string;
    outgoing: boolean;
    attachment_kind?: 'image' | 'audio' | 'video' | 'file' | null;
    /** A colleague call's line: previewed by its icon and title, never its body (TEAM_CALLS.md). */
    call?: TeamChatCall | null;
  } | null;
}

export interface TeamMessage {
  id: string;
  sender_id: string;
  recipient_id: string;
  body: string;
  attachment_id?: string | null;
  attachment?: TeamAttachment | null;
  /**
   * A colleague call's line (TEAM_CALLS.md, "The call in the chat"): drawn as
   * a call bubble; its `body` is only the older apps' fallback.
   */
  call?: TeamChatCall | null;
  read_at: string | null;
  created_at: string;
}

export const colleaguesQuery = (workspaceId: string | undefined) => ({
  queryKey: ['team-chat', 'colleagues', workspaceId],
  queryFn: () =>
    api<{ colleagues: Colleague[]; total_unread: number; me: string }>(
      `/api/team-chat/colleagues?workspace_id=${encodeURIComponent(workspaceId!)}`,
    ),
});

export function useColleagues(workspaceId: string | undefined) {
  return useQuery({
    ...colleaguesQuery(workspaceId),
    enabled: !!workspaceId,
    staleTime: 10_000,
    refetchInterval: 20_000,
  });
}

/**
 * Whether colleagues wrote something this member has not read, for the mark
 * on the Inbox's menu entry. Read once, then with each `team_message` the
 * member's own channel brings (TeamCallContext): no interval of its own.
 */
export function useTeamNews(workspaceId: string | undefined): boolean {
  const { data } = useQuery({ ...colleaguesQuery(workspaceId), enabled: !!workspaceId, staleTime: 10_000 });
  return (data?.total_unread ?? 0) > 0;
}

interface TeamThread {
  messages: TeamMessage[];
  me: string;
  /** Where the page before starts; null at the thread's start. */
  older?: ThreadCursor | null;
}

const readThread = (workspaceId: string, peerId: string, before?: ThreadCursor) => {
  const q = new URLSearchParams({ workspace_id: workspaceId, peer_id: peerId, ...before });
  return api<TeamThread>(`/api/team-chat/thread?${q}`);
};

/** The thread's newest page, and the earlier ones the member asked for (lib/threadPages.ts). */
export function useTeamThread(workspaceId: string | undefined, peerId: string | null) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['team-chat', 'thread', workspaceId, peerId],
    queryFn: async () => {
      const page = await readThread(workspaceId!, peerId!);
      if (!page.older) return page;
      const held = qc.getQueryData<TeamThread>(['team-chat', 'thread', workspaceId, peerId]);
      const run = mergeNewestPage(
        held ? { rows: held.messages, older: held.older ?? null } : null,
        { rows: page.messages, older: page.older },
      );
      return { ...page, messages: run.rows, older: run.older };
    },
    enabled: !!workspaceId && !!peerId,
    staleTime: 5_000,
    refetchInterval: 10_000,
    // No placeholderData: the key is the colleague, so a previous result is
    // always another colleague's thread (its call lines would call back the
    // one now open). A new colleague shows the loader until theirs arrives.
  });

  // Per colleague: a page still loading for the thread left behind never
  // blocks the one opened now.
  const [loadingFor, setLoadingFor] = useState<string | null>(null);
  const busy = useRef(new Set<string>());
  /** `beforeApply` runs right before the page is written (to keep the scroll position). */
  const loadOlder = useCallback(async (beforeApply?: () => void): Promise<void> => {
    if (!workspaceId || !peerId || busy.current.has(peerId)) return;
    const key = ['team-chat', 'thread', workspaceId, peerId];
    const cursor = qc.getQueryData<TeamThread>(key)?.older;
    if (!cursor) return;
    busy.current.add(peerId);
    setLoadingFor(peerId);
    try {
      const page = await readThread(workspaceId, peerId, cursor);
      // A refresh still out would write its answer over this page: it is
      // stopped, and asked again once the page is in.
      const refreshing = qc.isFetching({ queryKey: key }) > 0;
      if (refreshing) await qc.cancelQueries({ queryKey: key });
      const held = qc.getQueryData<TeamThread>(key);
      // Started again meanwhile (more new messages than a page): no longer joins it.
      if (held?.older && held.older.before_id === cursor.before_id) {
        const run = mergeOlderPage({ rows: held.messages, older: cursor }, { rows: page.messages, older: page.older ?? null });
        beforeApply?.();
        qc.setQueryData<TeamThread>(key, { ...held, messages: run.rows, older: run.older });
      }
      if (refreshing) void qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      console.warn('[team-chat] older page failed', err);
    } finally {
      busy.current.delete(peerId);
      setLoadingFor((now) => (now === peerId ? null : now));
    }
  }, [qc, workspaceId, peerId]);

  return { ...query, hasOlder: !!query.data?.older, loadingOlder: !!peerId && loadingFor === peerId, loadOlder };
}

export function useSendTeamMessage(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    /** `client_message_id`: one per message, the same when it is sent again; the server stores it once. */
    mutationFn: (vars: { recipient_id: string; body: string; attachment_id?: string | null; client_message_id?: string }) =>
      api<{ message: TeamMessage }>('/api/team-chat/messages', {
        method: 'POST',
        body: JSON.stringify({ workspace_id: workspaceId, ...vars }),
      }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['team-chat', 'thread', workspaceId, vars.recipient_id] });
      qc.invalidateQueries({ queryKey: ['team-chat', 'colleagues', workspaceId] });
    },
  });
}

export function useMarkTeamThreadRead(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    // Nobody waits for this one: read without a network, told once it is back.
    networkMode: 'online',
    mutationFn: (peerId: string) =>
      api<{ ok: true }>('/api/team-chat/read', {
        method: 'POST',
        body: JSON.stringify({ workspace_id: workspaceId, peer_id: peerId }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['team-chat', 'colleagues', workspaceId] });
    },
  });
}
