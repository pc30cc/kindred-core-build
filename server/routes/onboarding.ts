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
 * person), and only the columns its action owns, guarded by the row's
 * `updated_at` (a save that raced another is read again and retried), so two
 * saves from two tabs never undo each other. A skip never replaces a
 * finished tour. The checklist's ticks are never stored: a GET reads them
 * from the workspace's own data (a visitor seen through the widget, a
 * connected messenger, a published article, the AI switched on, a colleague
 * invited), so they follow what really happened, and only while the
 * checklist can show (after the person's tour, not closed in the workspace).
 *
 * A member whose seat the plan has paused reads as no member (no run, no
 * checklist), and a Super Admin signed in as the person ("Login as user",
 * the `gs_impersonator` cookie) gets `impersonated: true`: the panel starts
 * no run by itself, and every PUT is answered without being saved, so
 * nothing the admin does becomes the person's own.
 *
 * The brand's switch is the platform feature flag `onboarding_guide` (Super
 * Admin → Feature flags); a missing flag reads as off. Before 309 the GET
 * answers `available: false` (the panel shows no guide and no menu entry)
 * and the PUT answers 409 migration_required.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { authorizeWorkspaceAccessFor, isSeatLocked, requireUser, serverConfigOf } from '../lib/workspaceAuth.js';
import { isRelationMissing } from '../services/billing/entitlementParse.js';
import { IMPERSONATOR_COOKIE_NAME, validateSessionToken } from '../services/auth/sessions.js';
import { isGlobalAdminOrThrow } from '../middleware/adminBypass.js';
import { BOT_PROVIDER_IDS } from '../../shared/channels/botProviders.js';
import {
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
  /** The write guard: every save changes it, and saves only where it is still the value read. */
  updated_at: string | null;
}

type RowRead = { status: 'ok'; row: StoredRow | null } | { status: 'missing' };

/** A save that keeps losing the race to other saves of the same person gives up after this many reads. */
const SAVE_ATTEMPTS = 4;

function schemaMissing(error: unknown): boolean {
  return isRelationMissing(error as { code?: string; message?: string; details?: string } | null, TABLE);
}

/**
 * A Super Admin is signed in as this person ("Login as user"): the browser
 * carries the admin's parked session (`gs_impersonator`), by the rule of the
 * session's own banner (auth.ts, resolveImpersonator): a live session of
 * another person, a platform admin. A cookie left over from a lapsed
 * impersonation (the admin signed in as themselves since) is not one. Read
 * only when the cookie is there; a lookup that fails (a read error
 * included: both lookups throw then) counts as one (nothing
 * saved, no run by itself).
 */
export async function isImpersonated(req: Request, config: ServerConfig, userId: string): Promise<boolean> {
  const raw = (req as Request & { cookies?: Record<string, unknown> }).cookies?.[IMPERSONATOR_COOKIE_NAME];
  if (typeof raw !== 'string' || raw.length === 0) return false;
  try {
    const parked = await validateSessionToken(config, raw);
    if (!parked || parked.userId === userId) return false;
    return await isGlobalAdminOrThrow(config, parked.userId);
  } catch {
    return true;
  }
}

/** The person's row; `missing` before 309. Any other failure throws. */
export async function readOnboardingRow(config: ServerConfig, userId: string): Promise<RowRead> {
  const { data, error } = await getServiceClient(config)
    .from(TABLE)
    .select('tour_outcome, tour_version, tour_finished_at, goals, tips_seen, checklist_hidden, updated_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    if (schemaMissing(error)) return { status: 'missing' };
    throw new Error(`user_onboarding read failed: ${error.message}`);
  }
  return { status: 'ok', row: (data as StoredRow | null) ?? null };
}

/**
 * The brand's switch: the platform flag, off when missing. A read that fails
 * throws (the GET answers 500 and the panel keeps what it has, reading
 * again), never "off", which would take the guide away until a reload.
 */
export async function onboardingEnabled(config: ServerConfig): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('feature_flags')
    .select('enabled')
    .is('workspace_id', null)
    .eq('key', ONBOARDING_FLAG_KEY)
    .limit(1);
  if (error) throw new Error(`feature_flags read failed: ${error.message}`);
  if (!Array.isArray(data) || data.length === 0) return false;
  return (data[0] as { enabled?: boolean | null }).enabled === true;
}

