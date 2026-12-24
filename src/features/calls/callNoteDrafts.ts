/**
 * What an operator has typed for a call and not saved yet. It outlives the
 * panels that show it: the call goes on while they open another page, and its
 * details and its wrap-up both draw the notes. In memory only, and dropped at
 * sign-out (DeskCallProvider).
 */
import { useCallback, useSyncExternalStore } from 'react';

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function noteDraftOf(callId: string): string {
  return drafts.get(callId) ?? '';
}

export function setNoteDraft(callId: string, text: string): void {
  if (text) drafts.set(callId, text);
  else drafts.delete(callId);
  changed();
}

export function dropNoteDrafts(): void {
  drafts.clear();
  changed();
}

export function useNoteDraft(callId: string): [string, (text: string) => void] {
  const draft = useSyncExternalStore(subscribe, () => noteDraftOf(callId));
  const setDraft = useCallback((text: string) => setNoteDraft(callId, text), [callId]);
  return [draft, setDraft];
}
