/**
 * The help center's articles and categories. Read by the visitor's routes per
 * request (services/knowledge-base/contentOverlay.ts), never with the widget's
 * settings: an article is long.
 *
 * An article the plan has locked is read-only and hidden from visitors
 * (services/knowledge-base/locks.ts), so it is not listed; an archived one only
 * when it is asked for by itself.
 */
import type { ServerConfig } from '../../../config.js';
import { selectInChunks } from '../../../lib/chunkedIn.js';
import { getServiceClient } from '../../../supabase.js';
import { visitorLanguage } from '../../../../shared/visitorLanguages.js';
import { applyKbUnlockedFilter, resolveKbLock } from '../../knowledge-base/locks.js';
import { sourceHash } from '../hash.js';
import { registerContentKind, type ContentText } from '../registry.js';
import { allRows, contentDbError, isContentSchemaMissing } from '../store.js';

/** A row's id as it is stored; another spelling of it is no item. */
export const ROW_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FIELDS = 'contentTranslation.fields';
const languageOf = (locale: string | null) => visitorLanguage(locale)?.id;

interface ArticleRow { id: string; title: string | null; excerpt: string | null; content?: string | null; locale: string | null }

/** The hash of each of these articles' texts, made in the database: the texts stay there. An article without a text has none. */
async function contentHashes(config: ServerConfig, workspaceId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const db = getServiceClient(config);
  const { data, error } = await db.rpc('content_translation_article_hashes', { _workspace_id: workspaceId, _article_ids: ids });
  if (!error) return new Map(((data ?? []) as Array<{ article_id: string; content_hash: string }>).map((r) => [r.article_id, r.content_hash]));
  if (!isContentSchemaMissing(error)) throw contentDbError('reading the articles\' hashes', error);
  // Before 449d there is no translation to compare with: only which articles have a text.
  const written = await selectInChunks<{ id: string }>(ids, (chunk) => db.from('knowledge_base_articles').select('id')
    .eq('workspace_id', workspaceId).in('id', chunk).neq('content', ''), 'kb-content-translation');
  return new Map(written.map((r) => [r.id, sourceHash('')]));
}

registerContentKind({
  id: 'kb_article',
  screen: (itemId) => `knowledge-base/articles/${itemId}`,
  async list({ config, workspaceId, itemId, after, limit }) {
    if (itemId && !ROW_ID.test(itemId)) return { texts: [] };
    const lock = await resolveKbLock(config, workspaceId);
    const from = Math.max(0, Number(after) || 0);
    const columns = itemId ? 'id, title, excerpt, content, locale' : 'id, title, excerpt, locale';
    let query = applyKbUnlockedFilter(getServiceClient(config).from('knowledge_base_articles').select(columns).eq('workspace_id', workspaceId), lock);
    query = itemId ? query.eq('id', itemId) : query.neq('status', 'archived');
    // The oldest first: one written meanwhile comes last and moves no other.
    const { data, error } = await query.order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, from + limit);
    if (error) throw new Error(`reading articles: ${error.message}`);
    const rows = (data ?? []) as unknown as ArticleRow[];
    const page = rows.slice(0, limit);
    const hashes = itemId ? null : await contentHashes(config, workspaceId, page.map((r) => r.id));
    const texts = page.flatMap((row): ContentText[] => {
      const common = { itemId: row.id, sourceLanguage: languageOf(row.locale) };
      const own: ContentText[] = [];
      if (row.title) own.push({ ...common, field: 'title', source: row.title, max: 300, format: 'text', label: { key: `${FIELDS}.articleTitle` } });
      if (row.excerpt) own.push({ ...common, field: 'excerpt', source: row.excerpt, max: 2_000, format: 'text', label: { key: `${FIELDS}.articleExcerpt` } });
      const content = { ...common, field: 'content', max: 500_000, format: 'html' as const, label: { key: `${FIELDS}.articleContent` } };
      const hash = hashes?.get(row.id);
      if (row.content) own.push({ ...content, source: row.content });
      else if (hash) own.push({ ...content, source: null, sourceHash: hash });
      return own;
    });
    return { texts, next: rows.length > limit ? String(from + limit) : undefined };
  },
});

registerContentKind({
  id: 'kb_category',
  screen: () => 'knowledge-base',
  async list({ config, workspaceId, itemId }) {
    if (itemId && !ROW_ID.test(itemId)) return { texts: [] };
    const rows = await allRows<{ id: string; name: string | null; description: string | null; locale: string | null }>('reading help center categories', (from, to) => {
      const query = getServiceClient(config).from('knowledge_base_categories').select('id, name, description, locale').eq('workspace_id', workspaceId);
      return (itemId ? query.eq('id', itemId) : query)
        .order('sort_order', { ascending: true }).order('id', { ascending: true }).range(from, to);
    });
    return {
      texts: rows.flatMap((row): ContentText[] => {
        const common = { itemId: row.id, sourceLanguage: languageOf(row.locale) };
        const own: ContentText[] = [];
        if (row.name) own.push({ ...common, field: 'name', source: row.name, max: 200, format: 'label', label: { key: `${FIELDS}.categoryName` } });
        if (row.description) own.push({ ...common, field: 'description', source: row.description, max: 2_000, format: 'text', label: { key: `${FIELDS}.categoryDescription` } });
        return own;
      }),
    };
  },
});
