/**
 * AI Agent router — activity domain.
 *
 * Mechanically extracted from the original server/routes/aiAgent.ts (Phase 3
 * router split). Route paths, middleware order, auth, validation, rate
 * limits and response shapes are unchanged from the original file.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { recordAiAgentDebugEvent } from '../../services/ai-agent/debugEvents.js';
import { routeParam } from '../../lib/routeParams.js';
import { listRuns, listRunsPaged, summarize } from '../../services/ai-agent/logs.js';
import { maySeeModelNames, withoutModelNames } from '../../services/ai/modelNames.js';
import { takeOverConversation } from '../../services/conversationAssignment.js';
import { authorizeInboxAccess } from '../../lib/inboxAccess.js';
import { conversationLockedBody, conversationLockedNow } from '../../services/contactChatLocks.js';
import { authorizeMember, authorizeOwnerOrAdmin, isOwnerOrAdmin, requireWorkspace, redactDeep } from './shared.js';

export const activityRouter: Router = express.Router();

/** The server attaches its config to every request (server/index.ts). */
type ConfiguredRequest = Request & { serverConfig?: ServerConfig };


// ─── GET /runs ───
activityRouter.get('/runs', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeOwnerOrAdmin(req, res, config, workspaceId);
  if (!auth) return;
  const limit = parseInt(String(req.query.limit || '50'), 10);
  const namesModels = await maySeeModelNames(config, auth, workspaceId);
  const hasPaging = req.query.page !== undefined || req.query.pageSize !== undefined
    || req.query.search !== undefined || req.query.filter !== undefined;
  if (hasPaging) {
    const result = await listRunsPaged(config, workspaceId, {
      page: parseInt(String(req.query.page || '1'), 10) || 1,
      pageSize: parseInt(String(req.query.pageSize || '20'), 10) || 20,
      search: req.query.search ? String(req.query.search) : undefined,
      filter: req.query.filter ? String(req.query.filter) : undefined,
    });
    return res.json(namesModels ? result : { ...result, runs: result.runs.map(withoutModelNames) });
  }
  const runs = await listRuns(config, workspaceId, { limit });
  return res.json({ runs: namesModels ? runs : runs.map(withoutModelNames) });
});

// ─── E5 — Answer Inspector ───
// GET /runs/:id/inspect — returns redacted, observable run details.
// Strips storage paths, signed URLs, credentials, tokens. File source URLs are null.
// redactDeep is shared with the internal-qa domain's /debug/retrieval route
// (see shared.ts); truncate is only used here.
function truncate(s: unknown, n: number): unknown {
  if (typeof s !== 'string') return s;
  return s.length > n ? s.slice(0, n) + '…' : s;
}

interface ExcludedSourcesSummary {
  disabled_qna_excluded?: number;
  draft_kb_excluded?: number;
  inactive_file_excluded?: number;
  inactive_web_page_excluded?: number;
  unapproved_learned_qna_excluded?: number;
}

/** The parts of ai_agent_runs.metadata the inspector reads. */
interface InspectRunMetadata {
  retrieval?: {
    retrieval_debug?: {
      excluded_sources_summary?: ExcludedSourcesSummary;
      selected_sources?: unknown[];
    } | null;
    excluded_sources_summary?: ExcludedSourcesSummary;
    selected_sources?: unknown[];
    page_context?: unknown;
  };
  answer_strategy?: unknown;
  page_context?: unknown;
  prompt_preview?: { system?: unknown; user?: unknown } | null;
  decision_timeline?: unknown[];
}

/** conversations columns the inspector reads (a plugin channel is in metadata). */
interface InspectConversationRow {
  id: string;
  status: string;
  created_at: string;
  metadata: Record<string, unknown> | null;
}

/** conversation_messages columns the inspector reads. */
interface InspectMessageRow {
  id: string;
  body: string | null;
  created_at: string;
  sender_type: string | null;
  metadata?: Record<string, unknown> | null;
}

interface InspectedConversation {
  id: string;
  status: string;
  created_at: string;
  channel: string | null;
}

interface InspectedMessage {
  id: string;
  body: unknown;
  sender_type: string | null;
  created_at: string;
}

