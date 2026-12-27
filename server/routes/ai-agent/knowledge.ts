/**
 * AI Agent router — knowledge domain.
 *
 * Mechanically extracted from the original server/routes/aiAgent.ts (Phase 3
 * router split). Route paths, middleware order, auth, validation, rate
 * limits and response shapes are unchanged from the original file.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import { boundedArray } from '../../lib/boundedZod.js';
import { wholeNumberIn } from '../../lib/pageParams.js';
import { keyPage, readRowsByKey } from '../../lib/pagedRows.js';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { recordSourceSyncLog } from '../../services/ai-agent/sourceSyncLog.js';
import { routeParam } from '../../lib/routeParams.js';
import { requireModule } from '../../middleware/featureGating.js';
import { getSourceHealth, type HealthSourceType } from '../../services/ai-agent/sourceHealth.js';
import { syncKnowledgeSource, rebuildWorkspaceIndex, getKnowledgeIndexStatus } from '../../services/ai-agent/knowledgeIndex/sync.js';
import { enqueueKnowledgeBaseCatchup } from '../../services/ai-agent/knowledgeIndex/kbEvents.js';
import type { IndexSourceResult } from '../../services/ai-agent/knowledgeIndex/indexer.js';
import { buildTrainOverview, listChunks, rebuildSingleSource } from '../../services/ai-agent/train.js';
import { resolveAiAgentDataLimits, countSourceJobsThisMonth } from '../../services/ai-agent/limits.js';
import { queueWebsiteCrawl, cancelSourceSyncJob, type QueuedWebsiteCrawl } from '../../services/ai-agent/sourceJobs.js';
import { processOne as processOneSourceJob, getWorkerInfo, sourceSyncRunsInProcess } from '../../services/ai-agent/sourceWorker.js';
import { generatePendingCandidates } from '../../services/ai-agent/learning/generator.js';
import { normalizeQuestion } from '../../services/ai-agent/learning/normalize.js';
import {
  deleteAiFile,
  pauseAiFile, resumeAiFile, resolveFileLimits,
  queueAiFileIngest, queueReindexAiFile,
  IngestError,
} from '../../services/ai-agent/files/fileIngestion.js';
import { SUPPORTED_MIMES, isSupportedMime } from '../../services/ai-agent/files/parsers.js';
import { underPlanLimit } from '../../../shared/planLimits.js';
import { authorizeMember, authorizeOwnerOrAdmin, isOwnerOrAdmin, requireWorkspace } from './shared.js';
import { serverConfigOf } from '../../lib/workspaceAuth.js';
import { errorMessage } from '../../lib/errorMessage.js';
import { resolveKbArticleQuota, isKbQuotaDenied, kbArticleLimitReached } from '../../services/billing/kbArticleQuota.js';
import { insertWithinPlanLimit } from '../../services/billing/planLimitedInsert.js';
import { kbSearchText } from '../../services/knowledge-base/widgetSearch.js';
import { kbFoldPattern } from '../../services/knowledge-base/widgetSuggest.js';
import { isMissingColumnError } from '../../lib/missingColumn.js';
import { questionFlowRefused } from '../../services/widget/flows/questions.js';
import { FLOWS_MIGRATION_REQUIRED } from '../../../shared/widgetFlows.js';

export const knowledgeRouter: Router = express.Router();


/** Entries per page of GET /qna, and its largest page. */
const QNA_PAGE = 500;

/** A whole number from a query string, within its bounds. */
function queryNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'string' && /^\d{1,9}$/.test(raw) ? Number(raw) : fallback;
  return Math.min(max, Math.max(min, n));
}

// ─── Q&A CRUD ───
// Newest first, a page at a time (`offset`, `limit`), of one language
// (`locale`) or with a text in the question or the answer (`q`, folded as the
// articles' search folds it) when asked.
// `total` is how many match, `counts` what the workspace has in all.
knowledgeRouter.get('/qna', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const sb = getServiceClient(config);
  const limit = queryNumber(req.query.limit, QNA_PAGE, 1, QNA_PAGE);
  const offset = queryNumber(req.query.offset, 0, 0, 1_000_000);
  const locale = typeof req.query.locale === 'string' ? req.query.locale.trim().slice(0, 10) : '';
  const search = typeof req.query.q === 'string' ? kbFoldPattern(kbSearchText(req.query.q).trim().slice(0, 200)) : null;
  const listed = () => sb.from('ai_agent_qna').select('*').eq('workspace_id', workspaceId);
  const counted = () => sb.from('ai_agent_qna').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
  const matching = <Q extends ReturnType<typeof listed>>(query: Q): Q => {
    const ofLocale = locale ? query.eq('locale', locale) : query;
    if (!search) return ofLocale;
    return ofLocale.or(`question.imatch."${search}",answer.imatch."${search}"`);
  };
  const [page, total, all, enabled] = await Promise.all([
    // An import gives its entries one created_at: the id keeps the pages apart.
    // Counted by itself: a page past the end is an error once it is counted, and
    // entries deleted meanwhile put the next page there.
    matching(listed()).order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit - 1),
    matching(counted()),
    counted(),
    counted().eq('enabled', true),
  ]);
  const error = page.error || total.error || all.error || enabled.error;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({
    items: page.data || [],
    total: total.count ?? 0,
    counts: { all: all.count ?? 0, enabled: enabled.count ?? 0 },
  });
});

type QnaQuestionRow = { id: string; question: string | null; locale: string | null };

/**
 * Every Q&A question of the workspace (of one language when given), read page
 * by page past the data layer's rows per read. On an error the set is
 * incomplete: a caller writes nothing on it.
 */
function readQnaQuestions(config: ServerConfig, workspaceId: string, locale?: string) {
  const sb = getServiceClient(config);
  return readRowsByKey<QnaQuestionRow>('id', (after, size) => {
    const q = sb.from('ai_agent_qna').select('id, question, locale').eq('workspace_id', workspaceId);
    return keyPage(locale === undefined ? q : q.eq('locale', locale), 'id', after, size);
  });
}

/** The entry of that language that already asks a normalized question, `exceptId` aside. */
async function findQnaByQuestion(
  config: ServerConfig,
  args: { workspaceId: string; locale: string; normalized: string; exceptId?: string },
): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await readQnaQuestions(config, args.workspaceId, args.locale);
  if (error) return { id: null, error: error.message || 'qna_read_failed' };
  const hit = data.find((r) => r.id !== args.exceptId && normalizeQuestion(r.question || '') === args.normalized);
  return { id: hit?.id ?? null, error: null };
}

/** The guided flow the question starts in the widget (462c); '' and null are none. */
const qnaFlowSchema = z.union([z.literal('').transform(() => null), z.string().uuid().transform((id) => id.toLowerCase())]).nullable();

const qnaSchema = z.object({
  workspaceId: z.string().uuid(),
  question: z.string().min(1).max(500),
  answer: z.string().min(1).max(4000),
  locale: z.string().max(10).default('en'),
  enabled: z.boolean().default(true),
  flow_id: qnaFlowSchema.optional(),
});

knowledgeRouter.post('/qna', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = qnaSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  }
  const { workspaceId, ...row } = parsed.data;
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) {
    return res.status(403).json({ error: 'owner_or_admin_required' });
  }
  // Trim & normalize before validation/insertion (parity with /qna/bulk).
  const trimmedQuestion = (row.question || '').trim();
  const trimmedAnswer = (row.answer || '').trim();
  const trimmedLocale = ((row.locale || 'en') + '').trim().toLowerCase().slice(0, 10) || 'en';
  if (!trimmedQuestion) return res.status(400).json({ error: 'question_required' });
  if (!trimmedAnswer) return res.status(400).json({ error: 'answer_required' });
  const sb = getServiceClient(config);
  // Dedupe by workspace + locale + normalized question.
  const normalized = normalizeQuestion(trimmedQuestion);
  if (!normalized) return res.status(400).json({ error: 'question_required' });
  const dup = await findQnaByQuestion(config, { workspaceId, locale: trimmedLocale, normalized });
  if (dup.error) return res.status(500).json({ error: dup.error });
  if (dup.id) {
    return res.status(409).json({ error: 'duplicate_qna', existing_id: dup.id });
  }
  const refused = await questionFlowRefused(config, workspaceId, row.flow_id ?? null);
  if (refused) return res.status(refused.status).json(refused.body);
  const { data, error } = await sb
    .from('ai_agent_qna')
    .insert({
      workspace_id: workspaceId,
      question: trimmedQuestion,
      answer: trimmedAnswer,
      locale: trimmedLocale,
      enabled: row.enabled,
      ...(row.flow_id ? { flow_id: row.flow_id } : {}),
    })
    .select('*')
    .single();
  if (isMissingColumnError(error, ['flow_id'])) return res.status(409).json(FLOWS_MIGRATION_REQUIRED);
  if (error) return res.status(500).json({ error: error.message });
  // Best-effort knowledge index sync.
  syncKnowledgeSource(config, { workspaceId, sourceType: 'qna', sourceId: data.id }).catch(() => {});
  return res.status(201).json({ item: data });
});

