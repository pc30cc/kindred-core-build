/**
 * What the person has typed and not saved yet, on whichever page holds it.
 *
 * A page with a Save button calls `useUnsavedChanges(dirty)`: while `dirty`
 * is true, leaving asks first. The browser asks on a reload or when the tab
 * is closed; `UnsavedChangesGate` asks on a menu item, a link and the
 * browser's Back. Pages that save on their own never call it.
 */
import { useCallback, useEffect, useRef } from 'react';

const holders = new Set<object>();

export const hasUnsavedChanges = () => holders.size > 0;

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