activityRouter.get('/runs/:id/inspect', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  const sb = getServiceClient(config);
  const { data: run, error } = await sb.from('ai_agent_runs').select('*').eq('id', req.params.id).maybeSingle();
  if (error || !run) return res.status(404).json({ error: 'run_not_found' });
  const auth = await authorizeMember(req, res, config, run.workspace_id);
  if (!auth) return;

  const meta: InspectRunMetadata = run.metadata || {};
  const retrieval = meta.retrieval || {};
  const retrievalDebug = retrieval.retrieval_debug || null;
  const answerStrategy = meta.answer_strategy || null;
  const pageContext = meta.page_context || retrieval.page_context || null;

  // Conversation + visitor/AI message context (best-effort).
  let conversation: InspectedConversation | null = null;
  let visitorMessage: InspectedMessage | null = null;
  let aiMessage: InspectedMessage | null = null;
  if (run.conversation_id) {
    // conversations has no channel or locale column — asking for them made the
    // whole read fail, so this was always null. A plugin channel is recorded in
    // metadata.channel (as offlineDelivery reads it); widget threads have none.
    const { data: c } = await sb.from('conversations').select('id, status, created_at, metadata').eq('id', run.conversation_id).maybeSingle<InspectConversationRow>();
    conversation = c
      ? { id: c.id, status: c.status, created_at: c.created_at, channel: typeof c.metadata?.channel === 'string' ? c.metadata.channel : null }
      : null;
    if (run.visitor_message_id) {
      const { data: vm } = await sb.from('conversation_messages').select('id, body, created_at, sender_type').eq('id', run.visitor_message_id).maybeSingle<InspectMessageRow>();
      visitorMessage = vm ? { id: vm.id, body: truncate(vm.body, 4000), sender_type: vm.sender_type, created_at: vm.created_at } : null;
    }
    const { data: am } = await sb.from('conversation_messages')
      .select('id, body, created_at, sender_type, metadata')
      .eq('conversation_id', run.conversation_id)
      .gte('created_at', run.created_at)
      .order('created_at', { ascending: true })
      .limit(5);
    const found = ((am || []) as InspectMessageRow[]).find((m) => m?.metadata?.run_id === run.id || m?.metadata?.runId === run.id);
    if (found) aiMessage = { id: found.id, body: truncate(found.body, 4000), sender_type: found.sender_type, created_at: found.created_at };
  }

  const promptPreview = meta.prompt_preview
    ? { system: truncate(meta.prompt_preview.system, 2000), user: truncate(meta.prompt_preview.user, 4000) }
    : null;

  const safetyNotes: string[] = [];
  const exc = retrieval.excluded_sources_summary || retrievalDebug?.excluded_sources_summary;
  if (exc) {
    if (exc.disabled_qna_excluded) safetyNotes.push(`disabled_qna_excluded=${exc.disabled_qna_excluded}`);
    if (exc.draft_kb_excluded) safetyNotes.push(`draft_kb_excluded=${exc.draft_kb_excluded}`);
    if (exc.inactive_file_excluded) safetyNotes.push(`inactive_file_excluded=${exc.inactive_file_excluded}`);
    if (exc.inactive_web_page_excluded) safetyNotes.push(`inactive_web_page_excluded=${exc.inactive_web_page_excluded}`);
    if (exc.unapproved_learned_qna_excluded) safetyNotes.push(`unapproved_learned_qna_excluded=${exc.unapproved_learned_qna_excluded}`);
  }

  // Best-effort observability event (PRODUCT_ANALYTICS_LOGGING).
  await recordAiAgentDebugEvent(config, sb, {
    workspaceId: run.workspace_id,
    runId: run.id,
    eventType: 'answer_inspected',
    actorUserId: auth.userId,
  });

  const namesModels = await maySeeModelNames(config, auth, String(run.workspace_id));
  return res.json(redactDeep({
    run: {
      id: run.id,
      workspace_id: run.workspace_id,
      conversation_id: run.conversation_id,
      run_type: run.run_type,
      mode: run.mode,
      status: run.status,
      input_text: truncate(run.input_text, 4000),
      output_text: truncate(run.output_text, 4000),
      confidence: run.confidence,
      provider: namesModels ? run.provider : null,
      model: namesModels ? run.model : null,
      created_at: run.created_at,
    },
    conversation,
    visitor_message: visitorMessage,
    ai_message: aiMessage,
    retrieval_debug: retrievalDebug,
    answer_strategy: answerStrategy,
    page_context: pageContext,
    selected_sources: retrievalDebug?.selected_sources || retrieval.selected_sources || [],
    prompt_preview: promptPreview,
    decision_timeline: meta.decision_timeline || [],
    safety_notes: safetyNotes,
  }));
});

