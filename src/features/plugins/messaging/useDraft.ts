/**
 * What someone changed here and has not saved yet, and saving it.
 *
 * The page mounts a section when its tab is opened and drops it when another
 * one is, so a draft is kept in the query cache, and with it the save that is
 * on its way: going to the guide and back loses neither. Only the changes are
 * kept, text by text. So a save takes nothing back that a colleague saved
 * meanwhile, and what is typed while it runs stays for the next one. Never a
 * credential.
 *
 * It is read from the cache here, not with useQuery, which tells of a change
 * a moment later: a field whose value comes late puts the caret at its end.
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { pluginsApi, type TelegramSettings, type TelegramStatus } from '@/lib/plugins-api';
import { usePluginErrors } from '../pluginErrors';
import { statusAfter } from './useBotConnect';
import { botStatusKey } from './useBotStatus';

/** The messages and the menu are one part, so neither can overwrite the other. */
type DraftPart = 'settings' | 'profile';

/** Some of the values of T, at any depth. */
type Edits<T> = { [K in keyof T]?: T[K] extends object ? Edits<T[K]> : T[K] };
type SettingsEdits = Edits<TelegramSettings>;

interface Draft {
  edits: SettingsEdits | null;
  /** The edits a save is on its way with. */
  sent: SettingsEdits | null;
  /** Why the last save did not work. */
  error: unknown;
}

const NOTHING: Draft = { edits: null, sent: null, error: null };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** `over` laid on `base`, object by object. */
function laidOver<T>(base: T, over: unknown): T {
  if (!isObject(base) || !isObject(over)) return (over ?? base) as T;
  const keys = new Set([...Object.keys(base), ...Object.keys(over)]);
  return Object.fromEntries([...keys].map((key) => [key, laidOver(base[key], over[key])])) as T;
}

/** What of `edits` is not what was sent: changed after it had left. Null when nothing was. */
function changedSince(sent: unknown, edits: unknown): unknown {
  if (!isObject(sent) || !isObject(edits)) return edits === sent ? null : edits;
  const later = Object.entries(edits)
    .map(([key, edit]) => [key, changedSince(sent[key], edit)] as const)
    .filter(([, edit]) => edit !== null);
  return later.length ? Object.fromEntries(later) : null;
}

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The edits, unless what they say is saved already. */
const unsaved = (edits: SettingsEdits | null, saved: TelegramSettings) => (same(laidOver(saved, edits), saved) ? null : edits);

const DRAFT = 'plugin-draft';
const readers = new Set<() => void>();
function subscribe(read: () => void) {
  readers.add(read);
  return () => void readers.delete(read);
}

function useStored(workspaceId: string, provider: string, part: DraftPart) {
  const client = useQueryClient();
  const queryKey = useMemo(() => [DRAFT, provider, workspaceId, part], [provider, workspaceId, part]);
  const read = useCallback(() => client.getQueryData<Draft>(queryKey) ?? NOTHING, [client, queryKey]);
  const write = useCallback(
    (draft: Draft) => {
      // No query watches a draft, so it would be thrown away after a while.
      client.setQueryDefaults([DRAFT], { gcTime: Infinity });
      client.setQueryData(queryKey, draft);
      readers.forEach((tell) => tell());
    },
    [client, queryKey],
  );
  const discard = useCallback(() => write({ ...NOTHING, sent: read().sent }), [read, write]);
  return { draft: useSyncExternalStore(subscribe, read), read, write, discard };
}

/**
 * One part of a messenger's settings while it is edited. `saved` comes from a
 * component that reads the draft too (MessagingPanel, useUnsavedDrafts): after
 * a save the new settings and the draft without its edits are drawn together.
 */
export function useDraft({ workspaceId, provider, name, part, saved }: {
  workspaceId: string;
  provider: string;
  /** The plugin's name in the panel's language. */
  name: string;
  part: DraftPart;
  saved: TelegramSettings;
}) {
  const client = useQueryClient();
  const { words, toastError } = usePluginErrors(name);
  const { draft, read, write, discard } = useStored(workspaceId, provider, part);
  const { edits, error } = draft;
  const saving = draft.sent !== null;
  const values = useMemo(() => laidOver(saved, edits), [saved, edits]);

  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  // Saved after all, by a save whose answer got lost or by a colleague: it is no change any more.
  useEffect(() => {
    if (edits && !saving && !unsaved(edits, saved)) write(NOTHING);
  }, [edits, saving, saved, write]);

  const change = (edit: SettingsEdits) => {
    const before = read();
    const all = laidOver(before.edits ?? {}, edit);
    // While a save is on its way, the text it replaces is a change as well.
    const next = before.sent ? all : unsaved(all, saved);
    write(next ? { ...before, edits: next } : NOTHING);
  };

  /**
   * `send` gets the settings as they are on the server now, with the changes
   * laid over them, and answers what is saved after it. Resolves to whether
   * it worked; why it did not is in `problem`.
   */
  const save = async (send: (next: TelegramSettings, now: TelegramSettings) => Promise<TelegramSettings>): Promise<boolean> => {
    const { edits: sent, sent: running } = read();
    if (!sent || running) return false;
    write({ edits: sent, sent, error: null });
    try {
      const { settings: now = saved } = await pluginsApi.telegramStatus(workspaceId, provider);
      const kept = await send(laidOver(now, sent), now).catch(async (problem: unknown) => {
        const after = (await statusAfter(problem, workspaceId, provider))?.settings;
        if (!after || unsaved(sent, after)) throw problem;
        return after;
      });
      client.setQueryData<TelegramStatus>(botStatusKey(provider, workspaceId), (status) => status && { ...status, settings: kept });
      write({ ...NOTHING, edits: unsaved(changedSince(sent, read().edits) as SettingsEdits | null, kept) });
      return true;
    } catch (problem) {
      const left = unsaved(read().edits, saved);
      write({ ...NOTHING, edits: left, error: left && problem });
      // Its save bar went with the section.
      if (!onPage.current) toastError(problem);
      return false;
    }
  };

  return {
    /** What is saved, with the changes on it. */
    values,
    dirty: saving || !same(values, saved),
    saving,
    problem: error ? words(error) : null,
    change,
    save,
    discard,
  };
}

/** What of this plugin is not saved yet, in whatever section, for whoever is about to leave. */
export function useUnsavedDrafts(workspaceId: string, provider: string) {
  const { draft: settings, discard: discardSettings } = useStored(workspaceId, provider, 'settings');
  const { draft: profile, discard: discardProfile } = useStored(workspaceId, provider, 'profile');
  const discardAll = useCallback(() => {
    discardSettings();
    discardProfile();
  }, [discardSettings, discardProfile]);
  const drafts = [settings, profile];
  return {
    /** Beyond what a save is on its way with. */
    unsaved: drafts.some(({ edits, sent }) => changedSince(sent, edits) !== null),
    saving: drafts.some(({ sent }) => sent !== null),
    discardAll,
  };
}