knowledgeRouter.patch('/qna/:id', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const qnaId = routeParam(req.params.id);
  if (!qnaId) return res.status(400).json({ error: 'invalid_params' });
  const sb = getServiceClient(config);
  const { data: existing } = await sb
    .from('ai_agent_qna')
    .select('id, workspace_id, enabled, question, locale')
    .eq('id', req.params.id)
    .maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) {
    return res.status(403).json({ error: 'owner_or_admin_required' });
  }
  const allowed = ['question','answer','locale','enabled'];
  const patch: Record<string, unknown> = {};
  for (const k of allowed) if (k in req.body) patch[k] = (req.body as Record<string, unknown>)[k];
  if ('answer' in patch && (!patch.answer || !String(patch.answer).trim())) {
    return res.status(400).json({ error: 'answer_required' });
  }
  if ('question' in patch && (!patch.question || !String(patch.question).trim())) {
    return res.status(400).json({ error: 'question_required' });
  }
  if ('flow_id' in req.body) {
    const flow = qnaFlowSchema.safeParse((req.body as Record<string, unknown>).flow_id);
    if (!flow.success) return res.status(400).json({ error: 'invalid_params' });
    const refused = await questionFlowRefused(config, existing.workspace_id, flow.data, existing.id);
    if (refused) return res.status(refused.status).json(refused.body);
    patch.flow_id = flow.data;
  }
  // Duplicate-protection: if question or locale is changing, dedupe against
  // sibling rows in same (workspace_id, locale) using normalized form.
  if ('question' in patch || 'locale' in patch) {
    const finalQuestion = ('question' in patch ? String(patch.question) : (existing as { question?: string | null }).question) || '';
    const finalLocale = ('locale' in patch ? String(patch.locale) : ((existing as { locale?: string | null }).locale || 'en')) || 'en';
    const normalized = normalizeQuestion(finalQuestion);
    if (!normalized) return res.status(400).json({ error: 'question_required' });
    const dup = await findQnaByQuestion(config, {
      workspaceId: existing.workspace_id, locale: finalLocale, normalized, exceptId: existing.id,
    });
    if (dup.error) return res.status(500).json({ error: dup.error });
    if (dup.id) return res.status(409).json({ error: 'duplicate_qna', existing_id: dup.id });
  }
  const { data, error } = await sb.from('ai_agent_qna').update(patch).eq('id', req.params.id).select('*').single();
  if (isMissingColumnError(error, ['flow_id'])) return res.status(409).json(FLOWS_MIGRATION_REQUIRED);
  if (error) return res.status(500).json({ error: error.message });
  // syncKnowledgeSource already deactivates chunks when enabled=false (passes
  // empty chunks → indexer marks all as deleted) and re-indexes on enabled=true.
  syncKnowledgeSource(config, { workspaceId: existing.workspace_id, sourceType: 'qna', sourceId: qnaId }).catch(() => {});
  return res.json({ item: data });
});

knowledgeRouter.delete('/qna/:id', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_agent_qna').select('workspace_id').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) {
    return res.status(403).json({ error: 'owner_or_admin_required' });
  }
  // Deactivate runtime chunks BEFORE the row vanishes so retrieval can never
  // surface a Q&A whose source row is gone.
  await sb.from('ai_knowledge_chunks')
    .update({ status: 'deleted' })
    .eq('workspace_id', existing.workspace_id)
    .eq('source_type', 'qna')
    .eq('source_id', req.params.id);
  const { error } = await sb.from('ai_agent_qna').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
});

// ─── Q&A bulk import (owner/admin) ───
const qnaBulkSchema = z.object({
  workspaceId: z.string().uuid(),
  items: boundedArray(z.object({
    question: z.string().min(1).max(500),
    answer: z.string().min(1).max(4000),
    locale: z.string().max(10).optional(),
    enabled: z.boolean().optional(),
  }), 200, 1),
});
knowledgeRouter.post('/qna/bulk', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = qnaBulkSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  const { workspaceId, items } = parsed.data;
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  const sb = getServiceClient(config);
  // Pull existing normalized questions per locale to dedupe in-memory.
  const existing = await readQnaQuestions(config, workspaceId);
  if (existing.error) return res.status(500).json({ error: existing.error.message || 'qna_read_failed' });
  const existingKeys = new Set(
    existing.data.map((r) => `${(r.locale || 'en')}::${normalizeQuestion(r.question || '')}`)
  );
  const created: string[] = [];
  const skipped: { question: string; reason: string }[] = [];
  const errors: { question: string; error: string }[] = [];
  for (const it of items) {
    const rawQ = typeof it.question === 'string' ? it.question.trim() : '';
    const rawA = typeof it.answer === 'string' ? it.answer.trim() : '';
    const rawLocale = (typeof it.locale === 'string' ? it.locale.trim().toLowerCase() : '') || 'en';
    if (rawLocale.length > 10) { skipped.push({ question: it.question, reason: 'invalid_locale' }); continue; }
    if (!rawQ) { skipped.push({ question: it.question, reason: 'empty_question' }); continue; }
    if (!rawA) { skipped.push({ question: it.question, reason: 'empty_answer' }); continue; }
    const normalized = normalizeQuestion(rawQ);
    if (!normalized) { skipped.push({ question: it.question, reason: 'empty_question' }); continue; }
    const key = `${rawLocale}::${normalized}`;
    if (existingKeys.has(key)) { skipped.push({ question: it.question, reason: 'duplicate' }); continue; }
    existingKeys.add(key);
    const { data, error } = await sb
      .from('ai_agent_qna')
      .insert({ workspace_id: workspaceId, question: rawQ, answer: rawA, locale: rawLocale, enabled: it.enabled ?? true })
      .select('id').single();
    if (error) { skipped.push({ question: it.question, reason: 'insert_failed' }); errors.push({ question: it.question, error: error.message }); continue; }
    created.push(data.id);
    syncKnowledgeSource(config, { workspaceId, sourceType: 'qna', sourceId: data.id }).catch(() => {});
  }
  return res.json({ created: created.length, skipped: skipped.length, errors: errors.length, details: { skipped, errors } });
});

// ─── Q&A reindex single (owner/admin) ───
knowledgeRouter.post('/qna/:id/reindex', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const qnaId = routeParam(req.params.id);
  if (!qnaId) return res.status(400).json({ error: 'invalid_params' });
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_agent_qna').select('workspace_id, enabled').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  await syncKnowledgeSource(config, { workspaceId: existing.workspace_id, sourceType: 'qna', sourceId: qnaId });
  return res.json({ ok: true, indexed: existing.enabled !== false, skipped_disabled: existing.enabled === false });
});

// ─── GET /sources — registry placeholder ───
knowledgeRouter.get('/sources', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('ai_agent_sources')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('source_type');
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ sources: data || [] });
});

// ─────────────────────────────────────────────────────────────────────
// Pass 2 — Knowledge index endpoints
// ─────────────────────────────────────────────────────────────────────

const rebuildSchema = z.object({ workspaceId: z.string().uuid() });
knowledgeRouter.post('/knowledge-index/rebuild', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = rebuildSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const { workspaceId } = parsed.data;
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) {
    return res.status(403).json({ error: 'owner_or_admin_required' });
  }
  try {
    const summary = await rebuildWorkspaceIndex(config, workspaceId, { embedStored: false });
    // What it could not finish (its budget, a provider that is down), and what
    // files, websites and learned answers still lack, is gone on with by the
    // worker.
    if (!summary.ok || summary.embeddingsPending > 0) await enqueueKnowledgeBaseCatchup(config, workspaceId);
    return res.json(summary);
  } catch (err) {
    return res.status(500).json({ error: 'rebuild_failed', details: errorMessage(err) });
  }
});

knowledgeRouter.get('/knowledge-index/status', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const status = await getKnowledgeIndexStatus(config, workspaceId);
  return res.json(status);
});

// Per-source sync: called by clients after they save a KB article so the
// index stays fresh without forcing a full rebuild. Backend re-reads the
// source from the DB; client is not trusted to send content.
const syncSourceSchema = z.object({
  workspaceId: z.string().uuid(),
  sourceType: z.enum(['kb_article', 'qna', 'business_profile']),
  sourceId: z.string().min(1).max(200),
});
knowledgeRouter.post('/knowledge-index/sync-source', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = syncSourceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const { workspaceId, sourceType, sourceId } = parsed.data;
  const auth = await authorizeMember(req, res, config, workspaceId, { write: true });
  if (!auth) return;
  // Best-effort; never throws.
  await syncKnowledgeSource(config, { workspaceId, sourceType, sourceId });
  return res.json({ ok: true });
});

// ─────────────────────────────────────────────────────────────────────
// Pass E1 — Train / Data Hub overview + index diagnostics
// ─────────────────────────────────────────────────────────────────────

knowledgeRouter.get('/train/overview', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  try {
    const overview = await buildTrainOverview(config, workspaceId);
    return res.json(overview);
  } catch (err) {
    return res.status(500).json({ error: 'train_overview_failed', details: errorMessage(err) });
  }
});

