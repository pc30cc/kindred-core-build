/**
 * The languages the workspace's own texts can be in (docs/visitor-widget/
 * P2D.md §4): the ones its widget offers visitors NOW. A language the Super
 * Admin has in preview is not one, whoever asks.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { visitorLanguage, visitorLanguagesOn, widgetOfferedLanguages, type VisitorLanguagePolicy } from '../../../shared/visitorLanguages.js';
import { getPlatformAllowedLocales, getPlatformEdition, getPlatformEditionOrNull } from '../platformRegion.js';
import { getWidgetPlatformSnapshot, getWorkspaceWidgetSnapshot, visitorLanguagePolicyOf } from '../widget/configSnapshot.js';
import { isVisitorLanguageShipped, isWidgetLanguagesColumnMissing, readEditionVisitorLanguages } from '../widget/visitorLanguages.js';

type LanguageSettings = Parameters<typeof widgetOfferedLanguages>[1];

function offered(policy: VisitorLanguagePolicy, workspace: LanguageSettings, region: readonly string[]): string[] {
  return visitorLanguagesOn(policy) ? widgetOfferedLanguages(policy, workspace, isVisitorLanguageShipped) : [...region];
}

/**
 * For an editor, read fresh: the languages to translate into, in the
 * platform's order, and the workspace's own (the language its texts are in
 * unless an item says another), null when it is not known.
 */
export async function contentLanguages(config: ServerConfig, workspaceId: string): Promise<{ languages: string[]; sourceLanguage: string | null }> {
  const settingsOf = (columns: string) =>
    getServiceClient(config).from('widget_settings').select(columns).eq('workspace_id', workspaceId).maybeSingle();
  const [settings, { policy }, region] = await Promise.all([
    settingsOf('locale, widget_language, widget_languages'),
    getPlatformEdition(config).then((edition) => readEditionVisitorLanguages(config, edition)),
    getPlatformAllowedLocales(config),
  ]);
  let { data, error } = settings;
  if (error && isWidgetLanguagesColumnMissing(error)) ({ data, error } = await settingsOf('locale, widget_language'));
  if (error) throw new Error(`reading the widget's languages: ${error.message}`);
  const row = data as ({ locale?: unknown } & NonNullable<LanguageSettings>) | null;
  // `locale` is 'en' until somebody sets it: where the edition has one language of its own (Iran), the texts are in that one.
  const locale = visitorLanguage(row?.locale)?.id ?? null;
  const sourceLanguage = region.length === 1 && locale !== region[0] ? region[0] : locale;
  return { languages: offered(policy, row, region), sourceLanguage };
}

/**
 * For a visitor's request that names its language (`?locale=`), from the
 * cached snapshots: the registry id when the widget offers it now, else null
 * and the answer is the originals'. Exact: `de-AT` is no language of a widget.
 * Never throws.
 */
export async function visitorContentLanguage(config: ServerConfig, workspaceId: string, asked: unknown): Promise<string | null> {
  const id = typeof asked === 'string' ? visitorLanguage(asked.slice(0, 35))?.id : undefined;
  if (!id) return null;
  try {
    const [snap, platform, edition, region] = await Promise.all([
      getWorkspaceWidgetSnapshot(config, workspaceId), getWidgetPlatformSnapshot(config), getPlatformEditionOrNull(config), getPlatformAllowedLocales(config),
    ]);
    return offered(visitorLanguagePolicyOf(platform, edition), snap.settings as LanguageSettings, region).includes(id) ? id : null;
  } catch {
    return null;
  }
}
