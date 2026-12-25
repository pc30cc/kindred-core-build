/**
 * Knowledge sync — orchestrates indexing of all workspace sources.
 *
 * Used by:
 *   - syncKnowledgeSource(): per-source hooks (publish, q&a save).
 *   - rebuildWorkspaceIndex(): admin/backfill endpoint, the worker's passes.
 *
 * Uploaded files and websites are read by jobs of their own (sourceWorker.ts),
 * and a learned answer is stored by its review: of these a rebuild only embeds
 * what was stored without a vector.
 *
 * Cost control: per-rebuild embedding budget capped by plan tier (sane
 * defaults if no plan limits are configured). What one pass leaves without a
 * vector (the budget, the AI credit, a provider that failed) a later one
 * embeds; the worker plans it (kbEvents.ts). What the provider refuses for
 * good (a text of its own, a model the workspace's vendor does not have) is
 * found by its words, and no pass waits for it.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { getWorkspacePlanInfo } from '../../../middleware/featureGating.js';
import { chunkText, chunkQna } from './chunker.js';
import {
  indexSource, embedStoredChunks, getEmbedderForWorkspace, type IndexSourceInput, type IndexSourceResult, type SourceType,
} from './indexer.js';
import { isUsableEmbeddingProvider, type EmbeddingProvider } from '../embeddings/index.js';
import { isAllowanceExhausted } from '../../ai-billing/errors.js';
import { getOrCreateSettings } from '../settings.js';
import { deriveWebPageParentSourceId, isAnsweringSourceStatus } from '../sourcePolicy.js';
import { isKbArticleLocked, resolveKbLock } from '../../knowledge-base/locks.js';
import { helpArticlePath } from '../../knowledge-base/publicAddress.js';
import { readRows, readRowsByKey, keyPage } from '../../../lib/pagedRows.js';
import { planFallbackSlug } from '../../../../shared/planLimits.js';

/**
 * Embedding budget per plan slug, for a plan that does not set
 * `ai_knowledge_chunks_embedded`. The public plans' slugs were renamed on
 * 2026-11-30 (owner): 'pro' (Startup) → 'startup', 'professional' (Pro) →
 * 'pro', 'enterprise' (Business) → 'business'. 'startup' and 'business' keep
 * what those plans had before the rename; 'pro' keeps its number, so Pro is
 * never below Startup and a self-host chain (seed 239: free, pro, enterprise,
 * where 'pro' is the Startup tier) is unchanged.
 */
const PLAN_BUDGETS: Record<string, number> = {
  free: 50,
  starter: 200,
  startup: 500,
  pro: 500,
  business: 10000,
  enterprise: 10000,
};
const DEFAULT_BUDGET = 200;

/**
 * The embedding budget for a plan slug whose plan does not set the key. A
 * Human + AI plan (startup-ai, pro-ai, business-ai) reads its base plan's row
 * (planFallbackSlug).
 */
