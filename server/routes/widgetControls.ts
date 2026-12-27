/**
 * What a visitor does with their own chat (docs/visitor-widget/P6.md §5),
 * inside widgetRouter and behind its session token, origin and visitor
 * cookie: this router adds none of them.
 *
 *   POST /api/widget/conversations/:id/close   { workspace_id }  → EndChatAnswer
 *   GET  /api/widget/conversations/:id/export  ?workspace_id=    → ChatExport
 *
 * Each only while the plan gives it and the workspace has it on, read for
 * this request, and only for a conversation of the signed visitor's own: an
 * id in the request proves nothing. A plan, a setting or a conversation that
 * cannot be read is a 503, never a refusal and never an "off". Every 403 has
 * its `code`: the widget takes one without for an expired session.
 *
 * No answer may be kept by anybody. A failure is logged by its reason alone.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { resolveWorkspaceId, verifyConversationOwnership, widgetRateLimit, type OwnedConversation } from '../services/widget/security.js';
import { controlPartNow } from '../services/widget/controls/controlParts.js';
import { endVisitorChat } from '../services/widget/controls/endChat.js';
import { exportVisitorChat } from '../services/widget/controls/exportChat.js';
import { END_CHAT_REFUSALS, EXPORT_REFUSALS } from '../../shared/widgetControls.js';

export const widgetControlsRouter = Router();

type Answer = { status: number; body: object };
interface OwnChat { config: ServerConfig; workspaceId: string; conversation: OwnedConversation }

const NOT_OWNED: Answer = { status: 403, body: { error: 'Access denied to this conversation', code: 'CONVERSATION_ACCESS_DENIED' } };
const conversationIdParam = z.string().uuid().transform((id) => id.toLowerCase());

/** Runs it for the signed visitor's own conversation while they may; what it throws is a failure nobody caused. */
async function answer(
  req: Request, res: Response, part: 'end' | 'export', refusals: { disabled: Answer; unavailable: Answer }, workspace: unknown,
  work: (chat: OwnChat) => Promise<Answer>,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const id = conversationIdParam.safeParse(req.params.id);
  if (!id.success || (workspace !== undefined && typeof workspace !== 'string')) { res.status(400).json({ error: 'invalid_request' }); return; }
  const workspaceId = resolveWorkspaceId(req, res, workspace as string | undefined);
  if (!workspaceId) { if (!res.headersSent) res.status(400).json({ error: 'workspace_id required' }); return; }
  const config = serverConfigOf(req);
  const decide = async (): Promise<Answer> => {
    const now = await controlPartNow(config, workspaceId, part);
    if (now !== 'on') return now === 'off' ? refusals.disabled : refusals.unavailable;
    const owned = await verifyConversationOwnership(config, id.data, workspaceId, null, null, req);
    if (owned.failed) return refusals.unavailable;
    if (!owned.valid || !owned.conversation) return NOT_OWNED;
    return work({ config, workspaceId, conversation: owned.conversation });
  };
  let out: Answer;
  try {
    out = await decide();
  } catch (err) {
    console.error(`[widget-controls] ${part}:`, err instanceof Error ? err.message : err);
    out = refusals.unavailable;
  }
  if (!res.headersSent) res.status(out.status).json(out.body);
}

widgetControlsRouter.post('/:id/close', widgetRateLimit('chat_end'), (req: Request, res: Response) =>
  answer(req, res, 'end', END_CHAT_REFUSALS, (req.body as { workspace_id?: unknown } | undefined)?.workspace_id, async ({ config, workspaceId, conversation }) => {
    const ended = await endVisitorChat(config, { workspaceId, conversationId: conversation.id });
    if (ended.outcome === 'ended') return { status: 200, body: ended.answer };
    return ended.outcome === 'call_active' ? END_CHAT_REFUSALS.callActive : NOT_OWNED;
  }));

widgetControlsRouter.get('/:id/export', widgetRateLimit('chat_export'), (req: Request, res: Response) =>
  answer(req, res, 'export', EXPORT_REFUSALS, req.query.workspace_id, async ({ config, workspaceId, conversation }) =>
    ({ status: 200, body: await exportVisitorChat(config, workspaceId, conversation) })));
