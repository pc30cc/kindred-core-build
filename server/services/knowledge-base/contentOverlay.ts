/**
 * The help center in the visitor's language (docs/visitor-widget/P2D.md §5.5):
 * the published translations of an answer's articles and categories, laid over
 * its rows. Which rows, their order, slugs, counts and locks are the
 * originals'; a translation is no article of its own.
 *
 * Nothing here fails a visitor's request. Without the plan key, a language the
 * widget offers, a published translation, or a database that answers, the rows
 * go out as they were read.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { CONTENT_TRANSLATION_KEY } from '../../../shared/contentTranslation.js';
import { visitorLanguage } from '../../../shared/visitorLanguages.js';
import { visitorContentLanguage } from '../contentTranslation/languages.js';
import { NO_CONTENT_TEXTS, publishedItemTexts, type ContentTexts } from '../contentTranslation/resolve.js';
import { contentDbError, ContentSchemaMissingError } from '../contentTranslation/store.js';
import { resolveWidgetCapability } from '../widget/entitlements.js';
import { sanitizeKbArticleHtml } from './articleHtml.js';
import { kbSearchTerms } from './foldedSearch.js';
import type { KbLock } from './locks.js';
import { publicArticles } from './publicArticles.js';

/** The language to lay over an answer asked for in `asked` (`?locale=`), or null: today's answer. */
export async function kbContentLanguage(config: ServerConfig, workspaceId: string, asked: unknown): Promise<string | null> {
  if (typeof asked !== 'string' || !visitorLanguage(asked)) return null;
  try {
    if (!(await resolveWidgetCapability(config, workspaceId, CONTENT_TRANSLATION_KEY))) return null;
    return await visitorContentLanguage(config, workspaceId, asked);
  } catch {
    return null;
  }
}

interface ArticleParts { id?: string; title?: string | null; excerpt?: string | null; content?: string | null; locale?: string | null }
interface CategoryParts { id?: string; name?: string | null; description?: string | null; locale?: string | null }

/** The published texts of the rows that are not in `language` themselves. */
function textsOf(
  config: ServerConfig, workspaceId: string, language: string | null, kind: string,
  rows: ReadonlyArray<{ id?: string; locale?: string | null }>, fields: readonly string[],
): Promise<ContentTexts> {
  if (!language) return Promise.resolve(NO_CONTENT_TEXTS);
  const itemIds = rows.filter((r) => r.id && visitorLanguage(r.locale)?.id !== language).map((r) => r.id!);
  return publishedItemTexts(config, { workspaceId, language, kind, itemIds, fields });
}

/**
 * The articles with their title and summary in `language` (and their text,
 * cleaned as an original's is, with `content`); `locale` is then that
 * language. An article is all in one language: without a translated title, or
 * text, or with a part that states another price or date by now, it stays as it
 * was written; a summary written after the translation was published is left out
 * until it is translated too. Rows need `id` and `locale`.
 */
export async function translatedArticles<T extends ArticleParts>(
  config: ServerConfig, workspaceId: string, language: string | null, rows: readonly T[], opts: { content?: boolean } = {},
): Promise<T[]> {
  const texts = await textsOf(config, workspaceId, language, 'kb_article', rows, opts.content ? ['title', 'excerpt', 'content'] : ['title', 'excerpt']);
  if (texts === NO_CONTENT_TEXTS) return rows as T[];
  return rows.map((row) => {
    const title = texts.find('kb_article', row.id ?? '', 'title', row.title);
    const content = opts.content ? texts.find('kb_article', row.id ?? '', 'content', row.content) : null;
    if (title === null || (opts.content && row.content && content === null) || texts.outOfDate('kb_article', row.id ?? '', 'excerpt', row.excerpt)) return row;
    return {
      ...row, title,
      ...(row.excerpt ? { excerpt: texts.find('kb_article', row.id ?? '', 'excerpt', row.excerpt) } : {}),
      ...(content === null ? {} : { content: sanitizeKbArticleHtml(content) }),
      locale: texts.language,
    };
  });
}

/** The categories with their name and description in `language`, by the same rule. Rows need `id` and `locale`. */
export async function translatedCategories<T extends CategoryParts>(
  config: ServerConfig, workspaceId: string, language: string | null, rows: readonly T[],
): Promise<T[]> {
  const texts = await textsOf(config, workspaceId, language, 'kb_category', rows, ['name', 'description']);
  if (texts === NO_CONTENT_TEXTS) return rows as T[];
  return rows.map((row) => {
    const name = texts.find('kb_category', row.id ?? '', 'name', row.name);
    if (name === null || texts.outOfDate('kb_category', row.id ?? '', 'description', row.description)) return row;
    return { ...row, name, ...(row.description ? { description: texts.find('kb_category', row.id ?? '', 'description', row.description) } : {}) };
  });
}

/** The rows without columns that were read for the overlay alone. */
export function withoutColumns<T extends object>(rows: readonly T[], columns: readonly string[]): T[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !columns.includes(key))) as T);
}

/**
 * The published articles whose translation in `language` any of `terms`
 * matches, folded as the originals' search folds (foldedSearch.ts), the newest
 * first, as rows of `columns` (`id` and `locale` among them) without the ones
 * the plan has locked. Empty when it cannot be searched: the originals' result
 * stands. The caller holds a search slot.
 */
export async function translatedMatches<Row extends { id?: string; locale?: string | null }>(
  config: ServerConfig, workspaceId: string, language: string, terms: string[],
  opts: { columns: string; lock: KbLock; content: boolean; widgetOnly?: boolean }, limit: number,
): Promise<Row[]> {
  try {
    const { data, error } = await getServiceClient(config)
      .rpc('content_translation_kb_search', {
        _workspace_id: workspaceId, _language: language, _terms: kbSearchTerms(terms), _with_content: opts.content, _widget_only: !!opts.widgetOnly,
      })
      .limit(limit);
    if (error) throw contentDbError('searching translations', error);
    // One column: PostgREST answers it as objects, the direct driver as bare values.
    const ids = ((data ?? []) as Array<string | { article_id: string }>).map((r) => (typeof r === 'string' ? r : r.article_id));
    if (!ids.length) return [];
    const articles = await publicArticles(config, workspaceId, opts.columns, opts.lock).in('id', ids);
    if (articles.error) throw new Error(articles.error.message);
    const rows = (articles.data ?? []) as unknown as Row[];
    // One written in this language is read as it is: its own search finds it.
    return ids.flatMap((id) => rows.find((r) => r.id === id && visitorLanguage(r.locale)?.id !== language) ?? []);
  } catch (err) {
    if (!(err instanceof ContentSchemaMissingError)) {
      console.warn('[kb] translations were not searched:', err instanceof Error ? err.message : err);
    }
    return [];
  }
}
