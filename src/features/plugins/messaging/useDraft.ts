/**
 * What someone changed here and has not saved yet.
 *
 * The page mounts a section when its tab is opened and drops it when another
 * one is, so a draft is kept in the query cache: going to the guide and back
 * loses nothing. Only the changes are kept, text by text, so what a colleague
 * saves meanwhile stays. Never a credential.
 *
 * It is read from the cache here, not with useQuery, which tells of a change
 * a moment later: a field whose value comes late puts the caret at its end.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';

export type DraftPart = 'settings' | 'profile';

/** Some of the values of T, at any depth. */
export type Edits<T> = { [K in keyof T]?: T[K] extends object ? Edits<T[K]> : T[K] };

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;

/** `over` laid on `base`, object by object. */
function laidOver(base: unknown, over: unknown): unknown {
  if (!isObject(base) || !isObject(over)) return over === undefined ? base : over;
  const keys = new Set([...Object.keys(base), ...Object.keys(over)]);
  return Object.fromEntries([...keys].map((key) => [key, laidOver(base[key], over[key])]));
}

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const DRAFT = 'plugin-draft';
const readers = new Set<() => void>();
function subscribe(read: () => void) {
  readers.add(read);
  return () => void readers.delete(read);
}

function useEdits<T>(workspaceId: string, provider: string, part: DraftPart) {
  const client = useQueryClient();
  const queryKey = useMemo(() => [DRAFT, provider, workspaceId, part], [provider, workspaceId, part]);
  const edits = useSyncExternalStore(subscribe, () => client.getQueryData<Edits<T>>(queryKey) ?? null);
  const setEdits = useCallback(
    (next: Edits<T> | null) => {
      // No query watches a draft, so it would be thrown away after a while.
      client.setQueryDefaults([DRAFT], { gcTime: Infinity });
      client.setQueryData(queryKey, next);
      readers.forEach((read) => read());
    },
    [client, queryKey],
  );
  return [edits, setEdits] as const;
}

export function useDraft<T extends object>(workspaceId: string, provider: string, part: DraftPart, saved: T) {
  const [edits, setEdits] = useEdits<T>(workspaceId, provider, part);
  const values = useMemo(() => laidOver(saved, edits ?? {}) as T, [saved, edits]);
  return {
    /** What is saved, with the changes on it. */
    values,
    dirty: !same(values, saved),
    change: (edit: Edits<T>) => {
      const next = laidOver(edits ?? {}, edit) as Edits<T>;
      setEdits(same(laidOver(saved, next), saved) ? null : next);
    },
    discard: () => setEdits(null),
  };
}

/** Whether a section of this plugin has unsaved changes, for whoever is about to leave. */
export function useUnsavedDrafts(workspaceId: string, provider: string) {
  const [settings, setSettings] = useEdits(workspaceId, provider, 'settings');
  const [profile, setProfile] = useEdits(workspaceId, provider, 'profile');
  const discardAll = useCallback(() => {
    setSettings(null);
    setProfile(null);
  }, [setSettings, setProfile]);
  return { unsaved: settings !== null || profile !== null, discardAll };
}
