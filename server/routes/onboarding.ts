/**
 * THE GETTING-STARTED GUIDE (owner, 2026-12-20; migration 309;
 * docs/operations/ONBOARDING_GUIDE.md).
 *
 *   GET /api/onboarding?workspaceId=   the signed-in person: whether the
 *                                      guide is on for the brand, how their
 *                                      tour ended, their goals and one-time
 *                                      tips, and (for the workspace's owner
 *                                      or an admin) its setup checklist
 *   PUT /api/onboarding                the person's own state:
 *                                      {action:'tour', outcome, goals?, tips?}
 *                                      {action:'goals', goals}
 *                                      {action:'tip', tip}
 *                                      {action:'checklist', workspaceId, hidden}
 *
 * Every write is the caller's own row (public.user_onboarding, one per
 * person). The checklist's ticks are never stored: each GET reads them from
 * the workspace's own data (a visitor seen through the widget, a connected
 * channel, a published article, the AI switched on, a colleague invited),
 * so they follow what really happened.
 *
 * The brand's switch is the platform feature flag `onboarding_guide` (Super
 * Admin → Feature flags); a missing flag reads as off. Before 309 the GET
 * answers `available: false` (the panel shows no guide and no menu entry)
 * and the PUT answers 409 migration_required.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { authorizeWorkspaceAccessFor, requireUser, serverConfigOf } from '../lib/workspaceAuth.js';
import { isRelationMissing } from '../services/billing/entitlementParse.js';
import {
  CHECKLIST_STEPS,
  ONBOARDING_FLAG_KEY,
  ONBOARDING_GOALS,
  ONBOARDING_TIPS,
  ONBOARDING_TOUR_VERSION,
  nextHiddenList,
  normalizeGoals,
  normalizeTips,
  type ChecklistStep,
  type OnboardingView,
  type TourOutcome,
} from '../../shared/onboarding.js';

export const onboardingRouter: Router = express.Router();

const TABLE = 'user_onboarding';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface StoredRow {
  tour_outcome: TourOutcome | null;
  tour_version: number | null;
  tour_finished_at: string | null;
  goals: string[] | null;
  tips_seen: string[] | null;
  checklist_hidden: string[] | null;
}

type RowRead = { status: 'ok'; row: StoredRow | null } | { status: 'missing' };

function schemaMissing(error: unknown): boolean {
  return isRelationMissing(error as { code?: string; message?: string; details?: string } | null, TABLE);
}

/** The person's row; `missing` before 309. Any other failure throws. */
export async function readOnboardingRow(config: ServerConfig, userId: string): Promise<RowRead> {
  const { data, error } = await getServiceClient(config)
    .from(TABLE)
    .select('tour_outcome, tour_version, tour_finished_at, goals, tips_seen, checklist_hidden')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    if (schemaMissing(error)) return { status: 'missing' };
    throw new Error(`user_onboarding read failed: ${error.message}`);
  }
  return { status: 'ok', row: (data as StoredRow | null) ?? null };
}

/** The brand's switch: the platform flag, off when missing or unreadable. */
export async function onboardingEnabled(config: ServerConfig): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('feature_flags')
    .select('enabled')
    .is('workspace_id', null)
    .eq('key', ONBOARDING_FLAG_KEY)
    .limit(1);
  if (error || !Array.isArray(data) || data.length === 0) return false;
  return (data[0] as { enabled?: boolean | null }).enabled === true;
}

/** The person's role in a workspace from their own membership row (a platform admin is not a member by being one). */
async function memberRole(config: ServerConfig, workspaceId: string, userId: string): Promise<string | null> {
  const { data, error } = await getServiceClient(config)
    .from('workspace_members')
    .select('role, suspended_at')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as { role?: string | null; suspended_at?: string | null };
  if (row.suspended_at) return null;
  return typeof row.role === 'string' ? row.role : null;
}

/** True when the query found at least `min` rows; a failed read counts as not done. */
async function hasRows(query: PromiseLike<{ data: unknown; error: unknown }>, min = 1): Promise<boolean> {
  try {
    const { data, error } = await query;
    return !error && Array.isArray(data) && data.length >= min;
  } catch {
    return false;
  }
}

/**
 * The checklist's ticks, read live (each a one-row probe on an indexed
 * column). A step whose read fails shows as not done.
 */
export async function checklistSteps(config: ServerConfig, workspaceId: string): Promise<Record<ChecklistStep, boolean>> {
  const sb = getServiceClient(config);
  const [visitorSeen, widgetChat, channel, article, ai, invitation, colleagues] = await Promise.all([
    // The widget ran on a site: a visitor session (written when tracking is
    // allowed) or a conversation started from it.
    hasRows(sb.from('visitor_sessions').select('id').eq('workspace_id', workspaceId).limit(1)),
    hasRows(sb.from('conversations').select('id').eq('workspace_id', workspaceId).not('visitor_session_id', 'is', null).limit(1)),
    hasRows(sb.from('channel_integrations').select('id').eq('workspace_id', workspaceId).eq('status', 'connected').limit(1)),
    hasRows(sb.from('knowledge_base_articles').select('id').eq('workspace_id', workspaceId).eq('status', 'published').limit(1)),
    hasRows(sb.from('ai_agent_settings').select('id').eq('workspace_id', workspaceId).eq('enabled', true).limit(1)),
    hasRows(sb.from('workspace_invitations').select('id').eq('workspace_id', workspaceId).is('revoked_at', null).limit(1)),
    hasRows(sb.from('workspace_members').select('user_id').eq('workspace_id', workspaceId).limit(2), 2),
  ]);
  const steps = {
    widget: visitorSeen || widgetChat,
    channel,
    kb: article,
    ai,
    team: invitation || colleagues,
  } satisfies Record<ChecklistStep, boolean>;
  return steps;
}