knowledgeRouter.get('/knowledge-index/chunks', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const sourceType = req.query.sourceType ? String(req.query.sourceType) : null;
  const status = req.query.status ? String(req.query.status) : null;
  const query = req.query.query ? String(req.query.query).slice(0, 200) : null;
  const limit = req.query.limit ? Math.min(parseInt(String(req.query.limit), 10) || 50, 200) : 50;
  try {
    const r = await listChunks(config, workspaceId, { sourceType, status, query, limit });
    return res.json(r);
  } catch (err) {
    return res.status(500).json({ error: 'list_chunks_failed', details: errorMessage(err) });
  }
});

/** A crawl that was not started: over the plan's monthly sync jobs, or a retry with nothing to retry. */
function crawlRefused(res: Response, refused: Extract<QueuedWebsiteCrawl, { ok: false }>) {
  if (refused.error === 'plan_limit_reached') {
    return res.status(403).json({
      error: refused.error, detail: 'ai_kb_jobs_per_month', limit: refused.limit, used: refused.used,
    });
  }
  return res.status(409).json({ error: refused.error });
}

/**
 * The website routes do not act on a file: the file routes (/files/:id) keep a
 * file's chunks, jobs, stored original and place in the plan's file count in
 * step with its status.
 */
function refuseFileSource(res: Response, source: { source_type?: unknown }): boolean {
  if (source.source_type !== 'file') return false;
  res.status(400).json({ error: 'not_a_website_source' });
  return true;
}

const rebuildSourceSchema = z.object({
  workspaceId: z.string().uuid(),
  sourceType: z.enum(['kb_article', 'qna', 'business_profile', 'website', 'web_page']),
  sourceId: z.string().min(1).max(200),
});
knowledgeRouter.post('/knowledge-index/rebuild-source', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = rebuildSourceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const { workspaceId, sourceType, sourceId } = parsed.data;
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) {
    return res.status(403).json({ error: 'owner_or_admin_required' });
  }
  if (sourceType === 'website' || sourceType === 'web_page') {
    // Resolve website source (web_page rebuild is parent-source rebuild).
    const sb = getServiceClient(config);
    const websiteId = sourceType === 'website' ? sourceId : sourceId.split(':')[0];
    const { data: src } = await sb.from('ai_data_sources')
      .select('id, workspace_id, source_type, status').eq('id', websiteId).maybeSingle();
    if (!src || src.workspace_id !== workspaceId) {
      return res.status(404).json({ error: 'source_not_found' });
    }
    if (refuseFileSource(res, src)) return;
    if (src.status === 'deleted') return res.status(400).json({ error: 'source_deleted' });
    const queued = await queueWebsiteCrawl(config, {
      workspaceId, sourceId: src.id, jobType: 'website_rebuild', createdBy: auth.userId,
      withoutPlanLimit: auth.isAdmin,
    });
    if (queued.ok === false) return crawlRefused(res, queued);
    if (sourceSyncRunsInProcess()) {
      setImmediate(() => { processOneSourceJob(config).catch(() => {}); });
    }
    return res.json({ ok: true, jobId: queued.job.id, status: queued.job.status });
  }
  const r = await rebuildSingleSource(config, workspaceId, sourceType, sourceId);
  return res.json(r);
});

// ─────────────────────────────────────────────────────────────────────
// Pass 3 — Learning candidates
// ─────────────────────────────────────────────────────────────────────

knowledgeRouter.get('/learning-candidates', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  // A candidate is a visitor's question and an operator's answer to it.
  const auth = await authorizeOwnerOrAdmin(req, res, config, workspaceId);
  if (!auth) return;
  const status = String(req.query.status || 'pending');
  const sb = getServiceClient(config);
  let q = sb
    .from('ai_agent_learning_candidates')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(wholeNumberIn(req.query.limit, 200, 1, 500));
  if (status !== 'all') q = q.eq('status', status);
  const reason = String(req.query.reason || '').trim();
  if (reason) {
    // Filter strictly by the dedicated `reason` column (backfilled by migration).
    q = q.eq('reason', reason);
  }
  const locale = String(req.query.locale || '').trim();
  if (locale) q = q.eq('locale', locale);
  const search = String(req.query.q || '').trim();
  if (search) q = q.ilike('question_text', `%${search}%`);
  const { data, error } = await q;
  if (error) {
    console.error('[ai-agent] learning candidates read failed:', error.message);
    return res.status(500).json({ error: 'query_failed' });
  }
  return res.json({ items: data || [] });
});

// ─── POST /learning-candidates/generate ───
const generateSchema = z.object({
  workspaceId: z.string().uuid(),
  sinceIso: z.string().datetime().optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
// Phase: AI Agent route audit + selective gating.
// `/learning-candidates/generate` is a discrete new generation action that
// drafts brand-new pending candidates. It does not modify or finalize any
// existing candidate row, so denial only blocks NEW work — review/approve/
// reject/convert routes remain ungated. Owner/admin auth still enforced.
knowledgeRouter.post('/learning-candidates/generate', requireModule('ai_assistant'), async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = generateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  const auth = await authorizeMember(req, res, config, parsed.data.workspaceId);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  // zod's inferred output marks all properties optional under
  // `strictNullChecks: false`; workspaceId is required by the schema.
  const result = await generatePendingCandidates(config, {
    workspaceId: parsed.data.workspaceId,
    sinceIso: parsed.data.sinceIso,
    limit: parsed.data.limit,
  });
  return res.json(result);
});

// ─── PATCH /learning-candidates/:id ───
const candidatePatchSchema = z.object({
  question_text: z.string().min(1).max(500).optional(),
  suggested_answer: z.string().min(1).max(4000).optional(),
  locale: z.string().max(10).optional(),
  suggested_title: z.string().max(200).optional(),
});
knowledgeRouter.patch('/learning-candidates/:id', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const candidateId = routeParam(req.params.id);
  if (!candidateId) return res.status(400).json({ error: 'invalid_params' });
  const parsed = candidatePatchSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, cand.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  const sb = getServiceClient(config);
  // Trim + validate fields. Empty-after-trim is rejected.
  const patch: Record<string, unknown> = {};
  if (parsed.data.question_text !== undefined) {
    const q = parsed.data.question_text.trim();
    if (!q) return res.status(400).json({ error: 'question_required' });
    patch.question_text = q;
    patch.normalized_question = normalizeQuestion(q);
  }
  if (parsed.data.suggested_answer !== undefined) {
    const a = parsed.data.suggested_answer.trim();
    if (!a) return res.status(400).json({ error: 'answer_required' });
    patch.suggested_answer = a;
    if (cand.status === 'approved') {
      patch.answer_text = a;
    }
  }
  if (parsed.data.locale !== undefined) {
    const loc = (parsed.data.locale || '').trim().toLowerCase() || 'en';
    if (loc.length > 10) return res.status(400).json({ error: 'invalid_locale' });
    patch.locale = loc;
  }
  if (parsed.data.suggested_title !== undefined) patch.suggested_title = parsed.data.suggested_title;
  const reindexFields = ['question_text','suggested_answer','locale'] as const;
  const willReindex = cand.status === 'approved' && reindexFields.some((k) => k in patch);
  if (willReindex) {
    const finalAnswer = (patch.suggested_answer as string | undefined) ?? cand.suggested_answer ?? cand.answer_text;
    if (!finalAnswer || !String(finalAnswer).trim()) {
      return res.status(400).json({ error: 'answer_required' });
    }
  }
  if (willReindex) {
    const finalQuestion = (patch.question_text as string | undefined) ?? cand.question_text;
    const finalAnswer = (patch.suggested_answer as string | undefined) ?? cand.suggested_answer ?? cand.answer_text;
    const finalLocale = (patch.locale as string | undefined) ?? cand.locale ?? 'en';
    const indexed = await reindexLearnedCandidate(config, {
      workspaceId: cand.workspace_id,
      candidateId: cand.id,
      question: finalQuestion,
      answer: finalAnswer,
      locale: finalLocale,
      actorId: auth.userId,
      markReindexed: true,
    });
    if (!indexed) return res.status(500).json({ error: 'index_failed' });
    if (indexed.embeddingFailures > 0) await enqueueKnowledgeBaseCatchup(config, cand.workspace_id);
  }
  const { data, error } = await sb.from('ai_agent_learning_candidates').update(patch).eq('id', req.params.id).select('*').single();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ item: data });
});

