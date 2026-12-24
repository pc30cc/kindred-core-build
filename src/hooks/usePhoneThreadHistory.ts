/**
 * The open conversation and the browser's Back, on the small layout, where
 * the thread takes the list's place: opening one adds one history entry and
 * Back closes it. On the wide layout, where both are on screen, nothing here
 * touches the history.
 *
 * The entry says which conversation it shows and how many entries lie between
 * it and the list (`depth`): one, or more when a link opened another
 * conversation over it, or none when a link opened it from another page.
 * Closing it on the page goes back by that many, so nothing is left behind
 * that Back would have to pass twice; the address the page had by then (its
 * tab and filters) stays.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

const KEY = 'inboxThread';
interface ThreadEntry { id: string; depth: number }

function entryOf(state: unknown): ThreadEntry | null {
  const entry = (state as Record<string, unknown> | null)?.[KEY] as Partial<ThreadEntry> | undefined;
  return entry && typeof entry.id === 'string' ? { id: entry.id, depth: Number(entry.depth) || 0 } : null;
}

export function usePhoneThreadHistory({ phone, threadId, onOpen, onClose }: {
  /** The layout; undefined while it is not known yet. */
  phone: boolean | undefined;
  /** The conversation that covers the list, null while the list shows. */
  threadId: string | null;
  /** Back (or forward, or a reload) came to an entry that shows this one. */
  onOpen: (id: string) => void;
  /** … to one that shows the list. */
  onClose: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const arrivedBy = useNavigationType();
  const { pathname, search, state, key } = location;
  const entry = useMemo(() => entryOf(state), [state]);
  const seen = useRef<{ key: string; depth: number } | null>(null);
  /** A step of our own is on its way; `search` is the address to keep at its end. */
  const step = useRef<{ search: string | null } | null>(null);
  /** Opened from the entry, not on screen yet. */
  const opening = useRef<string | null>(null);

  useEffect(() => {
    if (phone === undefined) return;
    // A link (`?c=`): the page puts its conversation in this entry (linkState).
    if (new URLSearchParams(search).has('c')) return;
    if (opening.current === threadId) opening.current = null;
    if (seen.current?.key !== key) {
      const own = step.current;
      step.current = null;
      const before = seen.current;
      seen.current = { key, depth: entry?.depth ?? 0 };
      if (phone && own?.search != null && own.search !== search && !entry) {
        step.current = { search: null };
        navigate({ pathname, search: own.search }, { replace: true });
        return;
      }
      if (phone && !own) {
        if (entry && entry.id !== threadId) {
          opening.current = entry.id;
          onOpen(entry.id);
          return;
        }
        if (!entry && threadId && before) {
          onClose();
          return;
        }
      }
    }
    if (!phone || step.current || opening.current) return;
    if (threadId) {
      if (entry?.id === threadId) return;
      step.current = { search: null };
      navigate({ pathname, search }, { replace: !!entry, state: { [KEY]: { id: threadId, depth: entry?.depth ?? 1 } } });
    } else if (entry) {
      step.current = { search };
      if (entry.depth > 0) navigate(-entry.depth);
      else navigate({ pathname, search }, { replace: true });
    }
  }, [key, pathname, search, entry, threadId, phone, navigate, onOpen, onClose]);

  /** The state of the entry a link opened this conversation in. */
  const linkState = useCallback((id: string) => {
    if (!phone) return undefined;
    const from = seen.current;
    const depth = !from ? 0 : from.depth + (arrivedBy === 'PUSH' ? 1 : 0);
    return { [KEY]: { id, depth } };
  }, [phone, arrivedBy]);

  /** What a change of the address keeps with its entry. */
  const keepState = useRef(state);
  keepState.current = state;
  return { linkState, keepState };
}