// ─── GET /analytics ───
activityRouter.get('/analytics', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  const summary = await summarize(config, workspaceId);
  return res.json(summary);
});

// ─────────────────────────────────────────────────────────────────────
// Phase 2 — Operator-facing suggestion endpoints
//
// GET    /api/ai-agent/conversations/:conversationId/suggestions
// POST   /api/ai-agent/suggestions/:id/use
// POST   /api/ai-agent/suggestions/:id/dismiss
//
// Authorization: caller must be a workspace member (or global admin) of
// the conversation's workspace. RLS already restricts SELECT for clients,
// but mutations go through the service role + this middleware.
// ─────────────────────────────────────────────────────────────────────

/** ai_agent_suggestions columns authorizeSuggestion reads. */
interface SuggestionRow {
  id: string;
  workspace_id: string;
  conversation_id: string;
  status: string;
  suggested_reply: string | null;
  source_article_ids: string[] | null;
  confidence: number | null;
  visitor_message_id: string | null;
  created_at: string;
}

async function authorizeSuggestion(
  req: Request,
  res: Response,
  config: ServerConfig,
  suggestionId: string,
): Promise<{ workspaceId: string; userId: string; isAdmin: boolean; row: SuggestionRow } | null> {
  const sb = getServiceClient(config);
  const { data: row, error } = await sb
    .from('ai_agent_suggestions')
    .select('id, workspace_id, conversation_id, status, suggested_reply, source_article_ids, confidence, visitor_message_id, created_at')
    .eq('id', suggestionId)
    .maybeSingle();
  if (error || !row) {
    res.status(404).json({ error: 'suggestion_not_found' });
    return null;
  }
  // The AI's drafts for a visitor are the Inbox's (audit ai-2).
  const auth = await authorizeInboxAccess(req, res, row.workspace_id);
  if (!auth) return null;
  return { workspaceId: row.workspace_id, userId: auth.userId, isAdmin: auth.isAdmin, row };
}

activityRouter.get('/conversations/:conversationId/suggestions', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  const conversationId = req.params.conversationId;
  const sb = getServiceClient(config);
  const { data: conv } = await sb
    .from('conversations')
    .select('workspace_id, created_at, updated_at')
    .eq('id', conversationId)
    .maybeSingle();
  if (!conv) return res.status(404).json({ error: 'conversation_not_found' });
  // The AI's drafts for a visitor are the Inbox's: its roles only, and not
  // in a conversation the plan locked (as conversations.ts reads it; audit ai-2).
  const auth = await authorizeInboxAccess(req, res, conv.workspace_id);
  if (!auth) return;
  const lock = await conversationLockedNow(config, conv.workspace_id, conv);
  if (lock.locked) return res.status(403).json(conversationLockedBody(lock.state));

  const status = String(req.query.status || 'pending');
  let q = sb
    .from('ai_agent_suggestions')
    .select('id, conversation_id, visitor_message_id, suggested_reply, source_article_ids, confidence, status, created_at, updated_at')
    .eq('workspace_id', conv.workspace_id)
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(20);
  if (status !== 'all') q = q.eq('status', status);

  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });

  // Resolve source article titles/slugs (best-effort). Skip if none.
  const articleIds = Array.from(
    new Set((data || []).flatMap((r) => (r.source_article_ids as string[] | null) || [])),
  );
  const articleMap: Record<string, { id: string; title: string; slug: string | null; locale: string | null }> = {};
  if (articleIds.length > 0) {
    const { data: arts } = await sb
      .from('knowledge_base_articles')
      .select('id, title, slug, locale')
      .in('id', articleIds);
    for (const a of arts || []) {
      articleMap[a.id as string] = {
        id: a.id as string,
        title: (a.title as string) || '',
        slug: (a.slug as string) || null,
        locale: (a.locale as string) || null,
      };
    }
  }

  const items = (data || []).map((r) => ({
    ...r,
    sources: ((r.source_article_ids as string[] | null) || [])
      .map((id) => articleMap[id])
      .filter(Boolean),
  }));
  return res.json({ items });
});

