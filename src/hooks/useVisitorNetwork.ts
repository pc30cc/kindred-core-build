/**
 * useVisitorNetwork — the ONE client read for a visitor's IP + geo.
 *
 * Every operator surface (Inbox, Call Center, Callbacks, Visitors drawer)
 * calls the same endpoint with whichever handle it has, so no two screens can
 * ever disagree about a visitor's IP or country. The raw-IP privacy and plan
 * gates are enforced server-side — the browser only receives what the viewer
 * is allowed to see.
 */
import { useQuery } from '@tanstack/react-query';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';

const API_BASE = RESOLVED_API_BASE || '';

/** The most ids one batch request takes. */
export const NETWORK_BATCH_MAX = 500;

export interface VisitorNetworkProfile {
  visitor_session_id: string;
  visitor_id: string | null;
  workspace_id: string;
  ip: { raw: string | null; display: string; hash: string | null; locked: boolean; can_view_raw: boolean };
  geo: {
    country_code: string | null;
    country: string | null;
    region: string | null;
    city: string | null;
    latitude: number | null;
    longitude: number | null;
    timezone: string | null;
    source: 'persisted' | 'cache' | 'provider' | 'centroid' | 'session' | 'none';
    provider: string | null;
    accuracy_level: 'city' | 'region' | 'country' | null;
    is_fallback: boolean;
    resolved_at: string | null;
  };
  device: { browser: string | null; os: string | null; device: string | null };
}

export type VisitorNetworkRef =
  | { sessionId: string | null | undefined }
  | { conversationId: string | null | undefined }
  | { callSessionId: string | null | undefined }
  | { callbackId: string | null | undefined }
  | { contactId: string | null | undefined };

function toParam(ref: VisitorNetworkRef): [string, string] | null {
  const r = ref as Record<string, string | null | undefined>;
  if (r.sessionId) return ['session_id', r.sessionId];
  if (r.conversationId) return ['conversation_id', r.conversationId];
  if (r.callSessionId) return ['call_session_id', r.callSessionId];
  if (r.callbackId) return ['callback_id', r.callbackId];
  if (r.contactId) return ['contact_id', r.contactId];
  return null;
}

export function useVisitorNetwork(workspaceId: string | undefined, ref: VisitorNetworkRef) {
  const param = toParam(ref);
  return useQuery<VisitorNetworkProfile | null>({
    queryKey: ['visitor-network', workspaceId, param?.[0], param?.[1]],
    enabled: !!workspaceId && !!param,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const qs = new URLSearchParams({ workspace_id: workspaceId!, [param![0]]: param![1] });
      const res = await fetch(`${API_BASE}/api/visitor-intel/network?${qs.toString()}`, { credentials: 'include' });
      if (!res.ok) throw new Error(`network lookup failed: ${res.status}`);
      const body = await res.json();
      return (body?.profile as VisitorNetworkProfile | null) ?? null;
    },
  });
}

/** 'TR' → '🇹🇷'. Presentation-only mirror of the server helper. */
export async function fetchVisitorNetworkForConversations(
  workspaceId: string,
  conversationIds: string[],
): Promise<Record<string, VisitorNetworkProfile>> {
  const ids = Array.from(new Set(conversationIds.filter(Boolean)));
  if (!workspaceId || ids.length === 0) return {};
  const res = await fetch(`${API_BASE}/api/visitor-intel/network/batch`, {
    credentials: 'include',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Batched on purpose: one request per page of conversations, never one
    // per row. The server applies the IP privacy/entitlement policy.
    body: JSON.stringify({ workspace_id: workspaceId, conversation_ids: ids.slice(0, NETWORK_BATCH_MAX) }),
  });
  if (!res.ok) return {};
  const body = await res.json();
  return (body?.by_conversation as Record<string, VisitorNetworkProfile>) ?? {};
}

/**
 * A list's rows change with every search and every new visitor, and each set
 * of rows is its own request: until it answers, the profiles the same
 * workspace's list already had stay (`isPlaceholderData`), so its cells do
 * not go blank.
 */