export function planEmbeddingBudgetFallback(slug: string): number {
  return PLAN_BUDGETS[planFallbackSlug(slug)] ?? DEFAULT_BUDGET;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * `ai_knowledge_chunks_embedded` is not a registry capability, so it keeps its
 * per-plan fallback; the plan it is read from is the plan in force, chosen by
 * the one rule every plan reader uses (getWorkspacePlanInfo →
 * planSelection.ts), with the workspace's limit override applied.
 */
async function resolveEmbeddingBudget(config: ServerConfig, workspaceId: string): Promise<number> {
  try {
    const info = await getWorkspacePlanInfo(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId);
    const limit = info.limits.ai_knowledge_chunks_embedded;
    if (typeof limit === 'number' && limit > 0) return limit;
    return planEmbeddingBudgetFallback(info.plan.slug);
  } catch (error) {
    console.error('[KnowledgeSync] plan budget resolution failed', error);
    return DEFAULT_BUDGET;
  }
}


/** Source ids per retiring update (keeps each statement's IN list short). */
const RETIRE_BATCH = 500;
/** Sources in a row whose embedding failed: the provider is down, so a rebuild stops asking it. */
const FAILED_SOURCES_IN_A_ROW = 3;

/** Why billing refused the embedding: the AI credit is used up, or billing itself could not answer (a price, a read). */
type BillingDenial = 'credit' | 'billing';

/**
 * indexSource, whatever the billing says: a denial under ENFORCED (exhausted
 * wallet, missing rate card) is one of the vector, not of the text, so the
 * text is written without one (found by its words) and a later pass embeds it.
 */
async function indexWithOrWithoutVector(
  config: ServerConfig,
  input: IndexSourceInput,
  embedder: EmbeddingProvider,
  opts?: { remainingEmbedBudget?: number },
): Promise<{ result: IndexSourceResult; denied: BillingDenial | null }> {
  try {
    return { result: await indexSource(config, input, embedder, opts), denied: null };
  } catch (err) {
    console.warn(`[ai-agent.knowledgeIndex.sync] ${input.sourceType} billing denial:`, errorMessage(err));
    return {
      result: await indexSource(config, input, embedder, { remainingEmbedBudget: 0 }),
      denied: isAllowanceExhausted(err) ? 'credit' : 'billing',
    };
  }
}

export interface SyncSourceInput {
  workspaceId: string;
  sourceType: SourceType;
  sourceId: string;
}

/**
 * Best-effort: never throws to the caller. Indexing failures must not block
 * publish / Q&A save; what failed is done again by the worker's next pass.
 */
export async function syncKnowledgeSource(
  config: ServerConfig,
  input: SyncSourceInput,
): Promise<void> {
  try {
    const sb = getServiceClient(config);
    const embedder = await getEmbedderForWorkspace(config, input.workspaceId);
    const index = async (source: Pick<IndexSourceInput, 'chunks'> & Partial<IndexSourceInput>) => {
      const { result, denied } = await indexWithOrWithoutVector(config, { ...input, ...source }, embedder);
      if (!result.ok || denied || result.embeddingFailures > 0) {
        const { enqueueKnowledgeBaseCatchup } = await import('./kbEvents.js');
        await enqueueKnowledgeBaseCatchup(config, input.workspaceId);
      }
    };

    if (input.sourceType === 'kb_article') {
      const { data: art } = await sb
        .from('knowledge_base_articles')
        .select('id, workspace_id, slug, locale, title, content, status, used_by_ai, created_at')
        .eq('id', input.sourceId)
        .maybeSingle();
      if (!art || art.workspace_id !== input.workspaceId) return;
      // Simple billing phase 4: an article over the plan's max_kb_articles is
      // locked and invisible to the AI, so its chunks are retired like an
      // unpublished one's; the catch-up after an upgrade re-adds them.
      const locked = isKbArticleLocked(await resolveKbLock(config, input.workspaceId), art);
      if (art.status !== 'published' || art.used_by_ai === false || locked) {
        // Unpublished (or locked) → mark all chunks deleted.
        await index({ chunks: [] });
        return;
      }
      const chunks = chunkText([art.title, art.content].filter(Boolean).join('\n\n'));
      await index({
        title: art.title,
        locale: art.locale,
        sourceUrl: helpArticlePath(art),
        chunks,
      });
      return;
    }

    if (input.sourceType === 'qna') {
      const { data: q } = await sb
        .from('ai_agent_qna')
        .select('id, workspace_id, question, answer, locale, enabled')
        .eq('id', input.sourceId)
        .maybeSingle();
      if (!q || q.workspace_id !== input.workspaceId) return;
      if (!q.enabled) {
        await index({ chunks: [] });
        return;
      }
      const chunks = chunkQna(q.question, q.answer);
      await index({ title: q.question, locale: q.locale, chunks });
      return;
    }

    if (input.sourceType === 'business_profile') {
      const settings = await getOrCreateSettings(config, input.workspaceId);
      const text = [settings.business_description, settings.instructions?.custom_instructions].filter(Boolean).join('\n\n');
      await index({ sourceId: input.workspaceId, title: 'Business profile', chunks: chunkText(text) });
      return;
    }
  } catch (err) {
    console.warn('[ai-agent.knowledgeIndex.sync] syncKnowledgeSource failed:', errorMessage(err));
  }
}

export type RebuildErrorCode =
  | 'kb_article_query_failed'
  | 'qna_query_failed'
  | 'business_profile_query_failed'
  | 'chunk_query_failed'
  | 'chunk_write_failed'
  | 'chunk_delete_failed'
  | 'chunk_reconciliation_failed'
  | 'reconciliation_skipped_untrusted'
  | 'embedding_provider_unavailable'
  | 'embedding_failed';

export interface RebuildSummary {
  ok: boolean;
  /**
   * Authoritative outcome for the outbox worker. `ok === false` NEVER means
   * "nothing to do" — the caller must defer or fail the event accordingly.
   */
  terminalState: 'completed' | 'deferred_provider_unavailable' | 'deferred_ai_credit' | 'failed';
  /** Sanitized failure classification. Never contains raw database text. */
  errorCode?: RebuildErrorCode;
  chunksCreated: number;
  chunksUpdated: number;
  chunksSkipped: number;
  chunksDeleted: number;
  /** kb_article chunks removed because their article is no longer eligible. */
  staleSourcesReconciled: number;
  /**
   * True when the destructive reconciliation sweep was skipped because a
   * prerequisite query failed. Deleting on unverified data is never allowed.
   */
  reconciliationSkipped?: boolean;
  embeddingsGenerated: number;
  embeddingFailures: number;
  /** Chunks the provider will not embed as they are: found by their words, and nothing waits for them. */
  embeddingsRefused: number;
  /** Chunks without a vector this pass did not come to (its budget, a provider that is down, or a source being read right now). */
  embeddingsPending: number;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingBudget: number;
  embeddingBudgetUsed: number;
  sourcesProcessed: number;
}

/** The number of embedded chunks the panel shows on a file or a website, as its last sync left it. */
async function writeEmbeddedCount(
  sb: ReturnType<typeof getServiceClient>, workspaceId: string, dataSourceId: string, sourceType: SourceType,
): Promise<void> {
  const chunks = sb.from('ai_knowledge_chunks')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId).eq('source_type', sourceType).eq('status', 'active').not('embedding', 'is', null);
  const { count, error } = await (sourceType === 'file' ? chunks.eq('source_id', dataSourceId) : chunks.like('source_id', `${dataSourceId}:%`));
  if (error || count === null) return;
  await sb.from('ai_data_sources').update({ embedded_chunks: count }).eq('id', dataSourceId).eq('workspace_id', workspaceId);
}

