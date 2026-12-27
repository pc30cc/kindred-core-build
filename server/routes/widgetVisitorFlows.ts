/**
 * A visitor in one of the workspace's guided flows
 * (docs/visitor-widget/P3B.md §4.3), inside widgetRouter. The visitor is the
 * signed cookie's, and only their own run is ever given or moved.
 *
 *   POST /api/widget/flows/start          { flow_id, start_id, locale }
 *   POST /api/widget/flows/runs/:id/act   { action_id, step, node, conversation_id, locale } and what they did
 *   GET  /api/widget/flows/current?locale=
 *
 * Each answers { state }. The rules: server/services/widget/flows/acts.ts.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { getServiceClient } from '../supabase.js';
import { actInFlow, currentFlow, startFlow, type FlowAnswer, type VisitorAct } from '../services/widget/flows/acts.js';
import type { FlowVisitor } from '../services/widget/flows/world.js';
import { submitSchema, type SubmitBody } from '../services/widget/forms/submissions.js';
import { enforceOrigin, enforceWidgetToken, widgetRateLimit } from '../services/widget/security.js';
import { readVisitorCookie } from '../services/widget/visitorIdentity.js';
import { FLOW_ITEM_ID } from '../../shared/widgetFlows.js';

export const widgetVisitorFlowsRouter = Router();
widgetVisitorFlowsRouter.use(enforceWidgetToken);
widgetVisitorFlowsRouter.use(enforceOrigin);

const uuid = z.string().uuid().transform((v) => v.toLowerCase());
const locale = z.string().max(35);
const startSchema = z.object({ flow_id: uuid, start_id: uuid, locale });
const placeSchema = z.object({
  action_id: uuid, step: z.number().int().min(0).max(2_147_483_646), node: z.string().max(20), conversation_id: uuid.nullable().optional(), locale,
});
const actSchema = z.discriminatedUnion('do', [
  placeSchema.extend({ do: z.literal('choose'), choice: z.string().regex(FLOW_ITEM_ID) }),
  placeSchema.extend({ do: z.literal('department'), department_id: uuid }),
  placeSchema.extend({ do: z.literal('form') }).merge(submitSchema),
  placeSchema.extend({ do: z.literal('back') }),
  placeSchema.extend({ do: z.literal('restart') }),
  placeSchema.extend({ do: z.literal('human') }),
]);

/** What was done, without the place it was done at. */
function actOf(body: z.infer<typeof actSchema>): VisitorAct {
  switch (body.do) {
    case 'choose': return { do: 'choose', choice: body.choice };
    case 'department': return { do: 'department', department_id: body.department_id };
    case 'form': {
      const { client_submission_id, revision, answers, asked, sentences } = body;
      return { do: 'form', submit: { client_submission_id, revision, answers, asked, sentences, locale: body.locale } as SubmitBody };
    }
    default: return { do: body.do };
  }
}

/** Runs it for the signed visitor and says what came of it; a failure is logged by its reason alone. */
async function answer(req: Request, res: Response, work: (visitor: FlowVisitor) => Promise<FlowAnswer>): Promise<void> {
  const workspaceId = (req as Request & { _widgetWorkspaceId?: string })._widgetWorkspaceId;
  if (!workspaceId) { res.status(400).json({ error: 'workspace_id required' }); return; }
  const visitorId = readVisitorCookie(req, workspaceId)?.v;
  if (!visitorId) { res.status(401).json({ error: 'visitor_unknown' }); return; }
  const config = serverConfigOf(req);
  try {
    const out = await work({ config, sb: getServiceClient(config), req, res, workspaceId, visitorId });
    if ('refused' in out) res.status(out.refused.status).json(out.refused.body);
    else res.json(out);
  } catch (err) {
    console.error('[widget-flows]', err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  }
}

const INVALID = { error: 'invalid_request' } as const;

widgetVisitorFlowsRouter.post('/start', widgetRateLimit('flow_start'), async (req, res) => {
  const body = startSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json(INVALID);
  await answer(req, res, (visitor) => startFlow(visitor, { flowId: body.data.flow_id, startId: body.data.start_id, locale: body.data.locale }));
});

widgetVisitorFlowsRouter.post('/runs/:id/act', widgetRateLimit('flow'), async (req, res) => {
  const [id, body] = [uuid.safeParse(req.params.id), actSchema.safeParse(req.body)];
  if (!id.success) return res.status(404).json({ error: 'flow_not_found' });
  if (!body.success) return res.status(400).json(INVALID);
  const { action_id: actionId, step, node, conversation_id: conversationId } = body.data;
  await answer(req, res, (visitor) => actInFlow(visitor, id.data, {
    actionId, step, node, conversationId: conversationId ?? null, locale: body.data.locale, act: actOf(body.data),
  }));
});

widgetVisitorFlowsRouter.get('/current', widgetRateLimit('flow'), async (req, res) => {
  const asked = locale.optional().safeParse(req.query.locale);
  if (!asked.success) return res.status(400).json(INVALID);
  await answer(req, res, (visitor) => currentFlow(visitor, asked.data ?? ''));
});
