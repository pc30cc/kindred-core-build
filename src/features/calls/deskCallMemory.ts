/**
 * What this browser remembers of the Live Desk's calls over a reload (the
 * devices and the lock below serve a chat's call too, OperatorCallContext). Never a
 * name, a token or anything of the visitor: ids and the operator's own
 * choices only. A browser that keeps nothing (private mode, a full store)
 * only forgets.
 */

type Kept = Record<string, unknown>;

function read(store: () => Storage, key: string): Kept | null {
  try {
    const value: unknown = JSON.parse(store().getItem(key) ?? 'null');
    return value && typeof value === 'object' ? (value as Kept) : null;
  } catch { return null; }
}
function write(store: () => Storage, key: string, value: unknown): void {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, JSON.stringify(value));
  } catch { /* nothing is kept */ }
}
const tab = () => window.sessionStorage;
const browser = () => window.localStorage;

// ── The microphone and the camera of the call ───────────────────────────────

const MEDIA_KEY = 'desk-call-media';
export interface DeskCallMedia { mic: boolean; cam: boolean }

/** What the operator last chose in this tab for this call; both on for a call it does not know. */
export function deskCallMedia(callId: string): DeskCallMedia {
  const kept = read(tab, MEDIA_KEY);
  if (kept?.callId !== callId) return { mic: true, cam: true };
  return { mic: kept.mic !== false, cam: kept.cam !== false };
}
export function keepDeskCallMedia(callId: string, media: DeskCallMedia): void {
  write(tab, MEDIA_KEY, { callId, ...media });
}

// ── Waiting calls put away on this desk ─────────────────────────────────────

const PUT_AWAY_KEY = 'desk-calls-put-away';
/**
 * Calls the operator declined for themselves only: they still ring for the
 * others. An id is a waiting call; an offer (`handOverOffer`) is one hand-over
 * of a call in progress, so a later one of the same call is news again.
 */
export function callsPutAway(): string[] {
  const kept = read(tab, PUT_AWAY_KEY);
  return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : [];
}
export function keepCallsPutAway(ids: string[]): void {
  write(tab, PUT_AWAY_KEY, ids.length ? ids.slice(-100) : null);
}

/** One hand-over of a call in progress: the call, and since when it is offered. */
export function handOverOffer(callId: string, since: string | null | undefined): string {
  return `${callId}@${Date.parse(since ?? '') || ''}`;
}

// ── The call this browser is in ─────────────────────────────────────────────

/** Written when a call is opened here and taken away when it is over: what is left after a reload is the call to offer. */
export interface LeftDeskCall { workspaceId: string; slug: string; callId: string }

const CALL_KEY = 'desk-call-open';

export function leftDeskCall(): LeftDeskCall | null {
  const kept = read(browser, CALL_KEY);
  const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
  return kept && text(kept.workspaceId) && text(kept.slug) && text(kept.callId)
    ? { workspaceId: kept.workspaceId, slug: kept.slug, callId: kept.callId }
    : null;
}
export function keepLeftDeskCall({ workspaceId, slug, callId }: LeftDeskCall): void {
  write(browser, CALL_KEY, { workspaceId, slug, callId });
}
/** Only this call's: another one may be on in another tab. */
export function forgetLeftDeskCall(callId: string): void {
  if (leftDeskCall()?.callId === callId) write(browser, CALL_KEY, null);
}
/** Another tab opened a call, or is done with one. */
export function onLeftDeskCall(changed: () => void): () => void {
  const listen = (e: StorageEvent) => { if (e.key === CALL_KEY || e.key === null) changed(); };
  window.addEventListener('storage', listen);
  return () => window.removeEventListener('storage', listen);
}

const lockOf = (callId: string) => `desk-call:${callId}`;

/** This tab has the call open, until the returned function runs or the tab is gone. */
export function holdDeskCall(callId: string): () => void {
  const stop = new AbortController();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  void navigator.locks?.request(lockOf(callId), { signal: stop.signal }, () => held).catch(() => { /* given up while it waited */ });
  return () => { stop.abort(); release(); };
}
/** Whether a tab of this browser has the call open; false where the browser cannot tell. */
export async function deskCallIsHeld(callId: string): Promise<boolean> {
  try {
    const { held } = await navigator.locks.query();
    return !!held?.some((lock) => lock.name === lockOf(callId));
  } catch { return false; }
}
