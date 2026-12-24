/**
 * The draft of a page that edits one stored settings row (Super Admin → the
 * apps' pages):
 *
 *   - a newer row read behind the page (another admin's save, a value another
 *     endpoint owns, a refetch) updates every field but those changed here and
 *     not saved yet;
 *   - a save sends only the fields changed here, so nothing somebody else
 *     saved meanwhile is written back;
 *   - after a save, what was sent takes the server's normalized value and what
 *     was typed while it ran stays, waiting for its own save.
 *
 * `serverOwned` names the fields the page never edits: always as stored.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hashKey } from '@tanstack/react-query';

/** By value, whatever the order of an object's keys. */
const same = (a: unknown, b: unknown) => hashKey([a]) === hashKey([b]);

const keysOf = <T extends object>(value: T) => Object.keys(value) as Array<keyof T>;

/** `next`, with the fields of `draft` that were changed since `base`. */
function keepChanges<T extends object>(draft: T, base: T, next: T, serverOwned: ReadonlyArray<keyof T>): T {
  const merged = { ...next };
  for (const key of keysOf(draft)) {
    if (!serverOwned.includes(key) && !same(draft[key], base[key])) merged[key] = draft[key];
  }
  return merged;
}

export function useSettingsDraft<T extends object>(stored: T | undefined, serverOwned: ReadonlyArray<keyof T>) {
  const [draft, setDraft] = useState<T | null>(null);
  const adopted = useRef<T | undefined>(undefined);
  const owned = useRef(serverOwned);

  useEffect(() => {
    if (!stored) return;
    const base = adopted.current;
    adopted.current = stored;
    setDraft((previous) => (previous && base ? keepChanges(previous, base, stored, owned.current) : stored));
  }, [stored]);

  /** The fields changed here: what a save sends. */
  const changes = useMemo(() => {
    const out: Partial<T> = {};
    if (!draft || !stored) return out;
    for (const key of keysOf(draft)) {
      if (!owned.current.includes(key) && !same(draft[key], stored[key])) out[key] = draft[key];
    }
    return out;
  }, [draft, stored]);

  const set = useCallback((patch: Partial<T>) => setDraft((previous) => (previous ? { ...previous, ...patch } : previous)), []);

  /** After a save: `sent` is the draft it was made from, `answer` the row the server stored. */
  const adoptSaved = useCallback((sent: T, answer: T) => {
    adopted.current = answer;
    setDraft((previous) => (previous ? keepChanges(previous, sent, answer, owned.current) : answer));
  }, []);

  const discard = useCallback(() => { if (stored) setDraft(stored); }, [stored]);

  return { draft, set, changes, dirty: Object.keys(changes).length > 0, adoptSaved, discard };
}
