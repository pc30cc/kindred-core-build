/** Smart engagement: the words visitors get, those of a rule's published version (a paused rule has them too). */
import { getServiceClient } from '../../../supabase.js';
import { originalOf, wordsByBase } from '../originals.js';
import { registerContentKind, type ContentText } from '../registry.js';
import { workspaceLanguage } from './chatWidget.js';

const PARTS = [['title', 'title', 80, 'label', 'smartTitle'], ['body', 'body', 400, 'template', 'smartBody'], ['cta', 'cta_label', 40, 'label', 'smartCta']] as const;

type Rule = { id: string; name: string | null; published_content_config: { default_locale?: string; locales?: Record<string, Record<string, unknown> | null> } | null };

registerContentKind({
  id: 'smart_rule',
  screen: () => 'widget?tab=smart',
  async list({ config, workspaceId, itemId }) {
    let query = getServiceClient(config).from('widget_smart_rules').select('id, name, published_content_config')
      .eq('workspace_id', workspaceId).in('status', ['active', 'paused']).gt('published_version', 0);
    if (itemId) query = query.eq('id', itemId);
    const [{ data, error }, language] = await Promise.all([
      query.order('published_priority', { ascending: false, nullsFirst: false }).order('id', { ascending: true }), workspaceLanguage(config, workspaceId),
    ]);
    if (error) throw new Error(`reading smart rules: ${error.message}`);
    return {
      texts: ((data ?? []) as unknown as Rule[]).flatMap((rule) => PARTS.flatMap(([field, key, max, format, label]): ContentText[] => {
        const content = rule.published_content_config;
        const words = Object.fromEntries(Object.entries(content?.locales ?? {}).map(([l, w]) => [l, w?.[key]]));
        const original = originalOf(words, [language, content?.default_locale]);
        return original ? [{
          itemId: rule.id, field, ...original, own: wordsByBase(original.own), max, format,
          label: { key: `contentTranslation.fields.${label}`, params: { name: rule.name ?? '' } },
        }] : [];
      })),
    };
  },
});
