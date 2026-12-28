/**
 * AI Agent — KB retrieval. Reuses existing knowledge_base_articles + ai_agent_qna.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { readRows } from '../../lib/pagedRows.js';
import { resolveKbLock } from '../knowledge-base/locks.js';
import { articlePassage, termCoverage, tokenize, type PassageQuery } from './passages.js';
import { matchingArticles, matchingQna } from './knowledgeSearch.js';

export interface RetrievedSource {
  kind: 'qna' | 'kb_article';
  id: string;
  title: string;
  excerpt?: string | null;
  content?: string | null;
  slug?: string | null;
  locale?: string | null;
  score: number;
  /** What the page the visitor is on adds to `score` (retrievalHybrid.ts): it ranks a source, it proves none. */
  page_share?: number;
}

/**
 * Coverage score in [0,1]: the share of DISTINCT query terms present in the
 * text. Counting every occurrence (the previous behaviour) let a document
 * inflate its score — and even exceed 1.0 — by repeating one keyword, which
 * pushed keyword-stuffed pages above genuinely relevant ones and corrupted the
 * confidence value derived from the top score.
 */
const scoreText = termCoverage;

/** Internal seams exposed for regression tests only. */
export const __testables = { tokenize, scoreText };

export async function retrieveSources(
  config: ServerConfig,
  workspaceId: string,
  query: string,
  locale: string,
  limit = 5,
  /** What to look for in the languages of the knowledge (HybridRetrievalInput.glossQueries). */
  glossQueries?: readonly string[],
): Promise<RetrievedSource[]> {
  const sb = getServiceClient(config);
  const out: RetrievedSource[] = [];
  const asked: PassageQuery = { message: query, ...(glossQueries ? { glosses: glossQueries, pairs: true } : {}) };
  const score = (text: string) => (glossQueries
    ? Math.max(...[query, ...glossQueries].map((q) => termCoverage(q, text, true)))
    : scoreText(query, text));

  // 1) Q&A pairs first (locale-preferred)
  for (const row of await matchingQna(sb, workspaceId, asked)) {
    const found = Math.max(
      score(row.question) * 1.4,
      score(row.answer) * 0.6,
    ) + (row.locale === locale ? 0.05 : 0);
    if (found > 0) {
      out.push({
        kind: 'qna',
        id: row.id,
        title: row.question,
        content: row.answer,
        excerpt: row.answer.slice(0, 200),
        locale: row.locale,
        score: found,
      });
    }
  }

  // 2) Published KB articles (locale-preferred, fallback to any). Articles
  // the plan has locked (over max_kb_articles) are invisible to the AI.
  const kbLock = await resolveKbLock(config, workspaceId);
  // A gloss is looked for in every language of the knowledge at once.
  let articles = glossQueries?.length ? [] : await matchingArticles(sb, workspaceId, asked, kbLock, locale);
  if (articles.length === 0) articles = await matchingArticles(sb, workspaceId, asked, kbLock);

  for (const a of articles) {
    const found = Math.max(
      score(a.title) * 1.2,
      score(a.excerpt || '') * 0.8,
      score(a.content || '') * 0.6,
    ) + (a.locale === locale ? 0.05 : 0);
    if (found > 0) {
      out.push({
        kind: 'kb_article',
        id: a.id,
        title: a.title,
        excerpt: a.excerpt,
        content: a.content,
        slug: a.slug,
        locale: a.locale,
        score: found,
      });
    }
  }

  out.sort((a, b) => b.score - a.score);
  // An article is told by the part that matches, without its HTML.
  return out.slice(0, limit).map((s) => (s.kind === 'kb_article' && s.content
    ? { ...s, content: articlePassage(s, asked) }
    : s));
}

export async function getKnowledgeStatus(
  config: ServerConfig,
  workspaceId: string,
): Promise<{
  published: number;
  drafts: number;
  by_locale: Record<string, number>;
  qna_count: number;
  has_any: boolean;
}> {
  const sb = getServiceClient(config);
  // Page by page: the data layer caps a read at DATABASE_MAX_ROWS.
  const { data: rows } = await readRows<{ id: string; status: string | null; locale: string | null }>((from, to) => sb
    .from('knowledge_base_articles')
    .select('id,status,locale')
    .eq('workspace_id', workspaceId)
    .order('id', { ascending: true })
    .range(from, to));
  let published = 0, drafts = 0;
  const by_locale: Record<string, number> = {};
  for (const r of rows || []) {
    if (r.status === 'published') {
      published++;
      by_locale[r.locale || 'unknown'] = (by_locale[r.locale || 'unknown'] || 0) + 1;
    } else if (r.status === 'draft') {
      drafts++;
    }
  }
  const { count: qnaCount } = await sb
    .from('ai_agent_qna')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId);
  return {
    published,
    drafts,
    by_locale,
    qna_count: qnaCount || 0,
    has_any: published > 0 || (qnaCount || 0) > 0,
  };
}