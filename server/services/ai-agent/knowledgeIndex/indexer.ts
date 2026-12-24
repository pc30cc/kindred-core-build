/**
 * Knowledge indexer — upserts chunks for a single source.
 *
 * Idempotent. A chunk is embedded when its text changed or when it has no
 * vector yet, and written when anything of it changed. The vector stored
 * beside a text is always that text's: a changed text that could not be
 * embedded has none until a later pass makes it. Marks any orphaned chunks
 * (chunk_index >= newCount) as deleted.
 */
import { randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { storableText, type Chunk } from './chunker.js';
import { chunkHash } from './hash.js';
import { readRowsByKey, keyPage } from '../../../lib/pagedRows.js';
import { classifyAttemptError } from '../../ai/failover.js';
import type { AiFailureClass } from '../../../../shared/ai/failover.js';
import { EMBED_BATCH_SIZE, resolveEmbeddingProvider, isUsableEmbeddingProvider, type EmbeddingProvider } from '../embeddings/index.js';


/** A chunk of the source as stored. */
interface ExistingChunkRow {
  id: string;
  chunk_index: number;
  content_hash: string | null;
  embedding: unknown;
  status: string;
  title: string | null;
  locale: string | null;
  source_url: string | null;
}
export type SourceType = 'kb_article' | 'qna' | 'learned_qna' | 'web_page' | 'file' | 'business_profile';

export interface IndexSourceInput {
  workspaceId: string;
  sourceType: SourceType;
  sourceId: string;
  title?: string | null;
  locale?: string | null;
  sourceUrl?: string | null;
  chunks: Chunk[];
  metadata?: Record<string, unknown>;
}

export type IndexSourceErrorCode =
  | 'chunk_read_failed'
  | 'chunk_write_failed'
  | 'chunk_delete_failed';

export interface IndexSourceResult {
  /**
   * Phase 6-S5-R5 — authoritative success flag. A false value means at least
   * one required database operation failed; the caller must NOT report a
   * completed rebuild and must NOT run destructive reconciliation.
   */
  ok: boolean;
  errorCode?: IndexSourceErrorCode;
  retryable?: boolean;
  chunksCreated: number;
  chunksUpdated: number;
  chunksSkipped: number;
  chunksDeleted: number;
  embeddingsGenerated: number;
  /** Chunks whose embedding failed and may work later: a next pass is worth it. */
  embeddingFailures: number;
  /**
   * Chunks the provider will not embed as they are. No pass is planned for
   * them; one that runs for another reason asks again.
   */
  embeddingsRefused: number;
  /** The provider cannot make this index's vectors at all: the other sources need not ask it. */
  providerRefuses?: boolean;
  /** Chunks without a vector that `remainingEmbedBudget` left for a later pass. */
  embeddingsPending: number;
}

/** The provider's final answer about the text itself: the same text gets it again. */
const TEXT_REFUSED: ReadonlySet<AiFailureClass> = new Set(['bad_request', 'content_filter']);
/**
 * The vendor does not have the embedding model. Final for a workspace's own
 * vendor (nobody else sets it right); the platform's is put right in Super
 * Admin, so there it is a failure like any other.
 */
const MODEL_REFUSED: ReadonlySet<AiFailureClass> = new Set(['model_unavailable', 'model_incompatible', 'unsupported_provider']);
/** Nothing in it to refuse: a provider that will not embed this one refuses the request, not the text. */
const PLAIN_TEXT = 'Hello';

/**
 * AI billing — background KB indexing is billable provider work. When the
 * caller did not open a Run (most background paths), a standalone Run is
 * opened for this source so the embedding usage is never lost. One indexing
 * job is one operation with a key of its own: what is embedded again after an
 * edit is paid like the first time.
 *
 * Uses `beginAiRunGuarded`, not raw `beginAiRun`: under METER_ONLY a billing
 * outage degrades to null (indexing keeps working, the miss is audited);
 * under ENFORCED, an unfunded wallet or a missing rate card must fail
 * closed and propagate to the caller instead of silently returning null —
 * a null Run here means `embedTexts` is called with no `runCtx`, which
 * skips billing entirely and grants the embedding for free.
 */
async function ensureIndexingRun(
  config: ServerConfig,
  workspaceId: string,
  sourceType: string,
  sourceId: string,
  embedder?: EmbeddingProvider,
): Promise<import('../../ai-billing/runContext.js').AiRunContext | null> {
  const { beginAiRunGuarded } = await import('../../ai-billing/runContext.js');
  const jobId = randomUUID();
  return await beginAiRunGuarded(config, {
    workspaceId,
    operationKey: `kb_index:${sourceType}:${sourceId}:${jobId}`,
    payload: { workspaceId, sourceType, sourceId, jobId },
    entryPoint: 'kb_index',
    estimate: embedder
      ? { promptChars: 0, provider: embedder.name, model: embedder.model }
      : { promptChars: 0 },
  });
}

type SourceRef = Pick<IndexSourceInput, 'workspaceId' | 'sourceType' | 'sourceId'>;
type EmbedOptions = {
  remainingEmbedBudget?: number;
  /** AI billing — Run owning this indexing job's embedding usage. */
  runCtx?: import('../../ai-billing/runContext.js').AiRunContext | null;
};

/**
 * The vectors of a source's chunks, by their index; `result` counts what
 * became of the others.
 *
 * Phase 6-S5-R7 — STRICT validation: a provider may return
 * a short/long vector, a non-array, or NaN/Infinity entries. Writing such a
 * value produces a silently unusable index row, so anything that is not a
 * finite vector of the provider's exact dimensionality is counted as an
 * embedding FAILURE and never persisted.
 */
async function embedChunks(
  config: ServerConfig,
  source: SourceRef,
  toEmbed: { i: number; content: string }[],
  embedder: EmbeddingProvider | undefined,
  opts: EmbedOptions | undefined,
  result: IndexSourceResult,
): Promise<Map<number, number[]>> {
  const vectors: Map<number, number[]> = new Map();
  if (!toEmbed.length || !embedder || !isUsableEmbeddingProvider(embedder)) return vectors;
  const budget = opts?.remainingEmbedBudget ?? toEmbed.length;
  const slice = toEmbed.slice(0, Math.max(0, budget));
  result.embeddingsPending = toEmbed.length - slice.length;
  if (!slice.length) return vectors;
  const ownCtx = opts?.runCtx
    ? null
    : await ensureIndexingRun(config, source.workspaceId, source.sourceType, source.sourceId, embedder);
  const embedCtx = opts?.runCtx ?? ownCtx;
  const expected = embedder.dimensions;
  const ownProvider = embedder.scope === 'workspace';
  let refused = 0;
  let takesTexts = false;
  const embedBatch = async (batch: typeof slice): Promise<void> => {
    let out: number[][];
    try {
      out = await embedder.embedTexts(batch.map((t) => t.content), { runCtx: embedCtx });
    } catch (err) {
      if (!TEXT_REFUSED.has(classifyAttemptError(err).cls)) throw err;
      // One text of the batch is refused, and the whole batch with it:
      // nothing was made or billed. Halved until that text is alone.
      if (batch.length === 1) {
        if (!takesTexts) {
          // It took no text of this source so far: is it the text, or any
          // text? A question of ours, so it is on no run of the workspace.
          await embedder.embedTexts([PLAIN_TEXT], { runCtx: null }).catch((plainErr: unknown) => {
            if (ownProvider && TEXT_REFUSED.has(classifyAttemptError(plainErr).cls)) result.providerRefuses = true;
            throw plainErr;
          });
          takesTexts = true;
        }
        refused += 1;
        console.warn('[knowledgeIndex.indexer] the provider refuses a text:', JSON.stringify({ source: source.sourceId, chunk: batch[0].i }), (err as Error | null)?.message);
        return;
      }
      const half = Math.ceil(batch.length / 2);
      await embedBatch(batch.slice(0, half));
      await embedBatch(batch.slice(half));
      return;
    }
    takesTexts = true;
    let usable = 0;
    batch.forEach((t, idx) => {
      const v = Array.isArray(out) ? out[idx] : undefined;
      if (!isValidEmbedding(v, expected)) return;
      vectors.set(t.i, v as number[]);
      usable += 1;
    });
    if (usable === batch.length) return;
    console.warn(
      '[knowledgeIndex.indexer] rejected invalid embeddings',
      JSON.stringify({ expected, requested: batch.length, accepted: usable }),
    );
    // These vectors were made, and billed: asking the same again would be, too.
    if (usable > 0) refused += batch.length - usable;
    else if (ownProvider) result.providerRefuses = true;
  };
  try {
    // Batch by batch, so that what one batch gave (and was billed) is
    // kept when a later one fails.
    for (let at = 0; at < slice.length && !result.providerRefuses; at += EMBED_BATCH_SIZE) {
      await embedBatch(slice.slice(at, at + EMBED_BATCH_SIZE));
    }
  } catch (err) {
    if (ownProvider && MODEL_REFUSED.has(classifyAttemptError(err).cls)) result.providerRefuses = true;
    console.warn('[knowledgeIndex.indexer] embedding batch failed:', (err as Error | null)?.message);
  } finally {
    const missing = slice.length - vectors.size;
    result.embeddingsGenerated = vectors.size;
    result.embeddingsRefused = result.providerRefuses ? missing : refused;
    result.embeddingFailures = missing - result.embeddingsRefused;
    // Settle only the Run we opened ourselves; a caller-owned Run is
    // settled at its own business-operation boundary.
    if (ownCtx) {
      try {
        const billing = await import('../../ai-billing/runContext.js');
        if (ownCtx.stepSeq > 0) await billing.settleAiRun(config, ownCtx);
        else await billing.failAiRun(config, ownCtx, 'no_billable_usage');
      } catch (e) {
        console.warn('[ai-billing] kb index run not closed:', (e as Error | null)?.message);
      }
    }
  }
  return vectors;
}

const emptyResult = (): IndexSourceResult => ({
  ok: true,
  chunksCreated: 0,
  chunksUpdated: 0,
  chunksSkipped: 0,
  chunksDeleted: 0,
  embeddingsGenerated: 0,
  embeddingFailures: 0,
  embeddingsRefused: 0,
  embeddingsPending: 0,
});

/** Vectors written at a time by embedStoredChunks. */
const VECTOR_WRITES = 10;

/**
 * Embeds the chunks a source has stored without a vector, from their stored
 * text. Only the vector is written, and only beside the text it was made of:
 * a chunk that changed meanwhile, or got its vector, is left as it is.
 */
export async function embedStoredChunks(
  config: ServerConfig,
  source: SourceRef,
  embedder: EmbeddingProvider,
  opts?: EmbedOptions,
): Promise<IndexSourceResult> {
  const sb = getServiceClient(config);
  const result = emptyResult();
  const failed = (errorCode: IndexSourceErrorCode): IndexSourceResult => Object.assign(result, { ok: false, errorCode, retryable: true });
  const { data: stored, error } = await readRowsByKey<{ id: string; chunk_index: number; content: string; content_hash: string }>('id', (after, size) => keyPage(sb
    .from('ai_knowledge_chunks')
    .select('id, chunk_index, content, content_hash')
    .eq('workspace_id', source.workspaceId)
    .eq('source_type', source.sourceType)
    .eq('source_id', source.sourceId)
    .eq('status', 'active')
    .is('embedding', null), 'id', after, size));
  if (error) return failed('chunk_read_failed');

  stored.sort((a, b) => a.chunk_index - b.chunk_index);
  const vectors = await embedChunks(config, source, stored.map((c) => ({ i: c.chunk_index, content: c.content })), embedder, opts, result);
  const made = stored.filter((c) => vectors.has(c.chunk_index));
  for (let at = 0; at < made.length; at += VECTOR_WRITES) {
    const written = await Promise.all(made.slice(at, at + VECTOR_WRITES).map((c) => sb
      .from('ai_knowledge_chunks')
      .update({ embedding: vectorToSql(vectors.get(c.chunk_index)!), embedding_provider: embedder.name, embedding_model: embedder.model })
      .eq('id', c.id)
      .eq('content_hash', c.content_hash)
      .is('embedding', null)));
    if (written.some((w) => w.error)) return failed('chunk_write_failed');
  }
  result.chunksUpdated = made.length;
  return result;
}

export async function indexSource(
  config: ServerConfig,
  input: IndexSourceInput,
  embedder?: EmbeddingProvider,
  opts?: EmbedOptions,
): Promise<IndexSourceResult> {
  const sb = getServiceClient(config);
  const result = emptyResult();

  // If chunks empty → mark all existing as deleted (source removed/unpublished).
  if (!input.chunks.length) {
    const { data: deleted, error: deleteError } = await sb
      .from('ai_knowledge_chunks')
      .update({ status: 'deleted' })
      .eq('workspace_id', input.workspaceId)
      .eq('source_type', input.sourceType)
      .eq('source_id', input.sourceId)
      .neq('status', 'deleted')
      .select('id');
    if (deleteError) {
      result.ok = false;
      result.errorCode = 'chunk_delete_failed';
      result.retryable = true;
      return result;
    }
    result.chunksDeleted = (deleted || []).length;
    return result;
  }

  // Load existing chunks for this source, page by page: the data layer caps a
  // read at DATABASE_MAX_ROWS, and a chunk missing here would be re-embedded
  // (and billed) on every sync and never retired as an orphan.
  const { data: existing, error: existingError } = await readRowsByKey<ExistingChunkRow>('id', (after, size) => keyPage(sb
    .from('ai_knowledge_chunks')
    .select('id, chunk_index, content_hash, embedding, status, title, locale, source_url')
    .eq('workspace_id', input.workspaceId)
    .eq('source_type', input.sourceType)
    .eq('source_id', input.sourceId), 'id', after, size));
  if (existingError) {
    result.ok = false;
    result.errorCode = 'chunk_read_failed';
    result.retryable = true;
    return result;
  }
  const existingByIndex = new Map<number, ExistingChunkRow>();
  for (const row of existing || []) existingByIndex.set(row.chunk_index, row);

  // Decide what changed of each chunk, and which ones need a vector.
  const toEmbed: { i: number; content: string }[] = [];
  const planned: Array<{ row: Record<string, unknown>; textChanged: boolean; rowChanged: boolean }> = [];
  for (const c of input.chunks) {
    const hash = chunkHash({
      source_type: input.sourceType,
      source_id: input.sourceId,
      chunk_index: c.index,
      content: c.content,
    });
    const row = {
      workspace_id: input.workspaceId,
      source_type: input.sourceType,
      source_id: input.sourceId,
      source_url: input.sourceUrl ?? null,
      title: input.title ? storableText(input.title) : null,
      content: c.content,
      locale: input.locale ?? null,
      chunk_index: c.index,
      content_hash: hash,
      status: 'active',
      metadata: input.metadata ?? {},
    };
    const prev = existingByIndex.get(c.index);
    const textChanged = !prev || prev.content_hash !== hash;
    // The answer names the title, links the address and weighs the language,
    // so a change of these alone is written too (the vector stays).
    const rowChanged = textChanged || prev.status !== 'active'
      || prev.title !== row.title || prev.locale !== row.locale || prev.source_url !== row.source_url;
    planned.push({ row, textChanged, rowChanged });
    if (textChanged || !prev.embedding) toEmbed.push({ i: c.index, content: c.content });
  }

  const vectors = await embedChunks(config, input, toEmbed, embedder, opts, result);

  // Two writes: an upsert sets every column that any of its rows names, so
  // the rows that set their vector never go with those that keep theirs.
  const settingVector: Array<Record<string, unknown>> = [];
  const keepingVector: Array<Record<string, unknown>> = [];
  for (const { row, textChanged, rowChanged } of planned) {
    const v = vectors.get(row.chunk_index as number);
    if (v) {
      settingVector.push({
        ...row,
        embedding: vectorToSql(v),
        embedding_provider: embedder?.name ?? null,
        embedding_model: embedder?.model ?? null,
      });
    } else if (textChanged) {
      settingVector.push({ ...row, embedding: null, embedding_provider: null, embedding_model: null });
    } else if (rowChanged) {
      keepingVector.push(row);
    } else {
      result.chunksSkipped += 1;
    }
  }

  // Upsert (workspace_id, source_type, source_id, chunk_index) is unique.
  for (const upserts of [settingVector, keepingVector]) {
    if (!upserts.length) continue;
    const { data: inserted, error } = await sb
      .from('ai_knowledge_chunks')
      .upsert(upserts, { onConflict: 'workspace_id,source_type,source_id,chunk_index' })
      .select('id, chunk_index');
    if (error) {
      console.warn('[knowledgeIndex.indexer] upsert failed:', error.message);
      result.ok = false;
      result.errorCode = 'chunk_write_failed';
      result.retryable = true;
      return result;
    }
    // We can't perfectly distinguish create vs update from upsert; use
    // existing-set membership as proxy.
    for (const row of inserted || []) {
      if (existingByIndex.has(row.chunk_index)) result.chunksUpdated += 1;
      else result.chunksCreated += 1;
    }
  }

  // Mark chunks that no longer exist as deleted.
  const newIndices = new Set(input.chunks.map((c) => c.index));
  const orphan = (existing || []).filter((r) => !newIndices.has(r.chunk_index) && r.status !== 'deleted');
  if (orphan.length) {
    const { error } = await sb
      .from('ai_knowledge_chunks')
      .update({ status: 'deleted' })
      .in('id', orphan.map((r) => r.id));
    if (error) {
      result.ok = false;
      result.errorCode = 'chunk_delete_failed';
      result.retryable = true;
      return result;
    }
    result.chunksDeleted = orphan.length;
  }

  return result;
}

/**
 * Phase 6-S5-R7 — an embedding is only usable when it is a real numeric
 * vector of the provider's exact dimensionality with no NaN/Infinity entries.
 * Anything else must be rejected BEFORE it reaches the database, otherwise
 * the row looks embedded while retrieval silently degrades.
 */
export function isValidEmbedding(v: unknown, expectedDimensions: number): v is number[] {
  if (!Array.isArray(v) || v.length === 0) return false;
  if (expectedDimensions > 0 && v.length !== expectedDimensions) return false;
  for (const n of v) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return false;
  }
  return true;
}

/** pgvector accepts vector-as-text in the form "[0.1,0.2,...]". */
function vectorToSql(v: number[]): string {
  return `[${v.map((n) => Number.isFinite(n) ? n.toString() : '0').join(',')}]`;
}

export { vectorToSql };

export async function getEmbedderForWorkspace(
  config: ServerConfig,
  workspaceId: string,
): Promise<EmbeddingProvider> {
  return resolveEmbeddingProvider(config, workspaceId);
}