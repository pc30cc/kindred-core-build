/**
 * The three routes of a screen shown in a call (docs/visitor-widget/P7.md
 * §6.1), the same for everyone who may ask:
 *
 *   GET  <path>        who shows, and why the asker could not start now
 *   POST <path>        { sid }           show mine, on this connection of the room
 *   POST <path>/stop   { sid, reason }   end mine, or the other side's
 *
 * Mounted by the chat's invitation routes, the call widget's and the
 * operators' (widgetCallInvitations.ts, callWidget.ts, calls.ts). Who may ask
 * is theirs to prove, with their own 401, 403 and 404 (`load`); what a screen
 * may do is screenShare.ts's.
 */
import type { Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import {
  SHARE_CLIENT_STOPS,
  screenShareRefusal,
  type ScreenShareRefusal,
  type ScreenShareView,
} from '../../shared/callScreenShare.js';
import { claimShare, stopShare, viewShare, warnOfShare, type ShareAsker, type ShareCall } from '../services/calls/screenShare.js';

export type ShareAction = 'read' | 'claim' | 'stop';

/** Who asks about which call; null once the refusal is written. */
export interface ShareRequest {
  config: ServerConfig;
  /** The call's whole row; null for an invitation nobody joined yet. */
  call: ShareCall | null;
  who: ShareAsker;
}

const claimBody = z.object({ sid: z.string().min(1).max(100) });
const stopBody = claimBody.extend({ reason: z.enum(SHARE_CLIENT_STOPS) });
const NO_CALL: ScreenShareView = { holder: null, mine: false, blocked: 'call_not_active' };

function answer(res: Response, result: ScreenShareView | ScreenShareRefusal, more: Record<string, unknown> = {}): void {
  if (typeof result !== 'string') {
    res.json({ screen_share: result, ...more });
    return;
  }
  const { status, body } = screenShareRefusal(result);
  res.status(status).json(body);
}

export function mountScreenShare(
  router: Router,
  path: string,
  /** Router middleware each of the three passes first (a limiter). */
  before: RequestHandler[],
  load: (req: Request, res: Response, action: ShareAction) => Promise<ShareRequest | null>,
  /** What a GET's 200 says beside the share. */
  beside: (req: Request) => Record<string, unknown> = () => ({}),
): void {
  const handle = (action: ShareAction, run: (req: Request, res: Response, asked: ShareRequest) => Promise<void>): RequestHandler => async (req, res) => {
    // Never a stored answer: it is true for this moment only.
    res.setHeader('Cache-Control', 'no-store');
    let asked: ShareRequest | null = null;
    try {
      asked = await load(req, res, action);
      if (asked) await run(req, res, asked);
    } catch (err) {
      warnOfShare(`${action} was not answered`, asked?.call?.id ?? '-', err);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error', code: 'internal_error' });
    }
  };
  const invalid = (res: Response): void => { res.status(400).json({ error: 'invalid_body', code: 'invalid_body' }); };

  router.get(path, ...before, handle('read', async (req, res, { config, call, who }) => {
    answer(res, call ? await viewShare(config, call, who) : NO_CALL, beside(req));
  }));

  router.post(path, ...before, handle('claim', async (req, res, { config, call, who }) => {
    const body = claimBody.safeParse(req.body);
    if (!body.success) return invalid(res);
    answer(res, call ? await claimShare(config, call.id, who, body.data.sid) : 'call_not_active');
  }));

  router.post(`${path}/stop`, ...before, handle('stop', async (req, res, { config, call, who }) => {
    const body = stopBody.safeParse(req.body);
    if (!body.success) return invalid(res);
    answer(res, call ? await stopShare(config, call, who, body.data.sid, body.data.reason) : NO_CALL);
  }));
}