/** A source whose text its own job or review stored, with chunks that have no vector. */
interface StoredSource {
  sourceType: SourceType;
  sourceId: string;
  /** Its row: of a web page, the website's. */
  rowId: string;
  chunks: number;
}

/** Whether the assistant answers from the source now, or its own job is reading it; null when that cannot be read. */
async function storedSourceState(
  sb: ReturnType<typeof getServiceClient>, workspaceId: string, source: StoredSource,
): Promise<'used' | 'being_read' | 'unused' | null> {
  const learned = source.sourceType === 'learned_qna';
  const { data, error } = await sb.from(learned ? 'ai_agent_learning_candidates' : 'ai_data_sources')
    .select('status').eq('id', source.rowId).eq('workspace_id', workspaceId).maybeSingle();
  if (error) return null;
  const status = (data as { status: string } | null)?.status;
  if (learned) return status === 'approved' ? 'used' : 'unused';
  if (status === 'syncing') return 'being_read';
  return isAnsweringSourceStatus(status) ? 'used' : 'unused';
}

/** The last pass asked for of each workspace, while it waits or runs. */
const passes = new Map<string, Promise<RebuildSummary>>();

/**
 * One pass over a workspace. In a process they run one after the other: two at
 * once would embed, and bill, what neither has written yet.
 *
 * `embedStored: false` counts what files, websites and learned answers lack as
 * pending, for the worker's next pass: a request does not wait for a whole
 * website, nor work beside the worker on it.
 */
