/** The translations page's first answer: how many texts there are, per kind, language and state (docs/visitor-widget/P2D.md §8). No text in it. */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { CONTENT_KINDS, contentTranslationStatus, type ContentTranslationsOverview } from '../../../shared/contentTranslation.js';
import { resolveWidgetCapability, type WIDGET_CAPABILITY_KEYS } from '../widget/entitlements.js';
import { contentTranslationPlan, mayEditKind, mayPublishKind, type ContentRights } from './access.js';
import { allTexts } from './edit.js';
import { sourceHash } from './hash.js';
import { contentLanguages } from './languages.js';
import { contentKind } from './registry.js';
import { CONTENT_TRANSLATIONS_TABLE, ContentSchemaMissingError, allRows, rowHalves } from './store.js';
import './kinds/index.js';

type StateRow = { kind: string; item_id: string; field: string; language: string; draft_state: 'generated' | 'reviewed' | null; draft_source_hash: string | null; published_source_hash: string | null };

const keyOf = (kind: string, itemId: string, field: string, language: string) => `${kind}\u0000${itemId}\u0000${field}\u0000${language}`;

export async function contentTranslationsOverview(config: ServerConfig, workspaceId: string, rights: ContentRights): Promise<ContentTranslationsOverview> {
  const stateRows = allRows<StateRow>('reading translations', (from, to) => getServiceClient(config)
    .from(CONTENT_TRANSLATIONS_TABLE)
    .select('kind, item_id, field, language, draft_state, draft_source_hash, published_source_hash')
    .eq('workspace_id', workspaceId).order('id').range(from, to))
    .then((rows) => ({ ready: true, rows }), (err) => {
      if (err instanceof ContentSchemaMissingError) return { ready: false, rows: [] as StateRow[] };
      throw err;
    });
  const [{ plan, ai }, { languages, sourceLanguage }, { ready, rows }] = await Promise.all([
    contentTranslationPlan(config, workspaceId), contentLanguages(config, workspaceId), stateRows,
  ]);
  const byKey = new Map(rows.map((r) => [keyOf(r.kind, r.item_id, r.field, r.language), r]));

  const kinds = await Promise.all(CONTENT_KINDS.map(async ({ id }): Promise<ContentTranslationsOverview['kinds'][number] | null> => {
    const kind = contentKind(id);
    if (!kind || !mayEditKind(rights, kind.info)) return null;
    const planKey = kind.info.planKey as (typeof WIDGET_CAPABILITY_KEYS)[number] | undefined;
    if (planKey && !(await resolveWidgetCapability(config, workspaceId, planKey))) return null;
    const texts = await allTexts(config, workspaceId, kind);
    if (!texts.length) return null;
    const counts: ContentTranslationsOverview['kinds'][number]['counts'] = Object.fromEntries(languages.map((l) => [l, {}]));
    for (const text of texts) {
      const hash = text.sourceHash ?? sourceHash(text.source ?? '');
      for (const language of languages) {
        const status = contentTranslationStatus({
          row: rowHalves(byKey.get(keyOf(id, text.itemId, text.field, language))), sourceHash: hash, language,
          sourceLanguage: text.sourceLanguage ?? sourceLanguage, own: !!text.own?.[language],
        });
        counts[language][status] = (counts[language][status] ?? 0) + 1;
      }
    }
    return { id, group: kind.info.group, can_publish: mayPublishKind(rights, kind.info), total: texts.length, counts };
  }));
  return { ready, allowed: plan === 'on', ai: ai === 'on', languages, source_language: sourceLanguage, kinds: kinds.filter((k) => k !== null) };
}