// ─── POST /learning-candidates/:id/approve  (creates a learned_qna chunk, no Q&A row) ───
const approveLearnedSchema = z.object({
  final_answer: z.string().min(1).max(4000),
  question: z.string().min(1).max(500).optional(),
  locale: z.string().max(10).optional(),
});
knowledgeRouter.post('/learning-candidates/:id/approve', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const candidateId = routeParam(req.params.id);
  if (!candidateId) return res.status(400).json({ error: 'invalid_params' });
  const parsed = approveLearnedSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'answer_required', details: parsed.error.flatten().fieldErrors });
  if (!parsed.data.final_answer || !parsed.data.final_answer.trim()) {
    return res.status(400).json({ error: 'answer_required' });
  }
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, cand.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  // Idempotent re-approve: if already approved, replace its single learned_qna
  // chunk with the new answer text. Reject hard-conflicts with terminal states.
  if (!['pending','approved'].includes(cand.status)) {
    return res.status(409).json({ error: 'not_pending', status: cand.status });
  }
  const answer = (parsed.data.final_answer || '').trim();
  if (!answer) return res.status(400).json({ error: 'answer_required' });
  const question = (parsed.data.question ?? cand.question_text ?? '').trim();
  if (!question) return res.status(400).json({ error: 'question_required' });
  const normalized = normalizeQuestion(question);
  if (!normalized) return res.status(400).json({ error: 'question_required' });
  const locale = ((parsed.data.locale ?? cand.locale ?? 'en') + '').trim().toLowerCase().slice(0, 10) || 'en';
  const nowIso = new Date().toISOString();
  // Indexed first: 'approved' says that the assistant answers from it. Until
  // then its chunk is not used (retrieval asks for an approved candidate).
  const indexed = await reindexLearnedCandidate(config, {
    workspaceId: cand.workspace_id,
    candidateId: cand.id,
    question,
    answer,
    locale,
    actorId: auth.userId,
    markReindexed: false,
  });
  if (!indexed) return res.status(500).json({ error: 'index_failed' });
  // Persist final_answer + status.
  const saved = await updateCandidate(config, cand.id, {
    status: 'approved',
    question_text: question,
    normalized_question: normalized,
    suggested_answer: answer,
    answer_text: answer,
    locale,
    reviewed_by: auth.userId,
    reviewed_at: nowIso,
    metadata: { ...(cand.metadata || {}), approved_by: auth.userId, approved_at: nowIso },
  });
  if (!saved) return res.status(500).json({ error: 'candidate_update_failed' });
  // Only now: the worker's pass gives an approved answer its vector.
  if (indexed.embeddingFailures > 0) await enqueueKnowledgeBaseCatchup(config, cand.workspace_id);
  return res.json({ ok: true, candidate_id: cand.id });
});

// ─── POST /learning-candidates/:id/convert-to-qna  (creates ai_agent_qna row + indexes) ───
const convertQnaSchema = z.object({
  question: z.string().min(1).max(500).optional(),
  answer: z.string().min(1).max(4000).optional(),
  locale: z.string().max(10).optional(),
});
knowledgeRouter.post('/learning-candidates/:id/convert-to-qna', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const candidateId = routeParam(req.params.id);
  if (!candidateId) return res.status(400).json({ error: 'invalid_params' });
  const parsed = convertQnaSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, cand.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  const result = await convertCandidateToQna(config, cand.id, parsed.data, { userId: auth.userId });
  return res.status(result.status).json(result.payload);
});

// ─── POST /learning-candidates/:id/convert-to-kb  (replaces /convert-kb; supports publish flag) ───
const convertKbSchema = z.object({
  title: z.string().max(200).optional(),
  answer: z.string().min(1).max(20000).optional(),
  locale: z.string().max(10).optional(),
  publish: z.boolean().optional(),
});
knowledgeRouter.post('/learning-candidates/:id/convert-to-kb', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const candidateId = routeParam(req.params.id);
  if (!candidateId) return res.status(400).json({ error: 'invalid_params' });
  const parsed = convertKbSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, cand.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  const result = await convertCandidateToKb(config, cand.id, parsed.data, { userId: auth.userId });
  return res.status(result.status).json(result.payload);
});

const candidateActionSchema = z.object({
  question: z.string().min(1).max(500).optional(),
  answer: z.string().min(1).max(4000).optional(),
  locale: z.string().max(10).optional(),
  title: z.string().max(200).optional(),
});

/** An ai_agent_learning_candidates row, as far as these routes read it. */
interface LearningCandidateRow {
  id: string;
  workspace_id: string;
  status: string;
  question_text: string | null;
  suggested_title: string | null;
  suggested_answer: string | null;
  answer_text: string | null;
  locale: string | null;
  metadata: Record<string, unknown> | null;
}

async function loadCandidate(config: ServerConfig, id: string): Promise<LearningCandidateRow | null> {
  const sb = getServiceClient(config);
  const { data } = await sb.from('ai_agent_learning_candidates').select('*').eq('id', id).maybeSingle();
  return (data as LearningCandidateRow | null) ?? null;
}

/** Writes a review's outcome. False when it was not stored: the review has not happened, and the route says so. */
async function updateCandidate(config: ServerConfig, id: string, patch: Record<string, unknown>): Promise<boolean> {
  const { error } = await getServiceClient(config).from('ai_agent_learning_candidates').update(patch).eq('id', id);
  if (error) console.error('[learning-candidates] update failed:', error.message);
  return !error;
}

// Shared helper: (re)index a learned_qna chunk for an approved candidate. The
// answer is one chunk, written over the one it has, so a failed write leaves
// that one in place. Null when the index was not written.
async function reindexLearnedCandidate(
  config: ServerConfig,
  args: {
    workspaceId: string;
    candidateId: string;
    question: string;
    answer: string;
    locale: string;
    actorId: string | null;
    markReindexed?: boolean;
  },
): Promise<IndexSourceResult | null> {
  try {
    const { indexSource, getEmbedderForWorkspace } = await import('../../services/ai-agent/knowledgeIndex/indexer.js');
    const { chunkQna } = await import('../../services/ai-agent/knowledgeIndex/chunker.js');
    const embedder = await getEmbedderForWorkspace(config, args.workspaceId);
    const result = await indexSource(config, {
      workspaceId: args.workspaceId,
      sourceType: 'learned_qna',
      sourceId: args.candidateId,
      title: (args.question || '').slice(0, 300),
      locale: args.locale,
      chunks: chunkQna(args.question, args.answer),
      metadata: {
        candidate_id: args.candidateId,
        approved_by: args.actorId,
        reindexed_at: args.markReindexed ? new Date().toISOString() : undefined,
      },
    }, embedder);
    return result.ok ? result : null;
  } catch (err) {
    console.warn('[learning-candidates] reindex failed:', errorMessage(err));
    return null;
  }
}

// Shared convert helpers — used by both new and legacy routes. Caller must
// have already authorized owner/admin. These return a result tuple instead
// of writing to res so the calling route owns the response shape.
async function convertCandidateToQna(
  config: ServerConfig,
  candidateId: string,
  body: { question?: string; answer?: string; locale?: string },
  auth: { userId: string | null },
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return { status: 404, payload: { error: 'not_found' } };
  if (cand.status !== 'pending' && cand.status !== 'approved') {
    return { status: 409, payload: { error: 'not_pending', status: cand.status } };
  }
  const sb = getServiceClient(config);
  const question = (body.question ?? cand.question_text ?? '').toString().trim();
  const answer = (body.answer ?? cand.suggested_answer ?? cand.answer_text ?? '').toString().trim();
  if (!answer) return { status: 400, payload: { error: 'answer_required' } };
  if (!question) return { status: 400, payload: { error: 'question_required' } };
  const locale = ((body.locale ?? cand.locale ?? 'en') as string).trim().toLowerCase() || 'en';
  const normalized = normalizeQuestion(question);
  let qnaId: string | null = null;
  // The entry that already asks this question, as it was: the reviewed answer
  // replaces its answer, so the assistant says what the reviewer approved.
  let before: { answer: string; enabled: boolean } | null = null;
  if (normalized) {
    const hit = await findQnaByQuestion(config, { workspaceId: cand.workspace_id, locale, normalized });
    if (hit.error) return { status: 500, payload: { error: hit.error } };
    if (hit.id) {
      const { data: held, error: readErr } = await sb.from('ai_agent_qna').select('answer, enabled')
        .eq('id', hit.id).eq('workspace_id', cand.workspace_id).maybeSingle();
      if (readErr) return { status: 500, payload: { error: readErr.message } };
      if (held) {
        before = held as { answer: string; enabled: boolean };
        qnaId = hit.id;
      }
    }
  }
  const duplicate = before !== null;
  const answerReplaced = before !== null && (before.answer.trim() !== answer || !before.enabled);
  if (answerReplaced) {
    const { error: upErr } = await sb.from('ai_agent_qna').update({ answer, enabled: true })
      .eq('id', qnaId).eq('workspace_id', cand.workspace_id);
    if (upErr) return { status: 500, payload: { error: upErr.message } };
  }
  if (!qnaId) {
    const { data: qna, error: qErr } = await sb
      .from('ai_agent_qna')
      .insert({ workspace_id: cand.workspace_id, question, answer, locale, enabled: true })
      .select('id').single();
    if (qErr) return { status: 500, payload: { error: qErr.message } };
    qnaId = qna.id;
  }
  const saved = await updateCandidate(config, cand.id, {
    status: 'converted_to_qna',
    reviewed_by: auth.userId,
    reviewed_at: new Date().toISOString(),
    metadata: { ...(cand.metadata || {}), converted_qna_id: qnaId, deduped_to_existing: duplicate },
  });
  if (!saved) {
    // The conversion did not happen: the Q&A is again what it was.
    if (!before) await sb.from('ai_agent_qna').delete().eq('id', qnaId);
    else if (answerReplaced) {
      await sb.from('ai_agent_qna').update(before).eq('id', qnaId).eq('workspace_id', cand.workspace_id);
    }
    return { status: 500, payload: { error: 'candidate_update_failed' } };
  }
  const { count: removedStale } = await sb.from('ai_knowledge_chunks').delete({ count: 'exact' })
    .eq('workspace_id', cand.workspace_id).eq('source_type', 'learned_qna').eq('source_id', cand.id);
  syncKnowledgeSource(config, { workspaceId: cand.workspace_id, sourceType: 'qna', sourceId: qnaId }).catch(() => {});
  return { status: 200, payload: { ok: true, qna_id: qnaId, deduped: duplicate, answer_replaced: answerReplaced, removed_stale_chunks: removedStale ?? 0 } };
}

