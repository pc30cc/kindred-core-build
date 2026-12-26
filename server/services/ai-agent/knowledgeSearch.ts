/**
 * AI Agent — what of a workspace's knowledge a question is compared with.
 *
 * All of it, in the database (migration 386): the rows that have the words
 * and the chunks nearest in meaning, best first, so nothing depends on which
 * rows a capped read happens to return. The two retrievers (retrievalHybrid.ts
 * and retrieval.ts) score what comes back.
 *
 * Until 386 is applied (RESPOK's migrator and its backend deploy side by
 * side), or when a function cannot be read, the first rows of the tables are
 * read as before: a partial answer, never none.
 */
import type { getServiceClient } from '../../supabase.js';
import { applyKbUnlockedFilter, type KbLock } from '../knowledge-base/locks.js';
import { errorMessage } from '../../lib/errorMessage.js';
import { tokenize, type PassageQuery } from './passages.js';
import { vectorToSql } from './knowledgeIndex/indexer.js';

type ServiceClient = ReturnType<typeof getServiceClient>;

export interface QnaRow { id: string; question: string; answer: string; locale: string | null }
export interface ArticleRow {
  id: string; slug: string | null; locale: string | null; title: string; excerpt: string | null; content: string | null;
}
export interface ChunkRow {
  id: string; source_type: string; source_id: string; title: string | null; content: string | null;
  locale: string | null; source_url: string | null; metadata: Record<string, unknown> | null;
}
export interface NearChunkRow extends ChunkRow { similarity: number }

/** The best rows taken from each kind. */
const QNA_ROWS = 100;
const ARTICLE_ROWS = 50;
const CHUNK_ROWS = 200;
const NEAREST_CHUNKS = 40;
/** The first rows read when the functions are missing. */
const QNA_FIRST = 200;
const ARTICLES_FIRST = 150;
const CHUNKS_FIRST = 500;
/** Words looked up per question: those in the knowledge's languages first, then the visitor's own, then those the built query adds. */
const MAX_TERMS = 40;

export const CHUNK_COLUMNS = 'id, source_type, source_id, title, content, locale, source_url, metadata';
const ARTICLE_COLUMNS = 'id, slug, locale, title, excerpt, content';

export function searchTerms(query: PassageQuery): string[] {
  const texts = [...(query.glosses ?? []), query.message, query.expanded || ''];
  return [...new Set(texts.flatMap((text) => tokenize(text, query.pairs)))].slice(0, MAX_TERMS);
}

/**
 * The rows of a search function, or null when it gave no answer: missing
 * (before 386), failed, or a stand-in that knows no such function.
 */
async function rowsOf<Row>(
  name: string,
  read: () => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>,
): Promise<Row[] | null> {
  let failed: string;
  try {
    const { data, error } = await read();
    if (!error) return Array.isArray(data) ? (data as Row[]) : null;
    if (error.code === '42883' || error.code === 'PGRST202') return null;
    failed = error.message;
  } catch (err) {
    failed = errorMessage(err);
  }
  console.warn(`[ai-agent.knowledgeSearch] ${name} failed, reading the first rows instead:`, failed);
  return null;
}

/** One kind that cannot be read leaves the others to answer. */
function firstRows<Row>(table: string, data: unknown, error: { message: string } | null): Row[] {
  if (error) console.warn(`[ai-agent.knowledgeSearch] ${table} read failed:`, error.message);
  return (data as Row[] | null) || [];
}

/** The enabled Q&A pairs that have the question's words, best first. */
export async function matchingQna(sb: ServiceClient, workspaceId: string, query: PassageQuery): Promise<QnaRow[]> {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const best = await rowsOf<QnaRow>('ai_qna_matching', () => sb
    .rpc('ai_qna_matching', { p_workspace_id: workspaceId, p_terms: terms, p_limit: QNA_ROWS }));
  if (best) return best;
  const { data, error } = await sb
    .from('ai_agent_qna')
    .select('id, question, answer, locale')
    .eq('workspace_id', workspaceId)
    .eq('enabled', true)
    .order('updated_at', { ascending: false })
    .limit(QNA_FIRST);
  return firstRows<QnaRow>('ai_agent_qna', data, error);
}

