/**
 * The session behind a request that `requireUser` let in.
 *
 * Routes ask who the caller is; a few also have to know through which session:
 *   - live presence is stamped per session, so that it ends with it (437);
 *   - a session a Super Admin opened as somebody else ("Login as user",
 *     auth_sessions.impersonator_session_id, 413c) shows the panel as that
 *     person sees it, but is not that person being here: it never makes them
 *     online, active or a candidate for a chat.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';

const sessionIds = new WeakMap<object, string>();

export function rememberRequestSession(req: object, sessionId: string): void {
  sessionIds.set(req, sessionId);
}

export function requestSessionId(req: object): string | null {
  return sessionIds.get(req) ?? null;
}

/** Per session, for this process: who opened a session never changes. */
const openedByAdmin = new Map<string, boolean>();
const MAX_REMEMBERED = 5000;

/**
 * Whether the caller's session was opened by a Super Admin as somebody else.
 * Never throws. A failed read answers false and is not remembered: somebody
 * signed in as themselves is never treated as absent for want of an answer
 * (and before 413c there is no such session).
 */
export async function isLoginAsUserRequest(config: ServerConfig, req: object): Promise<boolean> {
  const id = requestSessionId(req);
  if (!id) return false;
  const known = openedByAdmin.get(id);
  if (known !== undefined) return known;
  try {
    const { data, error } = await getServiceClient(config)
      .from('auth_sessions').select('impersonator_session_id').eq('id', id).maybeSingle();
    if (error || !data) return false;
    const opened = !!(data as { impersonator_session_id?: string | null }).impersonator_session_id;
    if (openedByAdmin.size >= MAX_REMEMBERED) openedByAdmin.clear();
    openedByAdmin.set(id, opened);
    return opened;
  } catch {
    return false;
  }
}