async function convertCandidateToKb(
  config: ServerConfig,
  candidateId: string,
  body: { title?: string; answer?: string; locale?: string; publish?: boolean },
  auth: { userId: string | null },
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return { status: 404, payload: { error: 'not_found' } };
  if (cand.status !== 'pending' && cand.status !== 'approved') {
    return { status: 409, payload: { error: 'not_pending', status: cand.status } };
  }
  const sb = getServiceClient(config);
  const title = (body.title ?? cand.suggested_title ?? (cand.question_text || '').slice(0, 120)).toString().trim();
  const content = (body.answer ?? cand.suggested_answer ?? cand.answer_text ?? '').toString().trim();
  if (!content) return { status: 400, payload: { error: 'answer_required' } };
  const locale = ((body.locale ?? cand.locale ?? 'en') as string).trim().toLowerCase() || 'en';
  const publish = !!body.publish;
  // A new KB article counts against max_kb_articles like one written in the
  // editor (fail closed: an unreadable plan or count answers 503). Without
  // this a converted candidate went past the cap, and past the lock.
  const quota = await resolveKbArticleQuota(config, cand.workspace_id);
  if (isKbQuotaDenied(quota)) return { status: quota.status, payload: quota.body };
  const slug = await generateUniqueKbSlug(config, cand.workspace_id, locale, title);
  const made = await insertWithinPlanLimit<{ id: string }>(sb, 'kb_article', cand.workspace_id, [
    { workspace_id: cand.workspace_id, title, content, locale, slug, status: publish ? 'published' : 'draft' },
  ], quota.limit);
  if (made.verdict === 'limit_reached') {
    const denied = kbArticleLimitReached(quota, made.used);
    return { status: denied.status, payload: denied.body };
  }
  if (made.verdict === 'error' || !made.row) {
    return { status: 500, payload: { error: made.verdict === 'error' ? made.error.message : 'insert_failed' } };
  }
  const art = made.row;
  const saved = await updateCandidate(config, cand.id, {
    status: 'converted_to_kb',
    reviewed_by: auth.userId,
    reviewed_at: new Date().toISOString(),
    metadata: { ...(cand.metadata || {}), converted_kb_id: art.id, kb_published: publish },
  });
  if (!saved) {
    // Kept, it would be a second article once the conversion is tried again.
    await sb.from('knowledge_base_articles').delete().eq('id', art.id);
    return { status: 500, payload: { error: 'candidate_update_failed' } };
  }
  const { count: removedStale } = await sb.from('ai_knowledge_chunks').delete({ count: 'exact' })
    .eq('workspace_id', cand.workspace_id).eq('source_type', 'learned_qna').eq('source_id', cand.id);
  if (publish) {
    syncKnowledgeSource(config, { workspaceId: cand.workspace_id, sourceType: 'kb_article', sourceId: art.id }).catch(() => {});
  }
  return { status: 200, payload: { ok: true, article_id: art.id, published: publish, removed_stale_chunks: removedStale ?? 0 } };
}

// Legacy aliases — call shared helpers directly. No req.url mutation.
knowledgeRouter.post('/learning-candidates/:id/approve-qna', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const candidateId = routeParam(req.params.id);
  if (!candidateId) return res.status(400).json({ error: 'invalid_params' });
  const parsed = convertQnaSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, cand.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  const result = await convertCandidateToQna(config, cand.id, parsed.data, { userId: auth.userId });
  return res.status(result.status).json(result.payload);
});
knowledgeRouter.post('/learning-candidates/:id/convert-kb', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const candidateId = routeParam(req.params.id);
  if (!candidateId) return res.status(400).json({ error: 'invalid_params' });
  const parsed = convertKbSchema.safeParse({ ...(req.body || {}), publish: false });
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, cand.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  const result = await convertCandidateToKb(config, cand.id, { ...parsed.data, publish: false }, { userId: auth.userId });
  return res.status(result.status).json(result.payload);
});

knowledgeRouter.post('/learning-candidates/:id/reject', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const candidateId = routeParam(req.params.id);
  if (!candidateId) return res.status(400).json({ error: 'invalid_params' });
  const cand = await loadCandidate(config, candidateId);
  if (!cand) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, cand.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) {
    return res.status(403).json({ error: 'owner_or_admin_required' });
  }
  if (cand.status === 'converted_to_qna' || cand.status === 'converted_to_kb') {
    return res.status(409).json({ error: 'already_converted', status: cand.status });
  }
  if (cand.status === 'rejected') {
    return res.json({ ok: true, already_rejected: true });
  }
  if (cand.status !== 'pending' && cand.status !== 'approved') {
    return res.status(409).json({ error: 'invalid_status', status: cand.status });
  }
  const sb = getServiceClient(config);
  const reason = typeof req.body?.reason === 'string' ? String(req.body.reason).slice(0, 500) : null;
  const saved = await updateCandidate(config, cand.id, {
    status: 'rejected',
    reviewed_by: auth.userId,
    reviewed_at: new Date().toISOString(),
    metadata: { ...(cand.metadata || {}), rejection_reason: reason },
  });
  if (!saved) return res.status(500).json({ error: 'candidate_update_failed' });
  // Defense-in-depth: any prior learned_qna chunk for this candidate is hard-deleted.
  const { count: removedStale } = await sb.from('ai_knowledge_chunks').update({ status: 'deleted' }, { count: 'exact' })
    .eq('workspace_id', cand.workspace_id).eq('source_type', 'learned_qna').eq('source_id', cand.id);
  return res.json({ ok: true, removed_stale_chunks: removedStale ?? 0 });
});

// Slug helper for KB conversion. Lowercase, ascii-fold-best-effort, dedupe per workspace+locale.
async function generateUniqueKbSlug(
  config: ServerConfig,
  workspaceId: string,
  locale: string,
  title: string,
): Promise<string> {
  const sb = getServiceClient(config);
  const base = (title || 'article')
    .toString()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u00C0-\u024F\u0370-\u1FFF\u3040-\u30FF\u4E00-\u9FFF\u0600-\u06FF\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'article';
  let candidate = base;
  for (let i = 0; i < 20; i += 1) {
    const { data } = await sb
      .from('knowledge_base_articles')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('locale', locale)
      .eq('slug', candidate)
      .maybeSingle();
    if (!data) return candidate;
    candidate = `${base}-${Math.random().toString(36).slice(2, 7)}`;
  }
  return `${base}-${Date.now()}`;
}

knowledgeRouter.get('/learning-candidates/stats', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const sb = getServiceClient(config);
  const stats: Record<string, number> = { pending: 0, approved: 0, converted_to_qna: 0, converted_to_kb: 0, rejected: 0 };
  for (const s of Object.keys(stats)) {
    const { count } = await sb
      .from('ai_agent_learning_candidates')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('status', s);
    stats[s] = count ?? 0;
  }
  return res.json(stats);
});

// ─── Data sources (web pages, files) ───
knowledgeRouter.get('/data-sources', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const sourceType = req.query.sourceType ? String(req.query.sourceType) : null;
  const sb = getServiceClient(config);
  let q = sb.from('ai_data_sources').select('*').eq('workspace_id', workspaceId).neq('status', 'deleted').order('created_at', { ascending: false });
  if (sourceType) q = q.eq('source_type', sourceType);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ items: data || [] });
});

const websiteCreateSchema = z.object({
  workspaceId: z.string().uuid(),
  name: z.string().min(1).max(160).optional(),
  // An address typed without its scheme (shop.example.com) is the https one.
  base_url: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() && !/^\s*[a-z][a-z0-9+.-]*:\/\//i.test(v) ? `https://${v.trim()}` : v),
    z.string().url().max(2048).optional(),
  ),
  include_rules: boundedArray(z.string().max(500), 50).optional(),
  exclude_rules: boundedArray(z.string().max(500), 50).optional(),
  crawl_depth: z.number().int().min(1).max(5).default(2),
  max_pages: z.number().int().min(1).max(5000).default(50),
  refresh_interval: z.enum(['manual','daily','weekly','monthly']).default('manual'),
});

/** One website, one source: http or https and a closing slash make no difference, www. does. */
function websiteKey(address: unknown): string | null {
  try {
    const url = new URL(String(address));
    return `${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}`;
  } catch {
    return null;
  }
}

