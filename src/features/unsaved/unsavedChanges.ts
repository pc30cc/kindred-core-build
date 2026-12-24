/**
 * What the person has typed and not saved yet, on whichever page holds it.
 *
 * A page with a Save button calls `useUnsavedChanges(dirty)`: while `dirty`
 * is true, leaving asks first. The browser asks on a reload or when the tab
 * is closed; `UnsavedChangesGate` asks on a menu item, a link and the
 * browser's Back, and before what else would drop the text (`askFirst`: a
 * sign-out by hand, another tab of the page). Pages that save on their own
 * never call it.
 */
import { useCallback, useEffect, useRef } from 'react';

const holders = new Set<object>();

export const hasUnsavedChanges = () => holders.size > 0;

/** The gate's question; null where no gate is on the screen. */
let ask: ((go: () => void) => void) | null = null;
export function answerWith(question: typeof ask): void {
  ask = question;
}

/** Runs `go`: at once, or once the person chooses to leave what they have not saved. */
export function askFirst(go: () => void): void {
  if (ask && hasUnsavedChanges()) ask(go);
  else go();
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '';
/** `v` without its empty fields, in one order of keys. */
function filled(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(filled);
  if (typeof v !== 'object' || v === null) return isEmpty(v) ? undefined : v;
  const fields = Object.entries(v).map(([k, x]) => [k, filled(x)] as const).filter(([, x]) => x !== undefined);
  return fields.length ? Object.fromEntries(fields.sort(([a], [b]) => (a < b ? -1 : 1))) : undefined;
}
/** The same to the person: a field emptied again is one that never had a value. */
export const sameInput = (a: unknown, b: unknown): boolean => JSON.stringify(filled(a)) === JSON.stringify(filled(b));

/** The session itself changes (another account, the end of "Login as user"): nothing holds the page back. */
export function leaveFreely(): void {
  holders.clear();
}

/** Returns `saved`: called by a page that leaves right after its save, before the next render. */
export function useUnsavedChanges(dirty: boolean): () => void {
  const holder = useRef({}).current;
  useEffect(() => {
    if (!dirty) return;
    holders.add(holder);
    const ask = (e: BeforeUnloadEvent) => {
      if (!holders.has(holder)) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => {
      holders.delete(holder);
      window.removeEventListener('beforeunload', ask);
    };
  }, [dirty, holder]);
  return useCallback(() => { holders.delete(holder); }, [holder]);
}
