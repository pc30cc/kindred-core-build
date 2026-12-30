/** Blocking and reporting a visitor: server/routes/visitorBlocks.ts. */
import { API_BASE } from '@/lib/apiBase';
import type { ReportReason } from '../../shared/visitorReport';

const BASE = `${API_BASE || ''}/api/visitor-blocks`;

export interface VisitorBlock {
  id: string;
  conversation_id: string | null;
  label: string | null;
  ip_blocked: boolean;
  blocked_by_name: string | null;
  created_at: string;
}

async function answer<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((json as { error?: string }).error || `HTTP ${res.status}`), { status: res.status });
  return json as T;
}
const post = <T>(path: string, body: unknown) => fetch(`${BASE}${path}`, {
  method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then((res) => answer<T>(res));

export const visitorBlocksApi = {
  list: async (workspaceId: string): Promise<VisitorBlock[]> =>
    (await answer<{ blocks: VisitorBlock[] }>(await fetch(`${BASE}?workspace_id=${encodeURIComponent(workspaceId)}`, { credentials: 'include' }))).blocks,
  block: (input: { workspace_id: string; conversation_id: string; with_ip: boolean }) =>
    post<{ ok: true; conversation_ids: string[]; ip_blocked: boolean }>('/block', input),
  unblock: (input: { workspace_id: string; conversation_id?: string; block_id?: string }) =>
    post<{ ok: true; conversation_ids: string[] }>('/unblock', input),
  report: (input: { workspace_id: string; conversation_id: string; reason: ReportReason; note?: string; locale?: string }) =>
    post<{ ok: true }>('/report', input),
};