function profilesSoFar(workspaceId: string | undefined) {
  return (
    previous: Record<string, VisitorNetworkProfile> | undefined,
    query: { queryKey: readonly unknown[] } | undefined,
  ) => (query?.queryKey[2] === workspaceId ? previous : undefined);
}

/**
 * Batched profiles for LIST surfaces keyed by visitor_session_id
 * (Call Center Live Queue / Calls list). ONE request per page of rows —
 * never one per row. Same endpoint, same server-side privacy policy as the
 * Inbox batch read.
 */
export function useVisitorNetworkBatchBySession(
  workspaceId: string | undefined,
  sessionIds: Array<string | null | undefined>,
) {
  const ids = Array.from(new Set(sessionIds.filter(Boolean) as string[])).sort();
  return useQuery<Record<string, VisitorNetworkProfile>>({
    queryKey: ['visitor-network', 'batch', workspaceId, ids.join(',')],
    enabled: !!workspaceId && ids.length > 0,
    placeholderData: profilesSoFar(workspaceId),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/visitor-intel/network/batch`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace_id: workspaceId, session_ids: ids.slice(0, NETWORK_BATCH_MAX) }),
      });
      if (!res.ok) return {};
      const body = await res.json();
      return (body?.by_session as Record<string, VisitorNetworkProfile>) ?? {};
    },
  });
}

/**
 * Batched profiles for LIST surfaces keyed by contact_id (Contacts page).
 * ONE request per page of rows — never one per row. Same endpoint, same
 * server-side geo/IP resolution as Inbox/Call Center, so an anonymous
 * contact's city can never disagree between Contacts and Inbox.
 */
export function useVisitorNetworkBatchByContact(
  workspaceId: string | undefined,
  contactIds: Array<string | null | undefined>,
) {
  const ids = Array.from(new Set(contactIds.filter(Boolean) as string[])).sort();
  return useQuery<Record<string, VisitorNetworkProfile>>({
    queryKey: ['visitor-network', 'batch-contact', workspaceId, ids.join(',')],
    enabled: !!workspaceId && ids.length > 0,
    placeholderData: profilesSoFar(workspaceId),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/visitor-intel/network/batch`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace_id: workspaceId, contact_ids: ids.slice(0, NETWORK_BATCH_MAX) }),
      });
      if (!res.ok) return {};
      const body = await res.json();
      return (body?.by_contact as Record<string, VisitorNetworkProfile>) ?? {};
    },
  });
}

/** 'TR' → '🇹🇷'. Presentation-only mirror of the server helper. */
export function flagEmoji(code: string | null | undefined): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return '';
  const A = 0x1f1e6;
  const base = 'A'.charCodeAt(0);
  const cc = code.toUpperCase();
  return String.fromCodePoint(A + cc.charCodeAt(0) - base) + String.fromCodePoint(A + cc.charCodeAt(1) - base);
}

interface NetworkRow {
  id: string;
  locked_by_retention?: boolean;
  visitor_network?: VisitorNetworkProfile | null;
  visitor_os?: string | null;
  visitor_device?: string | null;
  visitor_country_code?: string | null;
  visitor_country_name?: string | null;
}

/** Puts the visitor's network profile on conversation rows (in place), in one request. */
export async function addVisitorNetwork(workspaceId: string, rows: NetworkRow[]): Promise<void> {
  // A chat locked by the plan's retention shows nothing about its visitor.
  const ids = rows.filter((c) => !c.locked_by_retention).map((c) => c.id).filter(Boolean);
  try {
    const netByConv = await fetchVisitorNetworkForConversations(workspaceId, ids);
    for (const c of rows) {
      const p = netByConv[c.id] ?? null;
      c.visitor_network = p;
      c.visitor_os = p?.device.os ?? null;
      c.visitor_device = p?.device.device ?? null;
      c.visitor_country_code = p?.geo.country_code ?? null;
      c.visitor_country_name = p?.geo.country ?? null;
    }
  } catch {
    // Enrichment is decorative for the list — never block the inbox.
  }
}