/** A sync someone asked for by hand: its job is queued, logged and, where this process runs them, started. */
async function startWebsiteSync(
  config: ServerConfig,
  auth: { userId: string | null; isAdmin: boolean },
  source: { id: string; workspace_id: string },
): Promise<QueuedWebsiteCrawl> {
  // A job of this source that waits or runs is the answer. Otherwise (also
  // when the latest one failed) a new one is queued, within the plan's
  // monthly ceiling, which does not hold platform admins (operational use).
  const queued = await queueWebsiteCrawl(config, {
    workspaceId: source.workspace_id,
    sourceId: source.id,
    jobType: 'website_sync',
    createdBy: auth.userId || null,
    metadata: auth.isAdmin ? { admin_override: true } : {},
    withoutPlanLimit: auth.isAdmin,
  });
  if (queued.ok === false) return queued;
  await recordSourceSyncLog(config, {
    workspaceId: source.workspace_id,
    sourceId: source.id,
    status: 'queued',
    message: auth.isAdmin ? 'Sync job queued (admin bypass)' : 'Sync job queued',
    metadata: { job_id: queued.job.id },
  });
  // In-process opportunistic kick.
  if (sourceSyncRunsInProcess()) {
    setImmediate(() => { processOneSourceJob(config).catch(() => {}); });
  }
  return queued;
}

knowledgeRouter.post('/data-sources/website', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = websiteCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  const { workspaceId, base_url, name, include_rules, exclude_rules, crawl_depth, max_pages, refresh_interval } = parsed.data;
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });

  const sb = getServiceClient(config);
  // Resolve workspace registered domain — we do not allow arbitrary cross-domain crawl in v1.
  const { data: domainRow } = await sb
    .from('workspace_domains')
    .select('domain')
    .eq('workspace_id', workspaceId)
    .order('is_primary', { ascending: false })
    .limit(1)
    .maybeSingle();
  const registeredDomain = (domainRow?.domain as string | undefined)?.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!registeredDomain) {
    return res.status(400).json({ error: 'no_workspace_domain' });
  }

  let url: URL;
  try {
    url = new URL(base_url || (registeredDomain ? `https://${registeredDomain}` : ''));
  } catch {
    return res.status(400).json({ error: 'invalid_base_url' });
  }
  const proto = url.protocol.toLowerCase();
  if (proto !== 'http:' && proto !== 'https:') {
    return res.status(400).json({ error: 'unsupported_protocol' });
  }
  const hostBare = url.hostname.toLowerCase().replace(/^www\./, '');
  const rootBare = registeredDomain.replace(/^www\./, '');
  if (hostBare !== rootBare) {
    return res.status(400).json({ error: 'domain_not_allowed', registeredDomain });
  }
  const { data: sites, error: sitesError } = await sb
    .from('ai_data_sources')
    .select('id, base_url')
    .eq('workspace_id', workspaceId)
    .eq('source_type', 'website')
    .neq('status', 'deleted');
  if (sitesError) return res.status(500).json({ error: sitesError.message });
  if (((sites || []) as Array<{ base_url: string | null }>).some((site) => websiteKey(site.base_url) === websiteKey(url))) {
    return res.status(409).json({ error: 'source_exists' });
  }

  // Cap user input by plan limits at create time.
  const { limits } = await resolveAiAgentDataLimits(config, workspaceId);
  const cappedMaxPages = underPlanLimit(max_pages, limits.ai_kb_max_pages);
  const cappedDepth = underPlanLimit(crawl_depth, limits.ai_kb_max_depth);

  const { data, error } = await sb
    .from('ai_data_sources')
    .insert({
      workspace_id: workspaceId,
      source_type: 'website',
      name: name || url.hostname,
      base_url: url.toString(),
      status: 'active',
      include_rules: include_rules || [],
      exclude_rules: exclude_rules || [],
      crawl_depth: cappedDepth,
      max_pages: cappedMaxPages,
      refresh_interval,
    })
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  // Its first reading starts with it. The source is there even when the plan's
  // month has no sync left (`sync.error`) or the job could not be queued.
  const first = await startWebsiteSync(config, auth, data as { id: string; workspace_id: string }).catch(() => null);
  return res.status(201).json({
    item: data,
    registeredDomain,
    sync: first?.ok ? { ok: true } : { ok: false, error: first?.error ?? 'sync_not_queued' },
  });
});

const dataSourcePatchSchema = z.object({
  name: z.string().min(1).max(160).optional(),
  // Pause and resume. The worker sets syncing and failed; DELETE deletes.
  status: z.enum(['active','paused']).optional(),
  include_rules: boundedArray(z.string().max(500), 50).optional(),
  exclude_rules: boundedArray(z.string().max(500), 50).optional(),
  crawl_depth: z.number().int().min(1).max(5).optional(),
  max_pages: z.number().int().min(1).max(5000).optional(),
  refresh_interval: z.enum(['manual','daily','weekly','monthly']).optional(),
});

knowledgeRouter.patch('/data-sources/:id', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_data_sources').select('workspace_id, source_type, status').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  if (refuseFileSource(res, existing)) return;
  if (existing.status === 'deleted') return res.status(400).json({ error: 'source_deleted' });
  const parsed = dataSourcePatchSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  // Cap by plan limits when caller is editing crawl_depth/max_pages.
  const patch: Record<string, unknown> = { ...parsed.data };
  if (patch.crawl_depth !== undefined || patch.max_pages !== undefined) {
    const { limits } = await resolveAiAgentDataLimits(config, existing.workspace_id);
    if (patch.crawl_depth !== undefined) patch.crawl_depth = underPlanLimit(Number(patch.crawl_depth), limits.ai_kb_max_depth);
    if (patch.max_pages !== undefined) patch.max_pages = underPlanLimit(Number(patch.max_pages), limits.ai_kb_max_pages);
  }
  const { data, error } = await sb
    .from('ai_data_sources')
    .update(patch)
    .eq('id', req.params.id)
    .neq('status', 'deleted')
    .select('*')
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(400).json({ error: 'source_deleted' });
  // If transitioned to paused → deactivate active chunks (fail-closed retrieval).
  if (parsed.data.status === 'paused') {
    // ai_knowledge_chunks CHECK allows active|stale|deleted only.
    await sb.from('ai_knowledge_chunks').update({ status: 'stale' })
      .eq('workspace_id', existing.workspace_id)
      .eq('source_type', 'web_page')
      .like('source_id', `${req.params.id}:%`)
      .eq('status', 'active');
  } else if (parsed.data.status === 'active') {
    await sb.from('ai_knowledge_chunks').update({ status: 'active' })
      .eq('workspace_id', existing.workspace_id)
      .eq('source_type', 'web_page')
      .like('source_id', `${req.params.id}:%`)
      .eq('status', 'stale');
  }
  return res.json({ item: data });
});

knowledgeRouter.delete('/data-sources/:id', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_data_sources').select('workspace_id, source_type').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  if (refuseFileSource(res, existing)) return;
  // Soft-delete + cancel queued jobs + deactivate chunks (fail-closed retrieval).
  const { error } = await sb.from('ai_data_sources').update({ status: 'deleted' }).eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  await sb.from('ai_knowledge_chunks')
    .update({ status: 'deleted' })
    .eq('workspace_id', existing.workspace_id)
    .eq('source_type', 'web_page')
    .like('source_id', `${req.params.id}:%`)
    .neq('status', 'deleted');
  await sb.from('ai_source_sync_jobs')
    .update({ status: 'cancelled', finished_at: new Date().toISOString() })
    .eq('source_id', req.params.id)
    .in('status', ['queued', 'running']);
  return res.json({ ok: true });
});

// Manual sync trigger — enqueues a DB-backed sync job (ai_source_sync_jobs).
// If this process runs them (sourceSyncRunsInProcess) the local server will pick it up immediately;
// otherwise a standalone worker can claim it.
knowledgeRouter.post('/data-sources/:id/sync', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_data_sources').select('id, workspace_id, source_type, status').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  if (refuseFileSource(res, existing)) return;
  if (existing.status === 'deleted') return res.status(400).json({ error: 'source_deleted' });
  const queued = await startWebsiteSync(config, auth, existing);
  if (queued.ok === false) return crawlRefused(res, queued);
  const job = queued.job;
  return res.json({ ok: true, jobId: job.id, status: job.status, bypass: auth.isAdmin || undefined, worker: getWorkerInfo() });
});

