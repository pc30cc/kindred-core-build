/**
 * The forms an operator sent into the visitor's conversation
 * (docs/visitor-widget/P3A.md §4.3), inside widgetRouter. The visitor is the
 * signed cookie's; a form is given, and an answer taken, only where the form
 * was asked for in a conversation of theirs.
 *
 *   GET   /api/widget/forms/:id?conversation_id=&locale=
 *   POST  /api/widget/forms/:id/submissions
 *   PATCH /api/widget/forms/submissions/:id
 *
 * The rules and the writes: server/services/widget/forms/threadAnswers.ts.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { getServiceClient } from '../supabase.js';
import { enforceOrigin, enforceWidgetToken, widgetRateLimit } from '../services/widget/security.js';
import { readVisitorCookie } from '../services/widget/visitorIdentity.js';
import { submitSchema, type FormVisitor } from '../services/widget/forms/submissions.js';
import { editSubmission, readThreadForm, submitThreadForm } from '../services/widget/forms/threadAnswers.js';

export const widgetVisitorFormsRouter = Router();
widgetVisitorFormsRouter.use(enforceWidgetToken);
widgetVisitorFormsRouter.use(enforceOrigin);

const uuid = z.string().uuid();
const askSchema = z.object({ conversation_id: uuid, locale: z.string().max(35).optional() });
const editSchema = z.object({
  client_edit_id: uuid,
  expected_revision: z.number().int().min(1).max(2_147_483_647),
  answers: z.record(z.unknown()),
  locale: z.string().max(35),
});

/** The signed visitor of the request, or null once the answer is sent. */
function visitorOf(req: Request, res: Response): (FormVisitor & { visitorId: string }) | null {
  const workspaceId = (req as Request & { _widgetWorkspaceId?: string })._widgetWorkspaceId;
  if (!workspaceId) { res.status(400).json({ error: 'workspace_id required' }); return null; }
  const visitorId = readVisitorCookie(req, workspaceId)?.v;
  if (!visitorId) { res.status(401).json({ error: 'visitor_unknown' }); return null; }
  const config = serverConfigOf(req);
  return { config, sb: getServiceClient(config), req, workspaceId, visitorId };
}

/** Runs a service and says what it answered; a failure is logged by its reason alone. */
async function answer(res: Response, work: () => Promise<object>): Promise<void> {
  try {
    const out = await work();
    if ('refused' in out) {
      const { status, body } = out.refused as { status: number; body: object };
      res.status(status).json(body);
    } else res.json(out);
  } catch (err) {
    console.error('[widget-forms]', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'internal_error' });
  }
}

widgetVisitorFormsRouter.get('/:id', widgetRateLimit('poll'), async (req, res) => {
  const [id, query] = [uuid.safeParse(req.params.id), askSchema.safeParse(req.query)];
  if (!id.success || !query.success) return res.status(404).json({ error: 'form_not_found' });
  const visitor = visitorOf(req, res);
  if (visitor) await answer(res, () => readThreadForm(visitor, id.data, query.data.conversation_id, query.data.locale));
});

widgetVisitorFormsRouter.post('/:id/submissions', widgetRateLimit('message'), async (req, res) => {
  const [id, body] = [uuid.safeParse(req.params.id), submitSchema.extend({ conversation_id: uuid }).safeParse(req.body)];
  if (!id.success) return res.status(404).json({ error: 'form_not_found' });
  if (!body.success) return res.status(400).json({ error: 'invalid_payload' });
  const visitor = visitorOf(req, res);
  if (visitor) await answer(res, () => submitThreadForm(visitor, id.data, body.data.conversation_id, body.data));
});

widgetVisitorFormsRouter.patch('/submissions/:id', widgetRateLimit('message'), async (req, res) => {
  const [id, body] = [uuid.safeParse(req.params.id), editSchema.safeParse(req.body)];
  if (!id.success) return res.status(404).json({ error: 'form_not_found' });
  if (!body.success) return res.status(400).json({ error: 'invalid_payload' });
  const visitor = visitorOf(req, res);
  if (visitor) await answer(res, () => editSubmission(visitor, id.data, body.data as Parameters<typeof editSubmission>[2]));
});
