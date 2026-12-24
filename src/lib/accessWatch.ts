/**
 * The panel notices when its person's access changed. The server refuses at
 * once, page by page; this is the one place that hears it, whatever request
 * was refused, and has the truth read again:
 *
 *   'session': a request was answered 401. The session is asked for
 *     (useSessionAcrossTabs), and a session that is gone leads to sign-in.
 *   'rights': a 403 with one of the codes below, or the realtime server ended
 *     the connection because rights changed. The workspaces, the role and the
 *     own seat are read again (useWorkspaceAccess).
 *
 * An answer is only a reason to ask, never the verdict: what the server says
 * then decides. A request that got no answer (network) says nothing. However
 * many answers arrive, each is asked again at most once per window; a reason
 * heard inside it waits for its end.
 */
import { isFirstPartyApiUrl } from './authFetch';

export type AccessDoubt = 'session' | 'rights';

const WINDOW_MS: Record<AccessDoubt, number> = { session: 30_000, rights: 10_000 };

/** The 403 codes that are about who the person is in the workspace (server/lib/workspaceAuth.ts, inboxAccess.ts). */
const RIGHTS_CODES = new Set([
  'membership_suspended',
  'Not a workspace member',
  'seat_locked',
  'Insufficient workspace permissions',
  'inbox_not_allowed',
  'owner_or_admin_required',
]);

/** The reads that answer a doubt never raise one, nor do the sign-in routes. */
const OWN_READS = /\/api\/(auth\/|auth-email\/|workspace-members\/me(\?|$)|workspaces\/[^/]+\/role(\?|$))/;

interface Watch { listeners: Set<() => void>; toldAt: number; timer: ReturnType<typeof setTimeout> | null }
const fresh = (): Watch => ({ listeners: new Set(), toldAt: -Infinity, timer: null });
const watches: Record<AccessDoubt, Watch> = { session: fresh(), rights: fresh() };

function tell(watch: Watch): void {
  watch.timer = null;
  watch.toldAt = Date.now();
  for (const listener of [...watch.listeners]) listener();
}

/** There is a reason to ask again. Nobody listening (sign-in pages, visitors): nothing. */
export function doubtAccess(doubt: AccessDoubt): void {
  const watch = watches[doubt];
  if (watch.listeners.size === 0 || watch.timer) return;
  const wait = watch.toldAt + WINDOW_MS[doubt] - Date.now();
  if (wait <= 0) tell(watch);
  else watch.timer = setTimeout(() => tell(watch), wait);
}

/** Hear that access is in doubt. Returns the way out. */
export function onAccessDoubt(doubt: AccessDoubt, listener: () => void): () => void {
  const watch = watches[doubt];
  watch.listeners.add(listener);
  return () => {
    watch.listeners.delete(listener);
    if (watch.listeners.size > 0) return;
    if (watch.timer) clearTimeout(watch.timer);
    watch.timer = null;
    watch.toldAt = -Infinity;
  };
}

/** Looks at one answer of the panel's own API. The caller's copy stays unread. */
export async function noticeAnswer(url: string, res: Response): Promise<void> {
  if (res.status !== 401 && res.status !== 403) return;
  if (!isFirstPartyApiUrl(url) || !url.includes('/api/') || OWN_READS.test(url)) return;
  if (res.status === 401) return doubtAccess('session');
  const body = (await res.clone().json().catch(() => null)) as { error?: unknown } | null;
  if (typeof body?.error === 'string' && RIGHTS_CODES.has(body.error)) doubtAccess('rights');
}

let installed = false;

/**
 * Called once at app start, after installAuthTransport(). The page's requests
 * go through dozens of modules that call `fetch` themselves, so their answers
 * are looked at here; each caller gets the very promise it always got.
 */
export function installAccessWatch(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const answer = original(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    answer.then((res) => noticeAnswer(url, res)).catch(() => undefined);
    return answer;
  }) as typeof window.fetch;
}
