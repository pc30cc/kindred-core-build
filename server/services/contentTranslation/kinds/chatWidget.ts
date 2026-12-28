/**
 * The chat widget's own texts, home cards, topics and example questions, as
 * its visitors get them: with the plan applied, and of the template it wears
 * (the platform's default topics too, when the workspace has none of its own).
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { CHAT_TEMPLATE_LIMITS, type ChatTemplateOptions } from '../../../../shared/chatTemplateCatalog.js';
import { HOME_CARD_LIMITS, readHomeCards } from '../../../../shared/widgetHomeCards.js';
import { isAuthoredWidgetText } from '../../../../shared/widgetTextDefaults.js';
import { visitorLanguage } from '../../../../shared/visitorLanguages.js';
import { getPlatformEditionOrNull } from '../../platformRegion.js';
import { getWidgetPlatformSnapshot, resolveEffectiveChatTemplate, type WidgetSettingsRow } from '../../widget/configSnapshot.js';
import { applyWidgetEntitlementsToSettings, resolveWidgetEntitlements, type WidgetEntitlements } from '../../widget/entitlements.js';
import { labelItemId } from '../hash.js';
import { originalOf, type MapOriginal } from '../originals.js';
import { registerContentKind, type ContentText } from '../registry.js';

const FIELDS = 'contentTranslation.fields';
const APPEARANCE = 'widget?tab=appearance';

/** The settings as stored, without what the plan does not give; null = no widget yet. */
async function widgetSettings(config: ServerConfig, workspaceId: string): Promise<WidgetSettingsRow | null> {
  return (await settingsAndPlan(config, workspaceId)).row;
}
async function settingsAndPlan(config: ServerConfig, workspaceId: string): Promise<{ row: WidgetSettingsRow | null; entitlements: WidgetEntitlements }> {
  const [{ data, error }, entitlements] = await Promise.all([
    getServiceClient(config).from('widget_settings').select('*').eq('workspace_id', workspaceId).maybeSingle(),
    resolveWidgetEntitlements(config, workspaceId),
  ]);
  if (error) throw new Error(`reading the widget's settings: ${error.message}`);
  return { row: data ? applyWidgetEntitlementsToSettings(data, entitlements) : null, entitlements };
}

/** The workspace's own language, which its texts are in. */
export async function workspaceLanguage(config: ServerConfig, workspaceId: string): Promise<string | null> {
  const { data, error } = await getServiceClient(config).from('widget_settings').select('locale').eq('workspace_id', workspaceId).maybeSingle();
  if (error) throw new Error(`reading the widget's language: ${error.message}`);
  return languageOf(data as { locale?: unknown } | null);
}
const languageOf = (row: { locale?: unknown } | null): string | null => visitorLanguage(row?.locale)?.id ?? null;

registerContentKind({
  id: 'widget_text',
  screen: (_item, field) => (['offline', 'label_online', 'label_offline'].includes(field) ? 'widget?tab=availability' : APPEARANCE),
  async list({ config, workspaceId }) {
    const row = await widgetSettings(config, workspaceId);
    if (!row) return { texts: [] };
    const texts: ContentText[] = [];
    const add = (field: string, source: unknown, max: number, format: ContentText['format'], label: string) => {
      if (typeof source === 'string' && source.trim()) texts.push({ itemId: '', field, source, max, format, label: { key: `${FIELDS}.${label}` } });
    };
    const addMap = (field: string, original: MapOriginal | null, max: number, format: ContentText['format'], label: string) => {
      if (original) texts.push({ itemId: '', field, ...original, max, format, label: { key: `${FIELDS}.${label}` } });
    };
    // A seed of an old row is nobody's text: visitors read the built-in one in their language.
    if (isAuthoredWidgetText(row.welcome_message, 'welcome')) add('welcome', row.welcome_message, 2_000, 'text', 'welcome');
    add('reply_time', row.reply_time_text, 500, 'text', 'replyTime');
    add('placeholder', row.placeholder_text, 500, 'label', 'placeholder');
    add('launcher_label', row.fab_label, 100, 'label', 'launcherLabel');
    const languages = [languageOf(row)];
    addMap('offline', originalOf(row.offline_message_localized, languages, row.offline_message), 2_000, 'text', 'offlineMessage');
    const labels = (row.availability_labels ?? {}) as Record<string, { online?: unknown; offline?: unknown } | null>;
    for (const [state, label] of [['online', 'onlineLabel'], ['offline', 'offlineLabel']] as const) {
      addMap(`label_${state}`, originalOf(Object.fromEntries(Object.entries(labels).map(([l, words]) => [l, words?.[state]])), languages), 100, 'label', label);
    }
    return { texts };
  },
});

registerContentKind({
  id: 'home_card',
  screen: () => APPEARANCE,
  async list({ config, workspaceId, itemId }) {
    const row = await widgetSettings(config, workspaceId);
    const parts = [['title', HOME_CARD_LIMITS.title, 'label', 'cardTitle'], ['text', HOME_CARD_LIMITS.text, 'text', 'cardText'], ['alt', HOME_CARD_LIMITS.text, 'text', 'cardAlt']] as const;
    return {
      texts: readHomeCards(row?.home_cards, workspaceId).filter((card) => !itemId || card.id === itemId).flatMap((card) => parts.flatMap(([field, max, format, label]): ContentText[] => {
        const original = originalOf((card as unknown as Record<string, unknown>)[field], [languageOf(row)]);
        return original ? [{ itemId: card.id, field, ...original, max, format, label: { key: `${FIELDS}.${label}` } }] : [];
      })),
    };
  },
});

/** The template's options visitors get now: the workspace's own topics and examples, else the platform's. */
export async function chatTemplateOptions(config: ServerConfig, workspaceId: string): Promise<ChatTemplateOptions> {
  const [{ row, entitlements }, platform, edition] = await Promise.all([settingsAndPlan(config, workspaceId), getWidgetPlatformSnapshot(config), getPlatformEditionOrNull(config)]);
  return row ? resolveEffectiveChatTemplate(platform, edition, row, entitlements).options : {};
}

/** One of each: two topics with one label are one text. */
const distinct = (texts: ContentText[], itemId: string | undefined): ContentText[] => {
  const seen = new Set<string>();
  return texts.filter((t) => {
    const key = `${t.itemId} ${t.field}`;
    return (!itemId || t.itemId === itemId) && !seen.has(key) && !!seen.add(key);
  });
};

registerContentKind({
  id: 'topic',
  screen: () => APPEARANCE,
  async list({ config, workspaceId, itemId }) {
    const { topics = [] } = await chatTemplateOptions(config, workspaceId);
    return {
      texts: distinct(topics.flatMap((topic): ContentText[] => {
        const common = { itemId: labelItemId(topic.label), max: CHAT_TEMPLATE_LIMITS.topicLabel, format: 'label' as const };
        return [
          { ...common, field: 'label', source: topic.label, label: { key: `${FIELDS}.topicLabel` } },
          ...(topic.fallback ? [{ ...common, field: 'fallback', source: topic.fallback, label: { key: `${FIELDS}.topicFallback` } }] : []),
        ];
      }), itemId),
    };
  },
});

registerContentKind({
  id: 'ask_example',
  screen: () => APPEARANCE,
  async list({ config, workspaceId, itemId }) {
    const { askExamples = [] } = await chatTemplateOptions(config, workspaceId);
    return {
      texts: distinct(askExamples.map((source) => ({
        itemId: labelItemId(source), field: 'text', source, max: CHAT_TEMPLATE_LIMITS.askExample, format: 'label', label: { key: `${FIELDS}.askExample` },
      })), itemId),
    };
  },
});
