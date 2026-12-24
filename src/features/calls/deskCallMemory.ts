/**
 * What this browser remembers of the Live Desk's calls over a reload. Never a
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