/**
 * The published articles the AI may use that have the question's words, best
 * first; those the plan has locked (over max_kb_articles) are left out.
 */
export async function matchingArticles(
  sb: ServiceClient,
  workspaceId: string,
  query: PassageQuery,
  lock: KbLock,
  locale?: string,
): Promise<ArticleRow[]> {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const best = await rowsOf<ArticleRow>('ai_kb_articles_matching', () => {
    let found = applyKbUnlockedFilter(
      sb.rpc('ai_kb_articles_matching', { p_workspace_id: workspaceId, p_terms: terms }).select(ARTICLE_COLUMNS),
      lock,
    );
    if (locale) found = found.eq('locale', locale);
    return found
      .order('match_rank', { ascending: false })
      .order('updated_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(ARTICLE_ROWS);
  });
  if (best) return best;
  let first = applyKbUnlockedFilter(
    sb
      .from('knowledge_base_articles')
      .select(ARTICLE_COLUMNS)
      .eq('workspace_id', workspaceId)
      .eq('status', 'published')
      .eq('used_by_ai', true),
    lock,
  );
  if (locale) first = first.eq('locale', locale);
  const { data, error } = await first.order('updated_at', { ascending: false }).limit(ARTICLES_FIRST);
  return firstRows<ArticleRow>('knowledge_base_articles', data, error);
}

/** The active chunks that have the question's words, best first. */
export async function matchingChunks(sb: ServiceClient, workspaceId: string, query: PassageQuery): Promise<ChunkRow[]> {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const best = await rowsOf<ChunkRow>('ai_knowledge_chunks_matching', () => sb
    .rpc('ai_knowledge_chunks_matching', { p_workspace_id: workspaceId, p_terms: terms, p_limit: CHUNK_ROWS }));
  if (best) return best;
  const { data, error } = await sb
    .from('ai_knowledge_chunks')
    .select(CHUNK_COLUMNS)
    .eq('workspace_id', workspaceId)
    .eq('status', 'active')
    .order('updated_at', { ascending: false })
    .limit(CHUNKS_FIRST);
  return firstRows<ChunkRow>('ai_knowledge_chunks', data, error);
}

/** The active chunks nearest in meaning to the question's vector, nearest first. */
export async function nearestChunks(sb: ServiceClient, workspaceId: string, vector: number[]): Promise<NearChunkRow[]> {
  const best = await rowsOf<NearChunkRow>('ai_knowledge_chunks_nearest', () => sb
    .rpc('ai_knowledge_chunks_nearest', { p_workspace_id: workspaceId, p_embedding: vectorToSql(vector), p_limit: NEAREST_CHUNKS }));
  if (best) return best;
  const { data, error } = await sb
    .from('ai_knowledge_chunks')
    .select(`${CHUNK_COLUMNS}, embedding`)
    .eq('workspace_id', workspaceId)
    .eq('status', 'active')
    .not('embedding', 'is', null)
    .limit(CHUNKS_FIRST);
  if (error) throw new Error(error.message);
  return ((data || []) as Array<ChunkRow & { embedding: unknown }>)
    .map(({ embedding, ...row }) => {
      const stored = parseVector(embedding);
      return { ...row, similarity: stored ? cosine(vector, stored) : 0 };
    })
    .filter((row) => row.similarity > 0)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, NEAREST_CHUNKS);
}

/**
 * pgvector returns embeddings either as JSON array (number[]) or as text
 * "[0.1,0.2,...]". Handle both.
 */
function parseVector(v: unknown): number[] | null {
  if (!v) return null;
  if (Array.isArray(v)) return v.map((n) => Number(n));
  if (typeof v === 'string') {
    try {
      const arr = JSON.parse(v);
      if (Array.isArray(arr)) return arr.map((n) => Number(n));
    } catch {
      const trimmed = v.replace(/^\[|\]$/g, '');
      return trimmed.split(',').map((n) => Number(n));
    }
  }
  return null;
}

function cosine(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
