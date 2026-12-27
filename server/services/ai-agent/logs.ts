/**
 * AI Agent — run logs.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { readRows } from '../../lib/pagedRows.js';
import { MAX_PAGE, isPastLastRow, wholeNumberIn } from '../../lib/pageParams.js';
import { redactSecrets } from '../../lib/redactSecrets.js';

export interface LogRunInput {
  workspaceId: string;
  conversationId?: string | null;
  visitorMessageId?: string | null;
  runType: 'playground' | 'auto_reply' | 'suggestion' | 'handoff' | 'skip';
  mode?: string | null;
  status: 'skipped' | 'replied' | 'suggested' | 'handoff' | 'failed' | 'no_answer';
  inputText?: string | null;
  outputText?: string | null;
  skipReason?: string | null;
  errorMessage?: string | null;
  provider?: string | null;
  model?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  creditsUsed?: number;
  kbArticleIds?: string[];
  confidence?: number | null;
  metadata?: Record<string, unknown>;
}

export async function logRun(config: ServerConfig, input: LogRunInput): Promise<string | null> {
  const sb = getServiceClient(config);
  const fullRow = {
    workspace_id: input.workspaceId,
    conversation_id: input.conversationId ?? null,
    visitor_message_id: input.visitorMessageId ?? null,
    run_type: input.runType,
    mode: input.mode ?? null,
    status: input.status,
    input_text: input.inputText ?? null,
    output_text: input.outputText ?? null,
    skip_reason: input.skipReason ?? null,
    error_message: redactErrorMessage(input.errorMessage),
    provider: input.provider ?? null,
    model: input.model ?? null,
    prompt_tokens: input.promptTokens ?? null,
    completion_tokens: input.completionTokens ?? null,
    credits_used: input.creditsUsed ?? 0,
    kb_article_ids: input.kbArticleIds ?? [],
    confidence: input.confidence ?? null,
    metadata: input.metadata ?? {},
  };
  const { data, error } = await sb
    .from('ai_agent_runs')
    .insert(fullRow)
    .select('id')
    .single();
  if (!error) return data?.id || null;

  // A diagnostic/enrichment field must never suppress an otherwise ready AI
  // reply: older self-host schemas can lack one of the optional columns, or
  // refuse a value. First without what was refused, and nothing else, so the
  // run keeps its model, tokens, confidence, sources and topics; then the
  // stable core contract, so delivery still has a durable run id. The redacted
  // first error stays in the row for operators to diagnose.
  const firstError = redactErrorMessage(error.message) || 'run_log_insert_failed';
  const degraded = { log_enrichment_degraded: true, log_enrichment_error: firstError };
  const refused = refusedColumn(error.message);
  if (refused) {
    console.warn(`[ai-agent] logRun insert failed; retrying without ${refused}:`, firstError);
    const { [refused]: _refused, ...kept } = fullRow;
    const { data: keptData, error: keptError } = await sb
      .from('ai_agent_runs')
      .insert({ ...kept, ...(refused === 'metadata' ? {} : { metadata: { ...fullRow.metadata, ...degraded } }) })
      .select('id')
      .single();
    if (!keptError) return keptData?.id || null;
  }
  console.warn('[ai-agent] full logRun insert failed; retrying core row:', firstError);
  const { data: fallbackData, error: fallbackError } = await sb
    .from('ai_agent_runs')
    .insert({
      workspace_id: input.workspaceId,
      conversation_id: input.conversationId ?? null,
      visitor_message_id: input.visitorMessageId ?? null,
      run_type: input.runType,
      mode: input.mode ?? null,
      status: input.status,
      input_text: input.inputText ?? null,
      output_text: input.outputText ?? null,
      skip_reason: input.skipReason ?? null,
      error_message: redactErrorMessage(input.errorMessage),
      credits_used: input.creditsUsed ?? 0,
      metadata: degraded,
    })
    .select('id')
    .single();
  if (fallbackError) {
    console.warn('[ai-agent] core logRun insert failed:', redactErrorMessage(fallbackError.message));
    return null;
  }
  return fallbackData?.id || null;
}

/** The columns a run can do without (the core row keeps the others). */
const OPTIONAL_RUN_COLUMNS = ['kb_article_ids', 'provider', 'model', 'prompt_tokens', 'completion_tokens', 'confidence', 'metadata'] as const;

