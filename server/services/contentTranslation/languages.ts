/**
 * The languages the workspace's own texts can be in (docs/visitor-widget/
 * P2D.md §4): the ones its widget offers visitors NOW, which on a plan without
 * visitor languages are the region's. A language the Super Admin has in
 * preview is not one, whoever asks.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { NO_VISITOR_LANGUAGE_POLICY, visitorLanguage, visitorLanguagesOn, widgetOfferedLanguages, type VisitorLanguagePolicy } from '../../../shared/visitorLanguages.js';
import { getPlatformAllowedLocales, getPlatformEdition, getPlatformEditionOrNull } from '../platformRegion.js';
import { getWidgetPlatformSnapshot, getWorkspaceWidgetSnapshot, visitorLanguagePolicyOf } from '../widget/configSnapshot.js';
import { resolveWidgetCapability } from '../widget/entitlements.js';
import { WIDGET_VISITOR_LANGUAGES_KEY } from '../../../shared/visitorWidgetPlanKeys.js';
import { isVisitorLanguageShipped, isWidgetLanguagesColumnMissing, readEditionVisitorLanguages } from '../widget/visitorLanguages.js';

type LanguageSettings = Parameters<typeof widgetOfferedLanguages>[1];

function offered(policy: VisitorLanguagePolicy, workspace: LanguageSettings, region: readonly string[]): string[] {
  return visitorLanguagesOn(policy) ? widgetOfferedLanguages(policy, workspace, isVisitorLanguageShipped) : [...region];
}

/**
 * The language a workspace writes its texts in. `locale` is 'en' until somebody
 * sets it: where the edition has one language of its own (Iran), they are in
 * that one.
 */
export function ownLanguageOf(locale: unknown, region: readonly string[]): string | null {
  const own = visitorLanguage(locale as string | null | undefined)?.id ?? null;
  return region.length === 1 && own !== region[0] ? region[0] : own;
}

/**
 * For an editor, read fresh: the languages to translate into, in the
 * platform's order, and the workspace's own (the language its texts are in
 * unless an item says another), null when it is not known.
 */
export async function contentLanguages(config: ServerConfig, workspaceId: string): Promise<{ languages: string[]; sourceLanguage: string | null }> {
  const settingsOf = (columns: string) =>
    getServiceClient(config).from('widget_settings').select(columns).eq('workspace_id', workspaceId).maybeSingle();
  const [settings, { policy }, region, planned] = await Promise.all([
    settingsOf('locale, widget_language, widget_languages'),
    getPlatformEdition(config).then((edition) => readEditionVisitorLanguages(config, edition)),
    getPlatformAllowedLocales(config),
    resolveWidgetCapability(config, workspaceId, WIDGET_VISITOR_LANGUAGES_KEY, () => { throw new Error('the plan cannot be read'); }),
  ]);
  let { data, error } = settings;
  if (error && isWidgetLanguagesColumnMissing(error)) ({ data, error } = await settingsOf('locale, widget_language'));
  if (error) throw new Error(`reading the widget's languages: ${error.message}`);
  const row = data as ({ locale?: unknown } & NonNullable<LanguageSettings>) | null;
  return { languages: offered(planned ? policy : NO_VISITOR_LANGUAGE_POLICY, row, region), sourceLanguage: ownLanguageOf(row?.locale, region) };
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
    return offered(visitorLanguagePolicyOf(platform, edition, snap.entitlements), snap.settings as LanguageSettings, region).includes(id) ? id : null;
  } catch {
    return null;
  }
}
