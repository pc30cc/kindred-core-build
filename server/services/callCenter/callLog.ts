/**
 * The call log's read (GET /api/call-center/calls): one page of the
 * workspace's call center calls, newest first. Every filter is applied to all
 * calls of the workspace, never to the page alone, so a search finds an old
 * call too.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { CALL_CENTER_ENTRY_SOURCES } from '../../../shared/callCenter/entrySources.js';

export interface CallLogQuery {
  status?: string | null;
  /** The call's type; anything but these two is no filter. */
  callType?: string | null;
  /** Free text over the visitor's name, e-mail and phone. */
  search?: string | null;
  /** Only the other calls of this call's visitor (same session, e-mail or phone). */
  sameVisitorAs?: string | null;
  limit: number;
  offset: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEARCH_MAX = 100;

/** A value inside an `or=(…)` filter, quoted, so its own commas and brackets stay text. */
function quoted(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`;
}

/** Text as a LIKE pattern: its own `%`, `_` and `\` are plain characters. */
function contains(text: string): string {
  return quoted(`%${text.replace(/[\\%_]/g, '\\$&')}%`);
}

function asciiDigits(text: string): string {
  return text
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/** The `or=(…)` filter of a search, or null when there is nothing to search for. */
export function callLogSearchFilter(search: string | null | undefined): string | null {
  const text = String(search ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, SEARCH_MAX);
  if (!text) return null;
  const like = contains(text);
  return [
    `visitor_name.ilike.${like}`,
    `visitor_email.ilike.${like}`,
    // Phones are stored as typed or in Latin digits.
    ...[...new Set([text, asciiDigits(text)])].map((v) => `visitor_phone.ilike.${contains(v)}`),
  ].join(',');
}

/** The filter for one visitor's calls, or null when the call names no visitor. */
async function sameVisitorFilter(sb: SupabaseClient, workspaceId: string, callId: string): Promise<string | null> {
  if (!UUID.test(callId)) return null;
  const { data, error } = await sb.from('call_sessions')
    .select('visitor_session_id, visitor_email, visitor_phone')
    .eq('id', callId).eq('workspace_id', workspaceId)
    .in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
    .maybeSingle();
  if (error) throw error;
  const call = data as { visitor_session_id?: string | null; visitor_email?: string | null; visitor_phone?: string | null } | null;
  const parts = [
    call?.visitor_session_id ? `visitor_session_id.eq.${call.visitor_session_id}` : null,
    call?.visitor_email ? `visitor_email.eq.${quoted(call.visitor_email)}` : null,
    call?.visitor_phone ? `visitor_phone.eq.${quoted(call.visitor_phone)}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(',') : null;
}

export async function listCallLog(
  sb: SupabaseClient,
  workspaceId: string,
  query: CallLogQuery,
): Promise<Array<Record<string, unknown> & { id: string }>> {
  let q = sb.from('call_sessions').select('*').eq('workspace_id', workspaceId)
    .in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(query.offset, query.offset + query.limit - 1);
  if (query.status) q = q.eq('state', query.status);
  if (query.callType === 'audio' || query.callType === 'video') q = q.eq('call_type', query.callType);
  const search = callLogSearchFilter(query.search);
  if (search) q = q.or(search);
  if (query.sameVisitorAs) {
    const visitor = await sameVisitorFilter(sb, workspaceId, query.sameVisitorAs);
    if (!visitor) return [];
    q = q.neq('id', query.sameVisitorAs).or(visitor);
  }
  const { data, error } = await q;
  if (error) throw error;
  return (data || []) as Array<Record<string, unknown> & { id: string }>;
}