/** The optional column a refused insert is about: the article ids for a value that is no uuid, else the one it names. */
function refusedColumn(message: string | null | undefined): typeof OPTIONAL_RUN_COLUMNS[number] | null {
  const text = String(message || '');
  if (/type uuid/i.test(text)) return 'kb_article_ids';
  return OPTIONAL_RUN_COLUMNS.find((column) => new RegExp(`\\b${column}\\b`).test(text)) ?? null;
}

/**
 * Strips credential-looking material out of provider error strings before they
 * are persisted (run logs are visible to workspace operators).
 */
export function redactErrorMessage(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return redactSecrets(raw);
}

/**
 * Promotes a provisional run row to its final state. Used by the delivery
 * stage so a run is only ever marked `replied`/`suggested` (and billed) AFTER
 * the visitor-facing message actually persisted.
 */
export interface FinalizeRunResult {
  ok: boolean;
  /** Redacted failure detail when the accounting transition did not persist. */
  error?: string;
  /** Number of update attempts made (1 = succeeded first try). */
  attempts: number;
}

export async function finalizeRun(
  config: ServerConfig,
  runId: string | null,
  patch: {
    status: LogRunInput['status'];
    creditsUsed?: number;
    errorMessage?: string | null;
    metadata?: Record<string, unknown>;
  },
  opts: { attempts?: number } = {},
): Promise<FinalizeRunResult> {
  // A null runId means the run row itself never persisted — the caller must
  // not claim the accounting transition succeeded.
  if (!runId) return { ok: false, error: 'missing_run_id', attempts: 0 };
  const sb = getServiceClient(config);
  const update: Record<string, unknown> = { status: patch.status };
  if (typeof patch.creditsUsed === 'number') update.credits_used = patch.creditsUsed;
  if (patch.errorMessage !== undefined) update.error_message = redactErrorMessage(patch.errorMessage);
  if (patch.metadata) update.metadata = patch.metadata;

  const maxAttempts = Math.max(1, Math.min(opts.attempts ?? 2, 5));
  let lastError = 'unknown_error';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { error } = await sb.from('ai_agent_runs').update(update).eq('id', runId);
    if (!error) return { ok: true, attempts: attempt };
    lastError = redactErrorMessage(error.message) || 'unknown_error';
    console.warn('[ai-agent] finalizeRun failed:', { runId, attempt, error: lastError });
  }
  return { ok: false, error: lastError, attempts: maxAttempts };
}

export async function listRuns(
  config: ServerConfig,
  workspaceId: string,
  opts: { limit?: number } = {},
) {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('ai_agent_runs')
    .select(`${RUN_LIST_COLUMNS},output_text,metadata`)
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(wholeNumberIn(opts.limit, 50, 1, 200));
  if (error) throw new Error(error.message);
  return ((data || []) as unknown as Array<Record<string, unknown> & { metadata: Record<string, unknown> | null }>)
    .map((run) => ({ ...run, metadata: runListMetadata(run.metadata) }));
}

const RUN_LIST_COLUMNS = 'id,run_type,mode,status,input_text,skip_reason,error_message,confidence,created_at,conversation_id';

/** What the Analytics page counts of a run's metadata. The rest (the prompt, the retrieval) is the run inspector's. */
function runListMetadata(metadata: Record<string, unknown> | null): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const key of ['topics', 'detectedTopics', 'handoffReason']) {
    if (metadata?.[key] !== undefined) kept[key] = metadata[key];
  }
  return kept;
}

/** With what the automations of the run left out (engine/contextStage.ts): two small lists, never the metadata itself. */
const PAGED_RUN_COLUMNS = `${RUN_LIST_COLUMNS},trigger_skips:metadata->message_triggers->skipped,workflow_skips:metadata->workflows->skippedActions`;

