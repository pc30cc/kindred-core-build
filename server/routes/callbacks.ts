/**
 * Phase 8D — Callback request HTTP routes (operator-side).
 * Visitor-side creation goes through the widget router (separate auth).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import {
  listCallbacks,
  updateCallbackStatus,
  getCallbackCounts,
  type CallbackStatus,
} from '../services/calls/callbacks.js';
import { authorizeWorkspaceAccess } from '../lib/workspaceAuth.js';
import { OPERATOR_ROLES } from '../services/callCenter/callOwnership.js';

export const callbacksRouter = Router();

type ReqWithConfig = Request & { serverConfig: ServerConfig };

async function requireMember(req: Request, res: Response, _config: ServerConfig, workspaceId: string) {
  return authorizeWorkspaceAccess(req, res, workspaceId);
}

// GET /api/callbacks/:workspaceId?status=open|requested|...
callbacksRouter.get('/:workspaceId', async (req, res) => {
  const config = (req as unknown as ReqWithConfig).serverConfig;
  const auth = await requireMember(req, res, config, req.params.workspaceId);
  if (!auth) return;
  const status = req.query.status as CallbackStatus | 'open' | undefined;
  const rows = await listCallbacks(config, req.params.workspaceId, status);
  res.json({ callbacks: rows });
});

// GET /api/callbacks/:workspaceId/counts
callbacksRouter.get('/:workspaceId/counts', async (req, res) => {
  const config = (req as unknown as ReqWithConfig).serverConfig;
  const auth = await requireMember(req, res, config, req.params.workspaceId);
  if (!auth) return;
  const counts = await getCallbackCounts(config, req.params.workspaceId);
  res.json(counts);
});

// PATCH /api/callbacks/:workspaceId/:id  { status }
// By a role that works with calls, as the call center's callback routes.
callbacksRouter.patch('/:workspaceId/:id', async (req, res) => {
  const config = (req as unknown as ReqWithConfig).serverConfig;
  const auth = await requireMember(req, res, config, req.params.workspaceId);
  if (!auth) return;
  if (!auth.isAdmin && !OPERATOR_ROLES.has(String(auth.role))) {
    return res.status(403).json({ error: 'operator_permission_required' });
  }
  const parsed = z.object({
    status: z.enum(['requested', 'scheduled', 'in_progress', 'completed', 'cancelled']),
  }).safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_body' });
  try {
    const row = await updateCallbackStatus(
      config,
      req.params.workspaceId,
      req.params.id,
      parsed.data.status as CallbackStatus,
      auth.userId,
    );
    if (!row) return res.status(404).json({ error: 'not_found' });
    res.json({ callback: row });
  } catch (e) {
    res.status(500).json({ error: (e instanceof Error && e.message) || 'failed' });
  }
});