export function rebuildWorkspaceIndex(
  config: ServerConfig,
  workspaceId: string,
  opts: { embedStored?: boolean } = {},
): Promise<RebuildSummary> {
  const run = () => runRebuild(config, workspaceId, opts.embedStored ?? true);
  const before = passes.get(workspaceId);
  const pass = before ? before.then(run, run) : run();
  passes.set(workspaceId, pass);
  const over = () => { if (passes.get(workspaceId) === pass) passes.delete(workspaceId); };
  pass.then(over, over);
  return pass;
}

async function runRebuild(
  config: ServerConfig,
  workspaceId: string,
  embedStored: boolean,
): Promise<RebuildSummary> {
  const sb = getServiceClient(config);
  const embedder: EmbeddingProvider = await getEmbedderForWorkspace(config, workspaceId);
  const budget = await resolveEmbeddingBudget(config, workspaceId);
  let remainingBudget = isUsableEmbeddingProvider(embedder) ? budget : 0;

  const summary: RebuildSummary = {
    ok: true,
    terminalState: 'completed',
    chunksCreated: 0,
    chunksUpdated: 0,
    chunksSkipped: 0,
    chunksDeleted: 0,
    staleSourcesReconciled: 0,
    embeddingsGenerated: 0,
    embeddingFailures: 0,
    embeddingsRefused: 0,
    embeddingsPending: 0,
    embeddingProvider: embedder.name,
    embeddingModel: embedder.model,
    embeddingBudget: budget,
    embeddingBudgetUsed: 0,
    sourcesProcessed: 0,
  };

  /** First hard failure wins; later failures never downgrade the code. */
  const fail = (code: RebuildErrorCode): void => {
    summary.ok = false;
    summary.terminalState = 'failed';
    if (!summary.errorCode) summary.errorCode = code;
  };
  /** Set when ANY required write failed — blocks destructive reconciliation. */
  let indexWritesTrustworthy = true;
  /**
   * Phase 6-S5-R7 — the SINGLE canonical predicate for "everything this
   * rebuild depends on is verified". It starts true and can only ever go
   * false: every prerequisite failure (article query, Q&A query, business
   * profile lookup, chunk read/write/delete) clears it, and the destructive
   * sweep reads this one flag instead of re-deriving a partial condition per
   * call site. A missing vector is not one of them: it says nothing about
   * which articles there are.
   */
  let rebuildTrustworthy = true;
  const distrust = (): void => { rebuildTrustworthy = false; };
  let failedInARow = 0;
  let billingDenial: BillingDenial | null = null;
  /** The workspace's own provider cannot make these vectors at all. */
  let providerRefuses = false;
  const applyIndexResult = (r: Awaited<ReturnType<typeof indexSource>>): void => {
    summary.chunksCreated += r.chunksCreated;
    summary.chunksUpdated += r.chunksUpdated;
    summary.chunksSkipped += r.chunksSkipped;
    summary.chunksDeleted += r.chunksDeleted;
    summary.embeddingsGenerated += r.embeddingsGenerated;
    summary.embeddingFailures += r.embeddingFailures;
    summary.embeddingsRefused += r.embeddingsRefused;
    summary.embeddingsPending += r.embeddingsPending;
    remainingBudget = Math.max(0, remainingBudget - r.embeddingsGenerated - r.embeddingFailures);
    if (!r.ok) {
      indexWritesTrustworthy = false;
      distrust();
      fail(
        r.errorCode === 'chunk_read_failed'
          ? 'chunk_query_failed'
          : r.errorCode === 'chunk_delete_failed'
            ? 'chunk_delete_failed'
            : 'chunk_write_failed',
      );
    }
    if (r.providerRefuses) {
      providerRefuses = true;
      remainingBudget = 0;
    }
    if (r.embeddingsGenerated > 0) failedInARow = 0;
    else if (r.embeddingFailures > 0) failedInARow += 1;
    if (failedInARow >= FAILED_SOURCES_IN_A_ROW) remainingBudget = 0;
  };
  /** One source, within the budget that is left. */
  const indexOne = async (source: Omit<IndexSourceInput, 'workspaceId'>): Promise<void> => {
    const { result, denied } = await indexWithOrWithoutVector(
      config, { workspaceId, ...source }, embedder, { remainingEmbedBudget: remainingBudget },
    );
    if (denied) {
      // Not a transient per-item error: every further embedding of this
      // rebuild would be refused the same way, so none is asked for.
      billingDenial = denied;
      remainingBudget = 0;
    }
    applyIndexResult(result);
    if (source.chunks.length) summary.sourcesProcessed += 1;
  };

  // 1) Published KB articles
  //
  // Phase 6-S5-R4 — the eligible-article set is the ONLY input the
  // reconciliation sweep uses to decide what to retire. If this query fails we
  // must NOT treat "no rows" as "nothing is eligible", otherwise a transient
  // database error would wipe the entire KB index. The failure is recorded and
  // the sweep is skipped.
  //
  // Simple billing phase 4 — articles the plan has locked (over
  // max_kb_articles) are not eligible: the sweep below retires their chunks,
  // and the catch-up after an upgrade or a delete indexes them again. An
  // unreadable lock state locks nothing (fail open), so it never retires.
  //
  // Every eligible article, page by page: the data layer caps a read at
  // DATABASE_MAX_ROWS, and an article missing from this set would have its
  // chunks retired by the sweep below.
  const [{ data: publishedArticles, error: articlesError }, kbLock] = await Promise.all([
    readRowsByKey<Record<string, unknown>>('id', (after, size) => keyPage(sb
      .from('knowledge_base_articles')
      .select('id, slug, locale, title, content, status, created_at')
      .eq('workspace_id', workspaceId)
      .eq('status', 'published')
      .eq('used_by_ai', true), 'id', after, size)),
    resolveKbLock(config, workspaceId),
  ]);
  const articleSetTrustworthy = !articlesError;
  if (articlesError) { distrust(); fail('kb_article_query_failed'); }
  const articles = (publishedArticles || []).filter((a) => !isKbArticleLocked(kbLock, a));
  const eligibleArticleIds = new Set<string>(articles.map((a) => a.id as string));
  for (const a of articles) {
    await indexOne({
      sourceType: 'kb_article',
      sourceId: a.id as string,
      title: a.title as string,
      locale: (a.locale as string) || null,
      sourceUrl: helpArticlePath(a as { slug?: string | null; locale?: string | null }),
      chunks: chunkText([a.title, a.content].filter(Boolean).join('\n\n')),
    });
  }

  // 2) Enabled Q&A
  //
  // A failed query must never be read as "no Q&A exist": that would let the
  // rebuild report success on an untrusted, empty source set. Read page by
  // page like the articles, or the pairs past DATABASE_MAX_ROWS are left out.
  const { data: qnas, error: qnasError } = await readRowsByKey<Record<string, unknown>>('id', (after, size) => keyPage(sb
    .from('ai_agent_qna')
    .select('id, question, answer, locale, enabled')
    .eq('workspace_id', workspaceId)
    .eq('enabled', true), 'id', after, size));
  if (qnasError) { distrust(); fail('qna_query_failed'); }
  for (const q of qnasError ? [] : (qnas || [])) {
    await indexOne({
      sourceType: 'qna',
      sourceId: q.id as string,
      title: q.question as string,
      locale: (q.locale as string) || null,
      chunks: chunkQna(q.question as string, q.answer as string),
    });
  }

  // 3) Business profile
  //
  // An absent/empty profile is a VALID state, and what an earlier pass indexed
  // of it is retired. A settings lookup FAILURE is not — it is
  // indistinguishable from "empty" unless we detect it explicitly.
  let profileText = '';
  let profileOk = true;
  try {
    const settings = await getOrCreateSettings(config, workspaceId);
    profileText = [
      settings.business_description,
      settings.instructions?.custom_instructions,
    ].filter(Boolean).join('\n\n');
  } catch {
    profileOk = false;
    distrust();
    fail('business_profile_query_failed');
  }
  if (profileOk) {
    await indexOne({
      sourceType: 'business_profile',
      sourceId: workspaceId,
      title: 'Business profile',
      chunks: chunkText(profileText),
    });
  }

  // 4) Reconciliation sweep — Phase 6-S5-R3.
  //
  // Indexing above only ADDS/UPDATES. Articles that were deleted, unpublished,
  // archived or flagged used_by_ai=false leave stale chunks behind, so every
  // kb_article chunk whose source_id is not in the eligible set is retired.
  // Scoped to source_type='kb_article' — Q&A and business-profile chunks are
  // never touched here.
  //
  // The sweep is DESTRUCTIVE, so Phase 6-S5-R7 gates it on the single
  // canonical `rebuildTrustworthy` predicate: ANY prerequisite failure
  // anywhere above (article query, Q&A query, business-profile lookup, chunk
  // read/write/delete) blocks it entirely. Embeddings are not one: what was
  // deleted leaves the index while the provider is down or the AI credit is
  // used up, too.
  // A blocked sweep is reported as non-terminal so the outbox event is
  // retried rather than marked processed on unverified data.
  const reconciliationAllowed =
    rebuildTrustworthy && articleSetTrustworthy && indexWritesTrustworthy;
  let reconciliationFailed = false;
  const reconciliationBlocked = !reconciliationAllowed;
  if (reconciliationAllowed) {
    // Every live kb_article chunk, page by page (DATABASE_MAX_ROWS caps a
    // single read): a chunk past the cap would never be retired.
    const { data: kbChunks, error: chunksError } = await readRowsByKey<{ id: string; source_id: string }>('id', (after, size) => keyPage(sb
      .from('ai_knowledge_chunks')
      .select('id, source_id')
      .eq('workspace_id', workspaceId)
      .eq('source_type', 'kb_article')
      .neq('status', 'deleted'), 'id', after, size));
    if (chunksError) {
      reconciliationFailed = true;
      distrust();
      fail('chunk_query_failed');
    } else {
      const staleSourceIds = Array.from(
        new Set(
          (kbChunks || [])
            .map((c) => c.source_id as string)
            .filter((id) => id && !eligibleArticleIds.has(id)),
        ),
      );
      if (staleSourceIds.length > 0) {
        let retiredCount = 0;
        let retireFailed = false;
        for (let i = 0; i < staleSourceIds.length && !retireFailed; i += RETIRE_BATCH) {
          const { data: retired, error: retireError } = await sb
            .from('ai_knowledge_chunks')
            .update({ status: 'deleted', updated_at: new Date().toISOString() })
            .eq('workspace_id', workspaceId)
            .eq('source_type', 'kb_article')
            .neq('status', 'deleted')
            .in('source_id', staleSourceIds.slice(i, i + RETIRE_BATCH))
            .select('id');
          if (retireError) retireFailed = true;
          else retiredCount += (retired || []).length;
        }
        if (retireFailed) {
          reconciliationFailed = true;
          distrust();
          fail('chunk_reconciliation_failed');
        } else {
          summary.staleSourcesReconciled = staleSourceIds.length;
          summary.chunksDeleted += retiredCount;
        }
      }
    }
  }
  if (reconciliationBlocked || reconciliationFailed) {
    summary.reconciliationSkipped = true;
    // `fail` keeps the FIRST code, so the precise upstream classification is
    // preserved; a block with no earlier cause is attributed to the skip itself.
    fail(reconciliationFailed ? 'chunk_reconciliation_failed' : 'reconciliation_skipped_untrusted');
  }

  // 5) Uploaded files, the pages of websites and learned answers
  //
  // Their text is not read here: what was stored without a vector is embedded
  // from the stored text. After the sweep, which does not depend on it.
  if (isUsableEmbeddingProvider(embedder)) {
    const { data: bare, error: bareError } = await readRowsByKey<{ id: string; source_type: SourceType; source_id: string }>('id', (after, size) => keyPage(sb
      .from('ai_knowledge_chunks')
      .select('id, source_type, source_id')
      .eq('workspace_id', workspaceId)
      .in('source_type', ['file', 'web_page', 'learned_qna'])
      .eq('status', 'active')
      .is('embedding', null), 'id', after, size));
    if (bareError) fail('chunk_query_failed');
    const sources = new Map<string, StoredSource>();
    for (const { source_type: sourceType, source_id: sourceId } of bareError ? [] : bare) {
      const key = `${sourceType}:${sourceId}`;
      const source = sources.get(key)
        ?? { sourceType, sourceId, rowId: sourceType === 'web_page' ? deriveWebPageParentSourceId(sourceId, null) : sourceId, chunks: 0 };
      source.chunks += 1;
      sources.set(key, source);
    }
    const embedded = new Map<string, SourceType>();
    for (const source of sources.values()) {
      const { sourceType, sourceId, rowId, chunks } = source;
      // Asked just before its turn: a source that is being read embeds what it
      // lacks itself, and a text is not embedded (and billed) by both.
      const state = await storedSourceState(sb, workspaceId, source);
      if (state === null) { fail('chunk_query_failed'); break; }
      if (state === 'unused') continue;
      if (!embedStored || state === 'being_read' || remainingBudget <= 0) {
        summary.embeddingsPending += chunks;
        continue;
      }
      try {
        const result = await embedStoredChunks(config, { workspaceId, sourceType, sourceId }, embedder, { remainingEmbedBudget: remainingBudget });
        applyIndexResult(result);
        summary.sourcesProcessed += 1;
        if (result.embeddingsGenerated > 0 && sourceType !== 'learned_qna') embedded.set(rowId, sourceType);
      } catch (err) {
        console.warn(`[ai-agent.knowledgeIndex.sync] ${sourceType} billing denial:`, errorMessage(err));
        billingDenial = isAllowanceExhausted(err) ? 'credit' : 'billing';
        remainingBudget = 0;
        summary.embeddingsPending += chunks;
      }
    }
    for (const [rowId, sourceType] of embedded) await writeEmbeddedCount(sb, workspaceId, rowId, sourceType);
  }

  summary.embeddingBudgetUsed = budget - remainingBudget;
  if (providerRefuses) {
    // Nor would it make the rest: no later pass is waited for.
    summary.embeddingsRefused += summary.embeddingsPending;
    summary.embeddingsPending = 0;
  }

  // Phase 6-S5-R6 — STRICT partial-embedding policy.
  //
  // A rebuild that produced ANY embedding failure is not complete: the chunks
  // that failed have no vector and would silently never be retried once the
  // event is marked processed. Deployments with NO usable provider run a
  // documented keyword-only index and still complete normally. One that only
  // came to the end of its budget is complete for what it did, and says how
  // much is left (`embeddingsPending`). So is one whose rest the provider
  // refuses for good (`embeddingsRefused`): waiting changes nothing there.
  // A billing denial is a wait too, never an error of the event's own.
  if (summary.terminalState === 'completed' && billingDenial) {
    summary.ok = false;
    summary.terminalState = billingDenial === 'credit' ? 'deferred_ai_credit' : 'deferred_provider_unavailable';
    summary.errorCode = 'embedding_failed';
  }
  if (
    summary.terminalState === 'completed' &&
    isUsableEmbeddingProvider(embedder) &&
    summary.embeddingFailures > 0
  ) {
    summary.ok = false;
    summary.terminalState = 'deferred_provider_unavailable';
    summary.errorCode = 'embedding_provider_unavailable';
  }

  return summary;
}