function emptyView(available: boolean, enabled: boolean): OnboardingView {
  return {
    available,
    enabled,
    tour: { outcome: null, version: ONBOARDING_TOUR_VERSION, finishedAt: null },
    goals: [],
    tipsSeen: [],
    role: null,
    checklist: null,
  };
}

onboardingRouter.get('/', async (req: Request, res: Response) => {
  const userId = await requireUser(req, res);
  if (!userId) return;
  const config = serverConfigOf(req);
  const rawWorkspace = req.query.workspaceId;
  const workspaceId = typeof rawWorkspace === 'string' && UUID_RE.test(rawWorkspace) ? rawWorkspace : null;
  if (rawWorkspace !== undefined && !workspaceId) return res.status(400).json({ error: 'invalid_workspace' });

  try {
    const read = await readOnboardingRow(config, userId);
    if (read.status === 'missing') return res.json(emptyView(false, false));
    const enabled = await onboardingEnabled(config);
    if (!enabled) return res.json(emptyView(true, false));

    const row = read.row;
    const view: OnboardingView = {
      ...emptyView(true, true),
      tour: {
        outcome: row?.tour_outcome ?? null,
        version: row?.tour_version ?? ONBOARDING_TOUR_VERSION,
        finishedAt: row?.tour_finished_at ?? null,
      },
      goals: normalizeGoals(row?.goals),
      tipsSeen: normalizeTips(row?.tips_seen),
    };
    if (workspaceId) {
      const role = await memberRole(config, workspaceId, userId);
      view.role = role;
      if (role === 'owner' || role === 'admin') {
        view.checklist = {
          hidden: (row?.checklist_hidden ?? []).includes(workspaceId),
          steps: await checklistSteps(config, workspaceId),
        };
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json(view);
  } catch {
    return res.status(500).json({ error: 'onboarding_unavailable' });
  }
});

const goalsSchema = z.array(z.enum(ONBOARDING_GOALS)).max(ONBOARDING_GOALS.length);

const updateSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('tour'),
    outcome: z.enum(['completed', 'skipped']),
    goals: goalsSchema.optional(),
    tips: z.array(z.enum(ONBOARDING_TIPS)).max(ONBOARDING_TIPS.length).optional(),
  }),
  z.object({ action: z.literal('goals'), goals: goalsSchema }),
  z.object({ action: z.literal('tip'), tip: z.enum(ONBOARDING_TIPS) }),
  z.object({ action: z.literal('checklist'), workspaceId: z.string().regex(UUID_RE), hidden: z.boolean() }),
]);

onboardingRouter.put('/', async (req: Request, res: Response) => {
  const userId = await requireUser(req, res);
  if (!userId) return;
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_input' });
  const update = parsed.data;
  const config = serverConfigOf(req);

  if (update.action === 'checklist') {
    // Only a workspace the person belongs to (a seat past the plan's limit included).
    const auth = await authorizeWorkspaceAccessFor(req, res, userId, update.workspaceId, { allowSeatLocked: true });
    if (!auth) return;
  }

  try {
    const read = await readOnboardingRow(config, userId);
    if (read.status === 'missing') return res.status(409).json({ error: 'migration_required' });
    const row = read.row;
    const now = new Date().toISOString();
    const next: Record<string, unknown> = {
      user_id: userId,
      tour_outcome: row?.tour_outcome ?? null,
      tour_version: row?.tour_version ?? ONBOARDING_TOUR_VERSION,
      tour_finished_at: row?.tour_finished_at ?? null,
      goals: normalizeGoals(row?.goals),
      tips_seen: normalizeTips(row?.tips_seen),
      checklist_hidden: row?.checklist_hidden ?? [],
      updated_at: now,
    };
    switch (update.action) {
      case 'tour':
        next.tour_outcome = update.outcome;
        next.tour_version = ONBOARDING_TOUR_VERSION;
        next.tour_finished_at = now;
        if (update.goals) next.goals = normalizeGoals(update.goals);
        if (update.tips?.length) next.tips_seen = normalizeTips([...(next.tips_seen as string[]), ...update.tips]);
        break;
      case 'goals':
        next.goals = normalizeGoals(update.goals);
        break;
      case 'tip':
        next.tips_seen = normalizeTips([...(next.tips_seen as string[]), update.tip]);
        break;
      case 'checklist':
        next.checklist_hidden = nextHiddenList(row?.checklist_hidden, update.workspaceId, update.hidden);
        break;
    }
    const { error } = await getServiceClient(config).from(TABLE).upsert(next, { onConflict: 'user_id' });
    if (error) {
      if (schemaMissing(error)) return res.status(409).json({ error: 'migration_required' });
      return res.status(500).json({ error: 'onboarding_save_failed' });
    }
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'onboarding_save_failed' });
  }
});
