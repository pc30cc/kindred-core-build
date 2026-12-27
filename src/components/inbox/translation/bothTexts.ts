/**
 * Whether a translated message shows both of its texts or one at a time: this
 * person's own choice, both until they say otherwise (docs/visitor-widget/
 * P2B.md §9.2). Kept as the panel's text size is (src/lib/ui-preferences.ts):
 * in this browser, for this account, in every conversation.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { useAuth } from '@/features/auth/AuthContext';

type Choice = 'both' | 'one';
const keyOf = (userId: string | undefined) => `inbox.translatedTexts.${userId || 'anon'}`;

/** The choices this browser would not keep: they stand while the tab is open. */
const unkept = new Map<string, Choice>();
const listeners = new Set<() => void>();

function read(key: string): boolean {
  let kept: string | null | undefined;
  try {
    kept = window.localStorage.getItem(key);
  } catch { /* storage is blocked */ }
  return (kept ?? unkept.get(key)) !== 'one';
}

function keep(key: string, choice: Choice): void {
  try {
    window.localStorage.setItem(key, choice);
    unkept.delete(key);
  } catch {
    unkept.set(key, choice);
  }
  listeners.forEach((listener) => listener());
}

/** A choice made in another tab is followed here too. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useBothTexts(): { both: boolean; showBoth: (both: boolean) => void } {
  const key = keyOf(useAuth().user?.id);
  const both = useSyncExternalStore(subscribe, () => read(key));
  const showBoth = useCallback((next: boolean) => keep(key, next ? 'both' : 'one'), [key]);
  return { both, showBoth };
}
