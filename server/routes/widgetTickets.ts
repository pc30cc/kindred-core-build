/**
 * Tickets a visitor opens in the chat widget (docs/visitor-widget/P5.md §5),
 * inside widgetRouter. The visitor is the signed cookie's, and only what is
 * theirs is ever listed or answered: a reference opens nothing here.
 *
 *   GET  /api/widget/tickets?workspace_id&locale   { tickets, form, closed }
 *   POST /api/widget/tickets                       { ticket, text, continued }
 *
 * The rules: server/services/widget/tickets. A failure is logged by its reason
 * alone, never with what was written.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { getServiceClient } from '../supabase.js';
import { enforceOrigin, enforceWidgetToken, refuseBeyondMessages, resolveWorkspaceId, widgetRateLimit } from '../services/widget/security.js';
import type { TicketVisitor } from '../services/widget/tickets/ask.js';
import { ticketGate } from '../services/widget/tickets/gate.js';
import { visitorTickets } from '../services/widget/tickets/list.js';
import { submitTicket, type TicketAnswer, type TicketRequest } from '../services/widget/tickets/submit.js';
import { readVisitorCookie } from '../services/widget/visitorIdentity.js';
import { visitorLanguage } from '../../shared/visitorLanguages.js';
import { TICKET_SOURCES, type TicketFormSetting } from '../../shared/visitorTickets.js';

export const widgetTicketsRouter = Router();
widgetTicketsRouter.use(enforceWidgetToken);
widgetTicketsRouter.use(enforceOrigin);

const uuid = z.string().uuid().transform((v) => v.toLowerCase());
const locale = z.string().max(35).optional();
const listQuery = z.object({ workspace_id: z.string().max(64).optional(), locale });
const ticketBody = z.object({
  workspace_id: z.string().max(64).optional(),
  client_ticket_id: uuid,
  /** Of the form they were shown (shared/visitorTickets.ts revisionOf). */
  revision: z.number().int().min(0).max(0xffff_ffff),
  answers: z.record(z.unknown()),
  source: z.enum(TICKET_SOURCES),
  locale,
  // Context only, as POST /message takes them: what is not usable is dropped.
  ui_language: z.preprocess((v) => visitorLanguage(v)?.id, z.string().optional()),
  flow_run: z.preprocess((v) => (uuid.safeParse(v).success ? v : undefined), uuid.optional()),
  privacy_consent: z.boolean().optional(),
  // A field people never see: whatever a script writes in it passes here and
  // gets the route's quiet answer, never a refusal that names it.
  honeypot: z.unknown().optional(),
  follow_up_of: uuid.nullable().optional().transform((v) => v ?? undefined),
});

const INVALID = { error: 'invalid_request' } as const;
/** Nothing was sent, and it is not said. */
const QUIET = { ticket: null, text: '', continued: false } as const;
type Work = (visitor: TicketVisitor, setting: TicketFormSetting) => Promise<object | null>;

/** Runs it for the signed visitor while there are tickets. `work` gives the answer, or null once it has written one. */
async function answer(req: Request, res: Response, workspaceId: string | null, work: Work): Promise<void> {
  if (!workspaceId) { if (!res.headersSent) res.status(400).json({ error: 'workspace_id required' }); return; }
  const visitorId = readVisitorCookie(req, workspaceId)?.v;
  if (!visitorId) { res.status(401).json({ error: 'visitor_unknown' }); return; }
  const config = serverConfigOf(req);
  try {
    const sb = getServiceClient(config);
    const gate = await ticketGate(config, sb, workspaceId);
    const out = 'refused' in gate ? gate : await work({ config, sb, req, res, workspaceId, visitorId }, gate.setting);
    if (!out) return;
    const refused = (out as { refused?: { status: number; body: object } }).refused;
    res.status(refused?.status ?? 200).json(refused?.body ?? out);
  } catch (err) {
    console.error('[widget-tickets]', err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  }
}

widgetTicketsRouter.get('/', widgetRateLimit('tickets'), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const asked = listQuery.safeParse(req.query);
  if (!asked.success) { res.status(400).json(INVALID); return; }
  await answer(req, res, resolveWorkspaceId(req, res, asked.data.workspace_id), (visitor, setting) => visitorTickets(visitor, setting, asked.data.locale));
});

widgetTicketsRouter.post('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const body = ticketBody.safeParse(req.body);
  if (!body.success) { res.status(400).json(INVALID); return; }
  const workspaceId = resolveWorkspaceId(req, res, body.data.workspace_id);
  if (res.headersSent) return;
  if (body.data.honeypot) { res.json(QUIET); return; }
  // It writes to the team as a message does, and is counted as one.
  const limited = refuseBeyondMessages(req, res);
  if (limited) { res.status(limited.status).json(limited.body); return; }
  await answer(req, res, workspaceId, async (visitor, setting) => {
    const out = await submitTicket(visitor, setting, body.data as TicketRequest);
    return 'answered' in out ? null : out satisfies TicketAnswer | { refused: unknown };
  });
});