/**
 * The person's role in a workspace from their own membership row (a platform
 * admin is not a member by being one). A suspended member, or one whose seat
 * the plan has paused (the panel shows them its "seat paused" notice), has
 * none here: no run opens over that notice and no checklist shows. A read
 * that fails throws (500), never "no member".
 */
async function memberRole(config: ServerConfig, workspaceId: string, userId: string): Promise<string | null> {
  const { data, error } = await getServiceClient(config)
    .from('workspace_members')
    .select('role, suspended_at')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`workspace_members read failed: ${error.message}`);
  if (!data) return null;
  const row = data as { role?: string | null; suspended_at?: string | null };
  if (row.suspended_at) return null;
  if (typeof row.role !== 'string') return null;
  if (row.role !== 'owner' && (await isSeatLocked(config, workspaceId, userId))) return null;
  return row.role;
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

/** The checklist shows (and its ticks are worth reading) only after the person's tour, and not where they closed it. */
function checklistCanShow(outcome: TourOutcome | null, hidden: boolean): boolean {
  return !hidden && (outcome === 'completed' || outcome === 'skipped');
}

/**
 * The checklist's ticks, read live: each a probe for one row, through the
 * workspace's index. The conversations probe, for a widget that ran with
 * tracking off, runs only when no visitor session answered, and then reads
 * through the workspace's conversations until it finds one from a widget
 * (all of them when none is). A step whose read fails shows as not done.
 */
export async function checklistSteps(config: ServerConfig, workspaceId: string): Promise<Record<ChecklistStep, boolean>> {
  const sb = getServiceClient(config);
  const widget = async () =>
    // The widget ran on a site: a visitor session (written when tracking is
    // allowed) or else a conversation started from it.
    (await hasRows(sb.from('visitor_sessions').select('id').eq('workspace_id', workspaceId).limit(1))) ||
    hasRows(sb.from('conversations').select('id').eq('workspace_id', workspaceId).not('visitor_session_id', 'is', null).limit(1));
  const [widgetSeen, channel, article, ai, invitation, colleagues] = await Promise.all([
    widget(),
    // A messenger (Telegram, Bale, WhatsApp, Instagram, X), as the step says: not a mailbox.
    hasRows(
      sb
        .from('channel_integrations')
        .select('id')
        .eq('workspace_id', workspaceId)
        .in('provider', [...BOT_PROVIDER_IDS])
        .eq('status', 'connected')
        .limit(1),
    ),
    hasRows(sb.from('knowledge_base_articles').select('id').eq('workspace_id', workspaceId).eq('status', 'published').limit(1)),
    hasRows(sb.from('ai_agent_settings').select('id').eq('workspace_id', workspaceId).eq('enabled', true).limit(1)),
    hasRows(sb.from('workspace_invitations').select('id').eq('workspace_id', workspaceId).is('revoked_at', null).limit(1)),
    hasRows(sb.from('workspace_members').select('user_id').eq('workspace_id', workspaceId).limit(2), 2),
  ]);
  const steps = {
    widget: widgetSeen,
    channel,
    kb: article,
    ai,
    team: invitation || colleagues,
  } satisfies Record<ChecklistStep, boolean>;
  return steps;
}

function emptyView(available: boolean, enabled: boolean, impersonated = false): OnboardingView {
  return {
    available,
    enabled,
    impersonated,
    tour: { outcome: null, version: ONBOARDING_TOUR_VERSION, finishedAt: null },
    goals: [],
    tipsSeen: [],
    role: null,
    checklist: null,
  };
}

onboardingRouter.get('/', async (req: Request, res: Response) => {
  // Every answer is the person's own, and read again as it changes.
  res.setHeader('Cache-Control', 'no-store');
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
    const outcome = row?.tour_outcome ?? null;
    const view: OnboardingView = {
      ...emptyView(true, true, await isImpersonated(req, config, userId)),
      tour: {
        outcome,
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
        const hidden = (row?.checklist_hidden ?? []).includes(workspaceId);
        view.checklist = {
          hidden,
          // Not read (null) where it cannot show: the panel draws it only with ticks read.
          steps: checklistCanShow(outcome, hidden) ? await checklistSteps(config, workspaceId) : null,
        };
      }
    }
    return res.json(view);
  } catch {
    return res.status(500).json({ error: 'onboarding_unavailable' });
  }
});

const goalsSchema = boundedArray(z.enum(ONBOARDING_GOALS), ONBOARDING_GOALS.length);

const updateSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('tour'),
    outcome: z.enum(['completed', 'skipped']),
    goals: goalsSchema.optional(),
    tips: boundedArray(z.enum(ONBOARDING_TIPS), ONBOARDING_TIPS.length).optional(),
  }),
  z.object({ action: z.literal('goals'), goals: goalsSchema }),
  z.object({ action: z.literal('tip'), tip: z.enum(ONBOARDING_TIPS) }),
  z.object({ action: z.literal('checklist'), workspaceId: z.string().regex(UUID_RE), hidden: z.boolean() }),
]);

/**
 * The columns one save changes (null: nothing to change, nothing written).
 * Each action owns its columns; the lists it adds to (tips, closed
 * checklists) are merged with what was read, and a skip arriving after the
 * tour was finished (a second tab's first-sign-in run put off, a replay
 * skipped) keeps it finished, with the goals the person chose then.
 */
export function onboardingPatch(update: z.infer<typeof updateSchema>, row: StoredRow | null, now: string): Record<string, unknown> | null {
  const tips = normalizeTips(row?.tips_seen);
  const withTips = (more: readonly string[] | undefined): Record<string, unknown> => {
    const merged = normalizeTips([...tips, ...(more ?? [])]);
    return merged.length > tips.length ? { tips_seen: merged } : {};
  };
  switch (update.action) {
    case 'tour': {
      if (update.outcome === 'skipped' && row?.tour_outcome === 'completed') {
        const patch = withTips(update.tips);
        return Object.keys(patch).length > 0 ? patch : null;
      }
      return {
        tour_outcome: update.outcome,
        tour_version: ONBOARDING_TOUR_VERSION,
        tour_finished_at: now,
        ...(update.goals ? { goals: normalizeGoals(update.goals) } : {}),
        ...withTips(update.tips),
      };
    }
    case 'goals': {
      const goals = normalizeGoals(update.goals);
      const stored = normalizeGoals(row?.goals);
      const same = goals.length === stored.length && goals.every((g, i) => g === stored[i]);
      return same ? null : { goals };
    }
    case 'tip': {
      const patch = withTips([update.tip]);
      return Object.keys(patch).length > 0 ? patch : null;
    }
    case 'checklist': {
      const current = row?.checklist_hidden ?? [];
      const next = nextHiddenList(current, update.workspaceId, update.hidden);
      const same = next.length === current.length && next.every((id, i) => id === current[i]);
      return same ? null : { checklist_hidden: next };
    }
  }
}

/** A guard value later than the one read, even within the same millisecond. */
function nextStamp(previous: string | null | undefined, now: number): string {
  const before = previous ? Date.parse(previous) : Number.NaN;
  return new Date(Number.isFinite(before) ? Math.max(now, before + 1) : now).toISOString();
}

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
  // A Super Admin signed in as the person: their clicks are not the person's choices.
  if (await isImpersonated(req, config, userId)) return res.json({ ok: true, saved: false });

  try {
    const sb = getServiceClient(config);
    // The row exists from here on (309 gave one to every account it found;
    // later accounts get theirs on their first save), with its defaults.
    const created = await sb.from(TABLE).upsert({ user_id: userId }, { onConflict: 'user_id', ignoreDuplicates: true });
    if (created.error) {
      if (schemaMissing(created.error)) return res.status(409).json({ error: 'migration_required' });
      return res.status(500).json({ error: 'onboarding_save_failed' });
    }
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const read = await readOnboardingRow(config, userId);
      if (read.status === 'missing') return res.status(409).json({ error: 'migration_required' });
      const row = read.row;
      if (!row?.updated_at) return res.status(500).json({ error: 'onboarding_save_failed' });
      const now = Date.now();
      const patch = onboardingPatch(update, row, new Date(now).toISOString());
      if (!patch) return res.json({ ok: true, saved: true });
      // Only where nobody saved since the read; else read again.
      const { data, error } = await sb
        .from(TABLE)
        .update({ ...patch, updated_at: nextStamp(row.updated_at, now) })
        .eq('user_id', userId)
        .eq('updated_at', row.updated_at)
        .select('user_id');
      if (error) {
        if (schemaMissing(error)) return res.status(409).json({ error: 'migration_required' });
        return res.status(500).json({ error: 'onboarding_save_failed' });
      }
      if (Array.isArray(data) && data.length > 0) return res.json({ ok: true, saved: true });
    }
    return res.status(503).json({ error: 'onboarding_busy' });
  } catch {
    return res.status(500).json({ error: 'onboarding_save_failed' });
  }
});
