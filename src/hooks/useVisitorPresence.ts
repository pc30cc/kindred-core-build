/**
 * Visitor presence by conversation — Phase 1.
 *
 * Returns the latest visitor_presence row for the visitor session linked to
 * a given conversation. Polled every 10s so it stays correct even when the
 * realtime transport is unavailable. Polling-safe by design.
 *
 * Routed through the authenticated backend (`/api/visitor-intel/presence-by-conversation`)
 * rather than a direct `supabase.from()` read — visitor_presence's RLS
 * requires `auth.uid()`, which the browser no longer carries.
 *
 * The query is intentionally tolerant: returns null when no session is
 * linked yet (e.g. anonymous conversations created via API).
 */
import { useQuery } from '@tanstack/react-query';
import { API_BASE } from '@/lib/api';
import type { VisitorPresence } from '@/types/models';

export interface VisitorPresenceInfo {
  status: VisitorPresence['status'] | 'unknown';
  current_page: string | null;
  updated_at: string | null;
}

export function useVisitorPresenceForConversation(
  workspaceId: string | undefined,
  conversationId: string | undefined,
) {
  return useQuery<VisitorPresenceInfo>({
    queryKey: ['visitor-presence-conv', workspaceId, conversationId],
    enabled: !!workspaceId && !!conversationId,
    refetchInterval: 10_000,
    queryFn: async () => {
      const params = new URLSearchParams({ workspace_id: workspaceId!, conversation_id: conversationId! });
      const res = await fetch(`${API_BASE}/api/visitor-intel/presence-by-conversation?${params}`, {
        credentials: 'include',
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `Presence load failed: ${res.status}`);
      if (!body.status || body.status === 'unknown') {
        return { status: 'unknown', current_page: body.current_page ?? null, updated_at: null };
      }
      // The server's word, never aged here again: a visitor connected in
      // realtime writes nothing while they stay on one page, so an old
      // `updated_at` says nothing about them (the server ages the stored
      // status itself when realtime does not answer).
      return {
        status: body.status as VisitorPresenceInfo['status'],
        current_page: body.current_page ?? null,
        updated_at: body.updated_at ?? null,
      };
    },
  });
}