// Explicit retry of a source whose latest job failed (409 no_failed_job
// otherwise). Creates a fresh queued job (the old one stays as it ended)
// when no queued/running job already exists; it is a sync job like any other
// and counts in the plan's month. Failed jobs are NEVER auto-claimed by the
// worker.
knowledgeRouter.post('/data-sources/:id/retry-failed-job', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_data_sources').select('id, workspace_id, source_type, status').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  if (refuseFileSource(res, existing)) return;
  if (existing.status === 'deleted') return res.status(400).json({ error: 'source_deleted' });
  const queued = await queueWebsiteCrawl(config, {
    workspaceId: existing.workspace_id,
    sourceId: existing.id,
    jobType: 'website_sync',
    createdBy: auth.userId || null,
    metadata: { retry: true, ...(auth.isAdmin ? { admin_override: true } : {}) },
    afterFailureOnly: true,
    withoutPlanLimit: auth.isAdmin,
  });
  if (queued.ok === false) return crawlRefused(res, queued);
  const created = queued.job;
  if (queued.reused) {
    return res.json({ ok: true, jobId: created.id, status: created.status, reused: true, worker: getWorkerInfo() });
  }
  await recordSourceSyncLog(config, {
    workspaceId: existing.workspace_id,
    sourceId: existing.id,
    status: 'queued',
    message: auth.isAdmin ? 'Retry sync job queued (admin bypass)' : 'Retry sync job queued',
    metadata: { job_id: created.id, retry: true },
  }, sb);
  if (sourceSyncRunsInProcess()) {
    setImmediate(() => { processOneSourceJob(config).catch(() => {}); });
  }
  return res.json({ ok: true, jobId: created.id, status: created.status, retried: true, bypass: auth.isAdmin || undefined, worker: getWorkerInfo() });
});

knowledgeRouter.get('/data-sources/:id/logs', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_data_sources').select('workspace_id').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  const { data, error } = await sb
    .from('ai_source_sync_logs')
    .select('*')
    .eq('source_id', req.params.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ items: data || [] });
});

// ─── Discovered pages (E2) ───
knowledgeRouter.get('/data-sources/:id/pages', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_data_sources').select('workspace_id').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  const { data, error } = await sb
    .from('ai_source_pages')
    .select('id, url, status, http_status, title, locale, text_length, content_hash, chunks_created, embedding_status, warning, last_seen_at')
    .eq('source_id', req.params.id)
    .order('last_seen_at', { ascending: false })
    .limit(500);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ items: data || [] });
});

// ─── Sync jobs (latest per source) ───
knowledgeRouter.get('/data-sources/:id/jobs', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing } = await sb.from('ai_data_sources').select('workspace_id').eq('id', req.params.id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, existing.workspace_id);
  if (!auth) return;
  const { data, error } = await sb
    .from('ai_source_sync_jobs')
    .select('id, status, attempts, locked_by, started_at, finished_at, last_error, metadata, created_at')
    .eq('source_id', req.params.id)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ items: data || [], worker: getWorkerInfo() });
});

knowledgeRouter.post('/data-sources/jobs/:jobId/cancel', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const jobId = routeParam(req.params.jobId);
  if (!jobId) return res.status(400).json({ error: 'invalid_params' });
  const sb = getServiceClient(config);
  const { data: job } = await sb.from('ai_source_sync_jobs').select('workspace_id').eq('id', jobId).maybeSingle();
  if (!job) return res.status(404).json({ error: 'not_found' });
  const auth = await authorizeMember(req, res, config, job.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  await cancelSourceSyncJob(config, { jobId });
  return res.json({ ok: true });
});

// ─── Plan limits view (read-only, used by Web Pages UI) ───
knowledgeRouter.get('/data-sources/limits', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const resolved = await resolveAiAgentDataLimits(config, workspaceId);
  const used = await countSourceJobsThisMonth(config, workspaceId);
  return res.json({
    ...resolved,
    jobs_used_this_month: used,
    bypass: auth.isAdmin || false,
    bypassReason: auth.isAdmin ? 'platform_admin' : null,
    worker: getWorkerInfo(),
  });
});

// ─── Workspace registered domain helper (read-only) ───
knowledgeRouter.get('/workspace-domain', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('workspace_domains')
    .select('domain, is_primary, verified')
    .eq('workspace_id', workspaceId)
    .order('is_primary', { ascending: false });
  return res.json({ domains: data || [] });
});

// ============================================================
// Pass E4-A — AI Agent Files (TXT, MD, CSV, PDF) ingestion
// ============================================================

const fileUploadSchema = z.object({
  workspaceId: z.string().uuid(),
  fileName: z.string().min(1).max(255),
  mimeType: z.string().max(120).optional().default(''),
  sizeBytes: z.number().int().positive().max(60 * 1024 * 1024),
  dataBase64: z.string().min(1),
});

function ingestErrorResponse(res: Response, e: unknown) {
  if (e instanceof IngestError) {
    return res.status(e.status).json({ error: e.code, details: e.details });
  }
  console.warn('[ai-agent files] error:', errorMessage(e));
  return res.status(500).json({ error: 'internal_error', message: errorMessage(e) });
}

function validateUploadFileName(name: string): string | null {
  if (!name || name.length > 255) return 'invalid_file_name';
  if (name.includes('\u0000')) return 'invalid_file_name';
  if (name.includes('/') || name.includes('\\')) return 'invalid_file_name';
  if (name.startsWith('.')) return 'invalid_file_name';
  return null;
}

/**
 * Browsers may send empty file.type for .md/.csv. Infer from extension
 * server-side — never trust browser-provided MIME alone.
 */
function resolveMimeFromName(fileName: string, browserMime: string): string {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const byExt: Record<string, string> = {
    txt: 'text/plain',
    md: 'text/markdown',
    markdown: 'text/markdown',
    csv: 'text/csv',
    pdf: 'application/pdf',
  };
  const inferred = byExt[ext];
  const browser = (browserMime || '').toLowerCase().trim();
  if (inferred) return inferred;
  if (browser && browser !== 'application/octet-stream') return browser;
  return browser || 'application/octet-stream';
}

knowledgeRouter.post('/files/upload', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = fileUploadSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  const { workspaceId, fileName, sizeBytes, dataBase64 } = parsed.data;
  const mimeType = resolveMimeFromName(fileName, parsed.data.mimeType || '');

  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });

  const nameErr = validateUploadFileName(fileName);
  if (nameErr) return res.status(400).json({ error: nameErr });
  if (!isSupportedMime(mimeType)) return res.status(415).json({ error: 'unsupported_file_type', supported: SUPPORTED_MIMES });

  // Pre-decode size + storage gate to fail fast before base64 decode and
  // before any ai_data_sources row is inserted.
  const limits = await resolveFileLimits(config, workspaceId);
  if (!limits.storageProvider) return res.status(500).json({ error: 'storage_not_configured' });
  if (!limits.storageReady) {
    return res.status(500).json({ error: 'storage_not_ready', storageProvider: limits.storageProvider, storageError: limits.storageError });
  }
  const declaredMB = sizeBytes / (1024 * 1024);
  if (declaredMB > limits.transportMaxFileSizeMB) {
    return res.status(413).json({ error: 'file_size_limit_reached', maxMB: limits.transportMaxFileSizeMB, actualMB: Math.round(declaredMB * 100) / 100, reason: 'transport_cap' });
  }
  if (!auth.isAdmin && declaredMB > limits.effectiveMaxFileSizeMB) {
    return res.status(413).json({ error: 'file_size_limit_reached', maxMB: limits.effectiveMaxFileSizeMB, actualMB: Math.round(declaredMB * 100) / 100 });
  }

  let buffer: Buffer;
  try {
    buffer = Buffer.from(dataBase64, 'base64');
  } catch {
    return res.status(400).json({ error: 'invalid_base64' });
  }
  if (!buffer.length) return res.status(400).json({ error: 'empty_file' });
  // sanity check: decoded size should be roughly within 1.5% of declared sizeBytes
  if (Math.abs(buffer.length - sizeBytes) > Math.max(64, sizeBytes * 0.015)) {
    return res.status(400).json({ error: 'size_mismatch', declared: sizeBytes, actual: buffer.length });
  }

  try {
    // Pass E4-C: queue background ingestion job; do NOT parse/index in request.
    const result = await queueAiFileIngest(config, {
      workspaceId, userId: auth.userId, fileName, mimeType, buffer,
    }, { bypassPlanLimits: !!auth.isAdmin });
    return res.json({
      ok: true,
      source: result.source,
      jobId: result.jobId,
      status: result.status,
    });
  } catch (e) { return ingestErrorResponse(res, e); }
});

knowledgeRouter.get('/files', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const status = req.query.status ? String(req.query.status) : null;
  const query = req.query.query ? String(req.query.query).trim().toLowerCase() : null;
  const limit = wholeNumberIn(req.query.limit, 100, 1, 500);
  const sb = getServiceClient(config);
  let q = sb.from('ai_data_sources').select('*')
    .eq('workspace_id', workspaceId)
    .eq('source_type', 'file')
    .neq('status', 'deleted')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (status) q = q.eq('status', status);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  const items = query ? (data || []).filter((r: { name: string | null }) => (r.name || '').toLowerCase().includes(query)) : (data || []);
  return res.json({ items });
});

knowledgeRouter.get('/files/limits', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const limits = await resolveFileLimits(config, workspaceId);
  const sb = getServiceClient(config);
  const { count } = await sb.from('ai_data_sources')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId)
    .eq('source_type', 'file')
    .neq('status', 'deleted');
  return res.json({
    maxFiles: limits.maxFiles,
    maxFilesUnlimited: limits.maxFilesUnlimited,
    maxFileSizeMB: limits.maxFileSizeMB,
    effectiveMaxFileSizeMB: limits.effectiveMaxFileSizeMB,
    storageProvider: limits.storageProvider,
    storageReady: limits.storageReady,
    storageError: limits.storageError,
    transport: limits.transport,
    transportMaxFileSizeMB: limits.transportMaxFileSizeMB,
    used: count || 0,
    bypass: !!auth.isAdmin,
    supported_mimes: SUPPORTED_MIMES,
    hard_cap_mb: 50,
  });
});