export interface KnowledgeIndexStatus {
  activeChunks: number;
  embeddedChunks: number;
  staleChunks: number;
  deletedChunks: number;
  bySourceType: Record<string, number>;
  byLocale: Record<string, number>;
  lastUpdated: string | null;
  embeddingProvider: string | null;
  embeddingModel: string | null;
  embeddingProviderAvailable: boolean;
}

export async function getKnowledgeIndexStatus(
  config: ServerConfig,
  workspaceId: string,
): Promise<KnowledgeIndexStatus> {
  const sb = getServiceClient(config);
  const status: KnowledgeIndexStatus = {
    activeChunks: 0,
    embeddedChunks: 0,
    staleChunks: 0,
    deletedChunks: 0,
    bySourceType: {},
    byLocale: {},
    lastUpdated: null,
    embeddingProvider: null,
    embeddingModel: null,
    embeddingProviderAvailable: false,
  };

  // The data layer caps a read at DATABASE_MAX_ROWS, so the totals are exact
  // counts and the breakdowns are read page by page (two narrow columns, not
  // the vectors).
  const chunks = () => sb.from('ai_knowledge_chunks');
  const counted = () => chunks().select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
  const countOf = async (query: PromiseLike<{ count: number | null }>): Promise<number> => (await query).count || 0;
  const [active, stale, deleted, embedded, live, provider, newest] = await Promise.all([
    countOf(counted().eq('status', 'active')),
    countOf(counted().eq('status', 'stale')),
    countOf(counted().eq('status', 'deleted')),
    countOf(counted().eq('status', 'active').not('embedding', 'is', null)),
    readRows<{ id: string; source_type: string; locale: string | null }>((from, to) => chunks()
      .select('id, source_type, locale')
      .eq('workspace_id', workspaceId)
      .neq('status', 'deleted')
      .order('id', { ascending: true })
      .range(from, to)),
    chunks()
      .select('embedding_provider, embedding_model')
      .eq('workspace_id', workspaceId)
      .not('embedding_provider', 'is', null)
      .limit(1)
      .maybeSingle(),
    chunks()
      .select('updated_at')
      .eq('workspace_id', workspaceId)
      .not('updated_at', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  status.activeChunks = active;
  status.staleChunks = stale;
  status.deletedChunks = deleted;
  status.embeddedChunks = embedded;
  for (const r of live.data) {
    status.bySourceType[r.source_type] = (status.bySourceType[r.source_type] || 0) + 1;
    const loc = r.locale || 'unknown';
    status.byLocale[loc] = (status.byLocale[loc] || 0) + 1;
  }
  const providerRow = provider.data as { embedding_provider?: string | null; embedding_model?: string | null } | null;
  if (providerRow?.embedding_provider) {
    status.embeddingProvider = providerRow.embedding_provider;
    status.embeddingModel = providerRow.embedding_model || null;
  }
  status.lastUpdated = ((newest.data as { updated_at?: string | null } | null)?.updated_at) ?? null;

  try {
    const embedder = await getEmbedderForWorkspace(config, workspaceId);
    status.embeddingProviderAvailable = isUsableEmbeddingProvider(embedder);
    if (!status.embeddingProvider) {
      status.embeddingProvider = embedder.name;
      status.embeddingModel = embedder.model;
    }
  } catch { /* best-effort */ }

  return status;
}