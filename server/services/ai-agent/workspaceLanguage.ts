/**
 * AI Agent — the workspace's own language in the Iranian edition.
 *
 * WebYar's AI answers in Persian, whatever the visitor writes in (owner,
 * 2026-12-27). A workspace is Persian there (migration 449); one whose own
 * language (workspaces.default_locale) is set to English or Turkish is a shop
 * in that language, and its AI answers in it, whatever the visitor writes in.
 * App Review's sample shop is one, and its review notes say so. Nothing here
 * looks at who is signed in.
 *
 * Outside the Iranian edition the rule does not exist: RESPOK answers in the
 * visitor's language (replyLanguage.ts).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { getPlatformAllowedLocales, getPlatformEditionOrNull } from '../platformRegion.js';

/** The languages beside Persian the AI's texts and rules exist in. */
const OTHER_LOCALES = ['en', 'tr'];

/**
 * The language this workspace's visitors are answered in when it is another
 * than the region's, else null (the caller's own rule applies, unchanged).
 * `workspaceLocale` is read here when the caller does not have it. Never
 * throws: what cannot be read is the region's language.
 */
export async function workspaceLocaleBeyondRegion(
  config: ServerConfig,
  workspaceId: string,
  workspaceLocale?: string | null,
): Promise<string | null> {
  try {
    const platform = await getPlatformAllowedLocales(config);
    if (platform.length !== 1 || platform[0] !== 'fa') return null;
    // RESPOK with Persian as its one active language stays in it.
    if (await getPlatformEditionOrNull(config) !== 'iran') return null;
    let own: unknown = workspaceLocale;
    if (own === undefined) {
      const { data } = await getServiceClient(config)
        .from('workspaces').select('default_locale').eq('id', workspaceId).maybeSingle();
      own = (data as { default_locale?: unknown } | null)?.default_locale;
    }
    const base = String(own ?? '').trim().toLowerCase().split(/[-_]/)[0];
    return OTHER_LOCALES.includes(base) ? base : null;
  } catch {
    return null;
  }
}
