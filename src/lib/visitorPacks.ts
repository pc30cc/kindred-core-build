/**
 * A visitor language pack for the dashboard's live previews: the same file
 * the build cuts the widgets' languages from (shared/visitorPacks), each its
 * own chunk, asked for only when a preview speaks that language.
 */
import { useEffect, useState } from 'react';
import { isPackLanguage, visitorLanguage } from '../../shared/visitorLanguages';
import type { VisitorLanguagePackFile } from '../../shared/visitorLanguagePack';

const NONE = { key: '', packs: {} };
const FILES = import.meta.glob<VisitorLanguagePackFile>('../../shared/visitorPacks/*.json', { import: 'default' });

export async function loadVisitorPack(id: string): Promise<VisitorLanguagePackFile | null> {
  const language = visitorLanguage(id);
  const load = language ? FILES[`../../shared/visitorPacks/${language.file}.json`] : undefined;
  return load ? load() : null;
}

/** The packs of those of `ids` that need one, by id (null: it did not load); undefined while one is on its way. */
export function useVisitorPacks(ids: readonly string[]): Record<string, VisitorLanguagePackFile | null> | undefined {
  const key = [...new Set(ids.filter(isPackLanguage).map((id) => visitorLanguage(id)!.id))].join();
  const [loaded, setLoaded] = useState<{ key: string; packs: Record<string, VisitorLanguagePackFile | null> }>(NONE);
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    void Promise.all(key.split(',').map(async (id) => [id, await loadVisitorPack(id).catch(() => null)] as const))
      .then((packs) => { if (live) setLoaded({ key, packs: Object.fromEntries(packs) }); });
    return () => { live = false; };
  }, [key]);
  if (!key) return NONE.packs;
  return loaded.key === key ? loaded.packs : undefined;
}

/** One language's pack: undefined while it loads, null for a built-in language and one that did not load. */
export function useVisitorPack(id: string | null | undefined): VisitorLanguagePackFile | null | undefined {
  const packs = useVisitorPacks(id ? [id] : []);
  return packs && (packs[visitorLanguage(id)?.id ?? ''] ?? null);
}