activityRouter.post('/suggestions/:id/use', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  const suggestionId = routeParam(req.params.id);
  if (!suggestionId) return res.status(400).json({ error: 'invalid_params' });
  const ctx = await authorizeSuggestion(req, res, config, suggestionId);
  if (!ctx) return;
  if (ctx.row.status !== 'pending') {
    return res.status(409).json({ error: 'suggestion_not_pending', status: ctx.row.status });
  }
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('ai_agent_suggestions')
    .update({ status: 'used' })
    .eq('id', req.params.id)
    .eq('status', 'pending') // race-safe
    .select('id, status, conversation_id, workspace_id')
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(409).json({ error: 'suggestion_not_pending' });

  // Realtime echo so other open operator sessions remove the card.
  try {
    const { publishOperatorEvent } = await import('../../services/realtime/publish.js');
    await publishOperatorEvent(config, {
      kind: 'ai_suggestion_updated',
      conversation_id: data.conversation_id as string,
      workspace_id: data.workspace_id as string,
      actor_id: ctx.userId,
      suggestion_id: data.id as string,
      status: 'used',
    });
  } catch { /* best-effort */ }

  return res.json({ ok: true, suggestion: data });
});

activityRouter.post('/suggestions/:id/dismiss', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  const suggestionId = routeParam(req.params.id);
  if (!suggestionId) return res.status(400).json({ error: 'invalid_params' });
  const ctx = await authorizeSuggestion(req, res, config, suggestionId);
  if (!ctx) return;
  if (ctx.row.status !== 'pending') {
    return res.status(409).json({ error: 'suggestion_not_pending', status: ctx.row.status });
  }
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('ai_agent_suggestions')
    .update({ status: 'dismissed' })
    .eq('id', req.params.id)
    .eq('status', 'pending')
    .select('id, status, conversation_id, workspace_id')
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(409).json({ error: 'suggestion_not_pending' });

  try {
    const { publishOperatorEvent } = await import('../../services/realtime/publish.js');
    await publishOperatorEvent(config, {
      kind: 'ai_suggestion_updated',
      conversation_id: data.conversation_id as string,
      workspace_id: data.workspace_id as string,
      actor_id: ctx.userId,
      suggestion_id: data.id as string,
      status: 'dismissed',
    });
  } catch { /* best-effort */ }

  return res.json({ ok: true, suggestion: data });
});

// ─── POST /api/ai-agent/conversations/:conversationId/take-over ─────
// Manual operator takeover, kept for older clients (the web and the apps
// call POST /api/conversations/:id/take-over first): the same door (the
// Inbox's roles only, else 403 inbox_not_allowed; a conversation the plan
// locked is 403 conversation_locked) and the same atomic take
// (takeOverConversation: 409 already_assigned { assigned_to } when a
// colleague has it, the AI left alone then; otherwise theirs, on the
// timeline, and the AI stops).
const takeOverSchema = z.object({
  workspaceId: z.string().uuid(),
  assign_to_me: z.boolean().optional().default(true),
});
activityRouter.post(
  '/conversations/:conversationId/take-over',
  async (req: Request, res: Response) => {
    const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
    const conversationId = routeParam(req.params.conversationId);
    if (!conversationId) return res.status(400).json({ error: 'invalid_params' });
    const parsed = takeOverSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
    const { workspaceId, assign_to_me } = parsed.data;

    const sb = getServiceClient(config);
    const { data: conv } = await sb
      .from('conversations')
      .select('id, workspace_id, assigned_to, created_at, updated_at, ai_state:metadata->>ai_state')
      .eq('id', conversationId)
      .maybeSingle();
    if (!conv || conv.workspace_id !== workspaceId) {
      return res.status(404).json({ error: 'conversation_not_found' });
    }
    const auth = await authorizeInboxAccess(req, res, workspaceId);
    if (!auth) return;
    // Not in a conversation the plan locked: taking it would also make it
    // recent, and so open again (updated_at is what the lock is read from).
    const lock = await conversationLockedNow(config, workspaceId, conv);
    if (lock.locked) return res.status(403).json(conversationLockedBody(lock.state));

    const taken = await takeOverConversation(config, {
      workspaceId,
      conversationId,
      actorId: auth.userId,
      assignToMe: assign_to_me,
      assignedTo: (conv as { assigned_to?: string | null }).assigned_to ?? null,
      previousAiState: (conv as { ai_state?: string | null }).ai_state ?? null,
    });
    if ('heldBy' in taken) return res.status(409).json({ error: 'already_assigned', assigned_to: taken.heldBy });
    return res.json({ ok: true });
  },
);
