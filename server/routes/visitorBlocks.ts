/**
 * Blocking and reporting a visitor, for every member who may use the Inbox
 * (docs/VISITOR_BLOCKS.md). Marking as spam stays its own, softer action.
 *
 *   GET  /?workspace_id=   { blocks }
 *   POST /block            { workspace_id, conversation_id, with_ip? }
 *   POST /unblock          { workspace_id, conversation_id | block_id }
 *   POST /report           { workspace_id, conversation_id, reason, note?, locale? }
 */
import { Router } from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { authorizeInboxAccess } from '../lib/inboxAccess.js';
import { publishOperatorEvent } from '../services/realtime/publish.js';
import { blockVisitor, listVisitorBlocks, unblockVisitor, VisitorBlocksUnavailable, type BlockResult } from '../services/visitorBlocks.js';
import { sendMessage, SupportError } from '../services/platformSupport/service.js';
import { clientPlatformOf } from '../services/platformSupport/text.js';
import { REPORT_NOTE_MAX, REPORT_REASONS, reportText } from '../../shared/visitorReport.js';

export const visitorBlocksRouter = Router();

const blockSchema = z.object({
  workspace_id: z.string().uuid(),
  conversation_id: z.string().uuid(),
  with_ip: z.boolean().optional().default(false),
});
const unblockSchema = z.object({
  workspace_id: z.string().uuid(),
  conversation_id: z.string().uuid().optional(),
  block_id: z.string().uuid().optional(),
}).refine((v) => !!v.conversation_id || !!v.block_id);
const reportSchema = z.object({
  workspace_id: z.string().uuid(),
  conversation_id: z.string().uuid(),
  reason: z.enum(REPORT_REASONS),
  note: z.string().max(REPORT_NOTE_MAX).optional(),
  locale: z.string().max(20).optional(),
});

function fail(res: Response, step: string, err: unknown): Response {
  if (err instanceof VisitorBlocksUnavailable) return res.status(409).json({ error: err.message });
  if (err instanceof SupportError) return res.status(err.status).json({ error: err.code });
  console.error(`[visitor-blocks] ${step} failed:`, err instanceof Error ? err.message : err);
  return res.status(500).json({ error: 'internal_error' });
}

/** Every operator's inbox re-reads the rows: they changed queues, as for spam. */
function announce(config: ServerConfig, workspaceId: string, actorId: string, result: BlockResult, blocked: boolean): void {
  for (const id of result.conversation_ids ?? []) {
    void publishOperatorEvent(config, {
      kind: 'spam_changed',
      conversation_id: id,
      workspace_id: workspaceId,
      actor_id: actorId,
      is_spam: blocked,
      contact_id: result.contact_id ?? null,
    });
  }
}

visitorBlocksRouter.get('/', async (req, res) => {
  const config = serverConfigOf(req);
  const workspaceId = z.string().uuid().safeParse(req.query.workspace_id);
  if (!workspaceId.success) return res.status(400).json({ error: 'invalid_params' });
  const auth = await authorizeInboxAccess(req, res, workspaceId.data);
  if (!auth) return;
  try {
    return res.json({ blocks: await listVisitorBlocks(config, workspaceId.data) });
  } catch (err) {
    return fail(res, 'list', err);
  }
});

visitorBlocksRouter.post('/block', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = blockSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const { workspace_id: workspaceId, conversation_id: conversationId, with_ip: withIp } = parsed.data;
  const auth = await authorizeInboxAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const result = await blockVisitor(config, { workspaceId, conversationId, operatorId: auth.userId, withIp });
    if (result.outcome === 'not_found') return res.status(404).json({ error: 'conversation_not_found' });
    if (result.outcome !== 'blocked') return res.status(409).json({ error: 'visitor_not_blockable' });
    announce(config, workspaceId, auth.userId, result, true);
    return res.json({ ok: true, block_id: result.block_id, conversation_ids: result.conversation_ids ?? [], ip_blocked: result.ip_blocked === true });
  } catch (err) {
    return fail(res, 'block', err);
  }
});

visitorBlocksRouter.post('/unblock', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = unblockSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const workspaceId = parsed.data.workspace_id;
  const auth = await authorizeInboxAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const result = await unblockVisitor(config, { workspaceId, conversationId: parsed.data.conversation_id, blockId: parsed.data.block_id });
    if (result.outcome === 'not_found') return res.status(404).json({ error: 'conversation_not_found' });
    announce(config, workspaceId, auth.userId, result, false);
    return res.json({ ok: true, conversation_ids: result.conversation_ids ?? [] });
  } catch (err) {
    return fail(res, 'unblock', err);
  }
});

visitorBlocksRouter.post('/report', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = reportSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const { workspace_id: workspaceId, conversation_id: conversationId, reason, note, locale } = parsed.data;
  const auth = await authorizeInboxAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const { data, error } = await getServiceClient(config)
      .from('conversations')
      .select('id, contacts(name, visitor_code)')
      .eq('id', conversationId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return res.status(404).json({ error: 'conversation_not_found' });
    const joined = (data as { contacts?: unknown }).contacts;
    const contact = (Array.isArray(joined) ? joined[0] : joined) as { name?: string | null; visitor_code?: string | null } | null | undefined;
    await sendMessage(config, auth.userId, {
      body: reportText({ locale, reason, note, person: contact?.name || contact?.visitor_code || null, conversationId }),
      clientMessageId: null,
      sourceWorkspaceId: workspaceId,
      client: clientPlatformOf(req.headers['x-client-platform']),
    });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, 'report', err);
  }
});