async function loadFileSource(config: ServerConfig, id: string) {
  const sb = getServiceClient(config);
  const { data } = await sb.from('ai_data_sources').select('workspace_id, source_type').eq('id', id).maybeSingle();
  return data;
}

/**
 * Hardened sanitizer for any metadata/job payload returned to the admin UI.
 * Strips storage paths, signed URLs, credentials, tokens, and secrets.
 * Case-insensitive; matches snake_case, camelCase, and substring patterns.
 */
const SECRET_KEY_SUBSTRINGS = [
  'storage_path', 'storagepath',
  'storage_url', 'storageurl',
  'signed_url', 'signedurl',
  'public_url', 'publicurl',
  'access_key', 'accesskey',
  'secret_access_key', 'secretaccesskey',
  'access_key_id', 'accesskeyid',
  'api_key', 'apikey',
  'token', 'secret', 'password', 'credential',
];
export function sanitizeAiFileMetadata(obj: unknown): unknown {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeAiFileMetadata);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const lk = k.toLowerCase();
    if (SECRET_KEY_SUBSTRINGS.some((s) => lk.includes(s))) continue;
    out[k] = (v && typeof v === 'object') ? sanitizeAiFileMetadata(v) : v;
  }
  return out;
}

knowledgeRouter.post('/files/:id/reindex', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const fileId = routeParam(req.params.id);
  if (!fileId) return res.status(400).json({ error: 'invalid_params' });
  const src = await loadFileSource(config, fileId);
  if (!src) return res.status(404).json({ error: 'not_found' });
  if (src.source_type !== 'file') return res.status(400).json({ error: 'not_a_file_source' });
  const auth = await authorizeMember(req, res, config, src.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  try {
    const result = await queueReindexAiFile(config, fileId, auth.userId);
    return res.json({ ok: true, source: result.source, jobId: result.jobId, status: result.status });
  } catch (e) { return ingestErrorResponse(res, e); }
});

knowledgeRouter.delete('/files/:id', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const fileId = routeParam(req.params.id);
  if (!fileId) return res.status(400).json({ error: 'invalid_params' });
  const src = await loadFileSource(config, fileId);
  if (!src) return res.status(404).json({ error: 'not_found' });
  if (src.source_type !== 'file') return res.status(400).json({ error: 'not_a_file_source' });
  const auth = await authorizeMember(req, res, config, src.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  try {
    const r = await deleteAiFile(config, fileId);
    return res.json({ ok: true, ...r });
  } catch (e) { return ingestErrorResponse(res, e); }
});

knowledgeRouter.post('/files/:id/pause', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const fileId = routeParam(req.params.id);
  if (!fileId) return res.status(400).json({ error: 'invalid_params' });
  const src = await loadFileSource(config, fileId);
  if (!src) return res.status(404).json({ error: 'not_found' });
  if (src.source_type !== 'file') return res.status(400).json({ error: 'not_a_file_source' });
  const auth = await authorizeMember(req, res, config, src.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  try { await pauseAiFile(config, fileId); return res.json({ ok: true }); }
  catch (e) { return ingestErrorResponse(res, e); }
});

knowledgeRouter.post('/files/:id/resume', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const fileId = routeParam(req.params.id);
  if (!fileId) return res.status(400).json({ error: 'invalid_params' });
  const src = await loadFileSource(config, fileId);
  if (!src) return res.status(404).json({ error: 'not_found' });
  if (src.source_type !== 'file') return res.status(400).json({ error: 'not_a_file_source' });
  const auth = await authorizeMember(req, res, config, src.workspace_id);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  try {
    const result = await resumeAiFile(config, fileId, auth.userId);
    return res.json({ ok: true, source: result.source, jobId: result.jobId, status: result.status });
  } catch (e) { return ingestErrorResponse(res, e); }
});

// ─── Pass E4-C: file preview (workspace-scoped, no storage URLs) ───
knowledgeRouter.get('/files/:id/preview', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const fileId = routeParam(req.params.id);
  if (!fileId) return res.status(400).json({ error: 'invalid_params' });
  const src = await loadFileSource(config, fileId);
  if (!src) return res.status(404).json({ error: 'not_found' });
  if (src.source_type !== 'file') return res.status(400).json({ error: 'not_a_file_source' });
  const auth = await authorizeMember(req, res, config, src.workspace_id);
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data: source } = await sb.from('ai_data_sources').select('*').eq('id', req.params.id).maybeSingle();
  if (!source) return res.status(404).json({ error: 'not_found' });
  const meta = (source.metadata as Record<string, unknown> | null) || {};
  // Prefer active chunks; fall back to stale (paused) chunks.
  const PREVIEW_CHUNK_LIMIT = 5;
  const PREVIEW_TOTAL_BYTES = 10 * 1024;
  const fetchChunks = async (status: 'active' | 'stale') => {
    const { data } = await sb.from('ai_knowledge_chunks')
      .select('chunk_index, content, status')
      .eq('workspace_id', source.workspace_id)
      .eq('source_type', 'file').eq('source_id', source.id)
      .eq('status', status)
      .order('chunk_index', { ascending: true })
      .limit(PREVIEW_CHUNK_LIMIT);
    return data || [];
  };
  let chunks = await fetchChunks('active');
  if (chunks.length === 0 && source.status === 'paused') chunks = await fetchChunks('stale');
  let used = 0;
  const chunksPreview: Array<{ index: number; content: string; status: string }> = [];
  for (const c of chunks as Array<{ chunk_index: number; content: string | null; status: string }>) {
    const remaining = Math.max(0, PREVIEW_TOTAL_BYTES - used);
    if (remaining <= 0) break;
    const text = String(c.content || '').slice(0, remaining);
    used += text.length;
    chunksPreview.push({ index: c.chunk_index, content: text, status: c.status });
  }
  const text_preview = chunksPreview.map(c => c.content).join('\n\n---\n\n');
  return res.json({
    source_id: source.id,
    file_name: meta.original_file_name || source.name,
    status: source.status,
    job_status: meta.job_status || null,
    parser: meta.parser || null,
    page_count: meta.page_count ?? null,
    text_length: meta.text_length ?? null,
    text_preview,
    chunks_preview: chunksPreview,
    warnings: Array.isArray(meta.warnings) ? meta.warnings : [],
    last_error: source.last_error || null,
    last_warning: source.last_warning || null,
  });
});

// ─── Pass E4-C: file ingestion logs ───
knowledgeRouter.get('/files/:id/logs', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const fileId = routeParam(req.params.id);
  if (!fileId) return res.status(400).json({ error: 'invalid_params' });
  const src = await loadFileSource(config, fileId);
  if (!src) return res.status(404).json({ error: 'not_found' });
  if (src.source_type !== 'file') return res.status(400).json({ error: 'not_a_file_source' });
  const auth = await authorizeMember(req, res, config, src.workspace_id);
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('ai_source_sync_logs')
    .select('id, status, message, pages_found, chunks_created, embedded_chunks, errors, metadata, created_at')
    .eq('workspace_id', src.workspace_id)
    .eq('source_id', req.params.id)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return res.status(500).json({ error: error.message });
  // Active jobs for this source.
  const { data: jobs } = await sb.from('ai_source_sync_jobs')
    .select('id, status, attempts, started_at, finished_at, last_error, created_at, job_type')
    .eq('source_id', req.params.id)
    .eq('job_type', 'file_ingest')
    .order('created_at', { ascending: false })
    .limit(20);
  const items = (data || []).map((r: Record<string, unknown>) => ({ ...r, metadata: sanitizeAiFileMetadata(r.metadata) }));
  const safeJobs = (jobs || []).map((j: Record<string, unknown>) => ({ ...j, last_error: typeof j.last_error === 'string' ? j.last_error : null }));
  return res.json({ items, jobs: safeJobs });
});

// ─── Customer-safe Knowledge summary ───
// Returns the same friendly per-source items KnowledgePage needs, without
// exposing any internal counts/metadata. Source-health remains advanced-only.
knowledgeRouter.get('/knowledge/customer-summary', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  try {
    const limit = Math.min(parseInt(String(req.query.limit || '200'), 10) || 200, 500);
    const result = await getSourceHealth(config, workspaceId, { limit });
    const items = (result.items || []).map((it) => ({
      source_id: it.source_id,
      source_type: it.source_type,
      title: it.title,
      eligible: !!it.eligible,
      reason: it.reason,
      updated_at: it.last_indexed_at || null,
      // A file's or website's own state, so one that failed is not taken for one that waits.
      ...(it.source_type === 'file' || it.source_type === 'website' ? { status: it.status, last_error: it.last_error } : {}),
    }));
    return res.json({ items });
  } catch (err) {
    return res.status(500).json({ error: 'knowledge_summary_failed', details: errorMessage(err) });
  }
});