type Skipped = { name?: string | null; workflow_name?: string | null; reason?: string | null } | null;

/** The run with the names of the automations whose message was not sent, because it is not in the visitor's language. */
function pagedRun({ trigger_skips, workflow_skips, ...run }: Record<string, unknown>): Record<string, unknown> {
  const skipped = [trigger_skips, workflow_skips].flatMap((list) => (Array.isArray(list) ? list as Skipped[] : []));
  const names = skipped.flatMap((s) => (s?.reason === 'language_mismatch' ? s.name || s.workflow_name || [] : []));
  return names.length ? { ...run, unsent_for_language: [...new Set(names)] } : run;
}

const RUN_FILTER_STATUSES: Record<string, string[]> = {
  answered: ['replied'],
  suggested: ['suggested'],
  handoff: ['handoff'],
  no_answer: ['no_answer', 'skipped'],
  needs_review: ['failed'],
};

/**
 * Paginated + searchable run listing for the Activity page.
 * Filtering/searching happens in Postgres so the client never loads the
 * full history into memory.
 */
export async function listRunsPaged(
  config: ServerConfig,
  workspaceId: string,
  opts: { page?: number; pageSize?: number; search?: string; filter?: string } = {},
) {
  const sb = getServiceClient(config);
  const pageSize = wholeNumberIn(opts.pageSize, 20, 1, 200);
  const page = wholeNumberIn(opts.page, 1, 1, MAX_PAGE);
  const from = (page - 1) * pageSize;

  const statuses = opts.filter && opts.filter !== 'all' ? RUN_FILTER_STATUSES[opts.filter] : undefined;
  const search = (opts.search || '').trim();
  const matching = (head: boolean) => {
    let q = sb
      .from('ai_agent_runs')
      .select(PAGED_RUN_COLUMNS, { count: 'exact', head })
      .eq('workspace_id', workspaceId);
    if (statuses) q = q.in('status', statuses);
    if (search) {
      const safe = search.replace(/[%,()]/g, ' ').slice(0, 120);
      q = q.ilike('input_text', `%${safe}%`);
    }
    return q;
  };

  let { data, error, count } = await matching(false)
    .order('created_at', { ascending: false })
    .range(from, from + pageSize - 1);
  if (isPastLastRow(error)) ({ data, error, count } = await matching(true));
  if (error) throw new Error(error.message);
  const total = count ?? 0;
  return {
    runs: ((data || []) as unknown as Array<Record<string, unknown>>).map(pagedRun),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function summarize(config: ServerConfig, workspaceId: string) {
  const sb = getServiceClient(config);
  // Last 30 days
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  // Every run of the window, page by page: the data layer caps a read at
  // DATABASE_MAX_ROWS, which would cut the totals (credits included) short.
  const { data } = await readRows<{ id: string; run_type: string | null; status: string | null; credits_used: number | null; confidence: number | null }>((from, to) => sb
    .from('ai_agent_runs')
    .select('id,run_type,status,credits_used,confidence')
    .eq('workspace_id', workspaceId)
    .gte('created_at', since)
    .order('id', { ascending: true })
    .range(from, to));
  const rows = data || [];
  const total = rows.length;
  let replies = 0, suggestions = 0, handoffs = 0, noAnswer = 0, failed = 0;
  let credits = 0, confSum = 0, confN = 0;
  for (const r of rows) {
    if (r.status === 'replied') replies++;
    else if (r.status === 'suggested') suggestions++;
    else if (r.status === 'handoff') handoffs++;
    else if (r.status === 'no_answer') noAnswer++;
    else if (r.status === 'failed') failed++;
    credits += r.credits_used || 0;
    if (typeof r.confidence === 'number') { confSum += r.confidence; confN++; }
  }
  return {
    range: '30d',
    total,
    replies,
    suggestions,
    handoffs,
    no_answer: noAnswer,
    failed,
    credits_used: credits,
    avg_confidence: confN ? confSum / confN : null,
  };
}