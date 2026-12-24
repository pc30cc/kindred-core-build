/**
 * USER AVAILABILITY — per-operator presence schedule.
 *
 * Auth: first-party session cookie (server/lib/workspaceAuth.ts).
 * Storage: row-per-(user, workspace) — workspace_id NULL = global default.
 * Computes a live snapshot (online/offline/away) on every GET so the UI
 * can show "You are currently seen as: …" without reimplementing logic.
 *
 * Design notes:
 *   - This is the OPERATOR's own availability, not the workspace-wide
 *     widget business hours (those live in `widget_settings.business_hours`
 *     and are resolved by `server/services/widget/availability.ts`).
 *   - We never block: missing row returns sensible defaults so the page
 *     always renders.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { listWorkspacePresence } from '../services/widget/operatorPresence.js';
import { hiddenMembersFor } from '../services/teamVisibility.js';
import {
  computeCustomerAvailability,
  type CustomerAvailabilityReason,
} from '../services/widget/customerAvailability.js';
import { requireUser as requireSessionUser, authorizeWorkspaceAccessFor } from '../lib/workspaceAuth.js';
import { getPlatformEditionOrNull } from '../services/platformRegion.js';
import { editionDefaultTimeZone, type Edition } from '../../shared/edition.js';
import { isMissingColumnError } from '../lib/missingColumn.js';

export const availabilityRouter = Router();

/** What this router reads off a request (set by the server and by requireUser below). */
type AvailabilityRequest = Request & { serverConfig: ServerConfig; authUser: { id: string } };

function ctx(req: Request): { config: ServerConfig; user: { id: string } } {
  const r = req as AvailabilityRequest;
  return { config: r.serverConfig, user: r.authUser };
}

function errorMessage(err: unknown): string | undefined {
  return err instanceof Error ? err.message : undefined;
}

async function requireUser(req: Request, res: Response, next: NextFunction) {
  const userId = await requireSessionUser(req, res);
  if (!userId) return;
  (req as AvailabilityRequest).authUser = { id: userId };
  next();
}

availabilityRouter.use(requireUser);

const DEFAULT_WEEKLY = {
  mon: { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] },
  tue: { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] },
  wed: { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] },
  thu: { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] },
  fri: { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] },
  sat: { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] },
  sun: { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] },
};

/**
 * Default timezone per UI locale in the Iranian edition: Persian operators
 * default to Tehran, Turkish to Istanbul; everyone else falls back to UTC.
 */
const LOCALE_TIMEZONES: Record<string, string> = {
  fa: 'Asia/Tehran',
  tr: 'Europe/Istanbul',
  en: 'UTC',
};

/** A valid IANA zone name, or null. */
function validTimeZone(tz: unknown): string | null {
  if (typeof tz !== 'string' || !tz.trim() || tz.length > 64) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/**
 * The zone of an operator who never saved one. Iranian edition (or an
 * unknown edition): by UI locale, and the edition's own zone for a client
 * that names no locale (the phone apps). International: the browser's zone
 * when the client sent it, else UTC — Persian never means Tehran there.
 */
export function defaultTimezone(locale?: unknown, edition: Edition | null = 'iran', browserTz?: unknown): string {
  const key = typeof locale === 'string' ? locale.trim().slice(0, 2).toLowerCase() : '';
  if (edition !== 'international') return key ? LOCALE_TIMEZONES[key] || 'UTC' : editionDefaultTimeZone('iran');
  return validTimeZone(browserTz) || 'UTC';
}

const DEFAULTS = {
  force_offline: false,
  available_when_using_app: true,
  manual_away: false,
  schedule_enabled: false,
  timezone: 'UTC',
  weekly_schedule: DEFAULT_WEEKLY,
};

/** The banner's reason codes (the macOS app reads outside_schedule / day_disabled). */
const LIVE_STATUS_REASON: Record<CustomerAvailabilityReason, string> = {
  manual_offline: 'force_offline',
  manual_invisible: 'unavailable_when_using_app',
  manual_away: 'manual_away',
  always_available: 'available_when_using_app',
  no_prefs: 'available_when_using_app',
  within_schedule: 'within_schedule',
  outside_schedule: 'outside_schedule',
  day_disabled: 'day_disabled',
};

/**
 * Live status from prefs, returned with GET and PATCH so the UI shows the
 * "You are currently seen as: …" banner. It is the customer-facing resolver
 * itself (computeCustomerAvailability: what the widget and routing read), so
 * the banner never says something visitors do not see (R-07: it used to
 * follow the schedule while "Show me as available" was off, which the widget
 * reads as invisible whatever the schedule says).
 */
export function computeLiveStatus(
  prefs: typeof DEFAULTS,
  now: Date = new Date(),
): { state: 'online' | 'offline'; reason: string } {
  const { availability, reason } = computeCustomerAvailability(prefs, now);
  return {
    state: availability === 'available' ? 'online' : 'offline',
    reason: LIVE_STATUS_REASON[reason] || reason,
  };
}

/** A stored `user_availability_prefs` row (or nothing yet). */
interface AvailabilityRow {
  force_offline?: boolean | null;
  available_when_using_app?: boolean | null;
  manual_away?: boolean | null;
  schedule_enabled?: boolean | null;
  timezone?: unknown;
  weekly_schedule?: unknown;
}

function mergeWithDefaults(row: AvailabilityRow | null | undefined, locale?: unknown, edition: Edition | null = 'iran', browserTz?: unknown) {
  const weekly = (row?.weekly_schedule && typeof row.weekly_schedule === 'object')
    ? { ...DEFAULT_WEEKLY, ...(row.weekly_schedule as Partial<typeof DEFAULT_WEEKLY>) }
    : DEFAULT_WEEKLY;
  return {
    force_offline: !!row?.force_offline,
    available_when_using_app: row?.available_when_using_app ?? true,
    manual_away: row?.manual_away === true,
    schedule_enabled: !!row?.schedule_enabled,
    timezone: typeof row?.timezone === 'string' && row.timezone
      ? (row.timezone as string)
      : defaultTimezone(locale, edition, browserTz),
    weekly_schedule: weekly,
  };
}

// ── GET /api/availability ─────────────────────────────────────────
availabilityRouter.get('/', async (req, res) => {
  try {
    const { config, user } = ctx(req);
    const sb = getServiceClient(config);

    const { data, error } = await sb
      .from('user_availability_prefs')
      .select('*')
      .eq('user_id', user.id)
      .is('workspace_id', null)
      .maybeSingle();

    if (error) return res.status(500).json({ error: error.message });
    // Only an operator with no saved zone needs the edition.
    const edition = data?.timezone ? 'iran' : await getPlatformEditionOrNull(config);
    const prefs = mergeWithDefaults(data, req.query?.locale, edition, req.query?.tz);
    const status = computeLiveStatus(prefs);
    return res.json({ prefs, status });
  } catch (err: unknown) {
    return res.status(500).json({ error: errorMessage(err) || 'Failed to load availability' });
  }
});

// ── PATCH /api/availability ───────────────────────────────────────
const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;

const intervalSchema = z.object({
  from: z.string().regex(TIME_RE),
  to: z.string().regex(TIME_RE),
});

/**
 * An interval of a day that is on ends after it starts, as in the
 * workspace's chat hours (widgetSettings.ts): one that does not never
 * matches, so the operator would be off all day without knowing. A day that
 * is off applies to nothing, so turning it off is never refused.
 */
const daySchema = z.object({
  enabled: z.boolean(),
  intervals: boundedArray(intervalSchema, 8),
}).superRefine((day, ctx) => {
  if (!day.enabled) return;
  const minutes = (time: string) => {
    const [h, m] = time.split(':').map(Number);
    return h * 60 + m;
  };
  day.intervals.forEach((it, i) => {
    if (minutes(it.to) <= minutes(it.from)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['intervals', i], message: 'interval_end_before_start' });
    }
  });
});

const weeklySchema = z.object({
  mon: daySchema, tue: daySchema, wed: daySchema, thu: daySchema,
  fri: daySchema, sat: daySchema, sun: daySchema,
}).partial();

const updateSchema = z.object({
  force_offline: z.boolean().optional(),
  available_when_using_app: z.boolean().optional(),
  /** "Away from desk" (migration 282): no new chats, keeps the ones they hold. */
  manual_away: z.boolean().optional(),
  schedule_enabled: z.boolean().optional(),
  timezone: z.string().min(1).max(60).optional(),
  weekly_schedule: weeklySchema.optional(),
});

/**
 * What a PATCH writes. A client that knows only force_offline (the desktop
 * and phone apps, the Availability page's "Appear offline") means Online or
 * Offline by it, so writing force_offline without manual_away also ends an
 * "Away from desk": otherwise their Online would leave them away, out of
 * routing, with nothing on their screen to say so.
 */
export function availabilityPatchOf(data: z.infer<typeof updateSchema>): Record<string, unknown> {
  const patch: Record<string, unknown> = { ...data };
  if (data.force_offline !== undefined && data.manual_away === undefined) patch.manual_away = false;
  return patch;
}

availabilityRouter.patch('/', async (req, res) => {
  try {
    const { config, user } = ctx(req);
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid input',
        details: parsed.error.flatten().fieldErrors,
      });
    }
    const sb = getServiceClient(config);

    const { data: existing, error: readError } = await sb
      .from('user_availability_prefs')
      .select('*')
      .eq('user_id', user.id)
      .is('workspace_id', null)
      .maybeSingle();
    if (readError) return res.status(500).json({ error: readError.message });

    // Merge weekly_schedule patches with the current row so a partial
    // PATCH (e.g. just toggling Tuesday) doesn't wipe other days.
    const patch = availabilityPatchOf(parsed.data);
    if (parsed.data.weekly_schedule) {
      const current = mergeWithDefaults(existing).weekly_schedule;
      patch.weekly_schedule = { ...current, ...parsed.data.weekly_schedule };
    }

    // What this operator sees for a zone they never picked (as GET answers).
    // The schedule is read in the stored zone, so a change that starts it, or
    // finds it on, or sets its hours, stores the one shown; until then a
    // status choice stores none, and the zone keeps following the operator's
    // language (migration 323).
    const edition = existing?.timezone ? 'iran' : await getPlatformEditionOrNull(config);
    const { locale, tz } = req.query;
    const scheduled = parsed.data.schedule_enabled ?? existing?.schedule_enabled;
    if (!existing?.timezone && !patch.timezone && (scheduled || parsed.data.weekly_schedule)) {
      patch.timezone = defaultTimezone(locale, edition, tz);
    }

    // A first row carries the week the page shows, never the column's default.
    const write = (values: Record<string, unknown>) => (existing?.id
      ? sb.from('user_availability_prefs').update(values).eq('id', existing.id).select('*').maybeSingle()
      : sb.from('user_availability_prefs')
        .insert({ user_id: user.id, workspace_id: null, weekly_schedule: DEFAULT_WEEKLY, ...values })
        .select('*').maybeSingle());
    let { data: row, error } = await write(patch);
    // Before migration 282 there is no manual_away: the rest of the change is
    // saved (Online / Appear offline), and the row returned says what is.
    if (error && 'manual_away' in patch && isMissingColumnError(error, ['manual_away'])) {
      const { manual_away: _away, ...rest } = patch;
      ({ data: row, error } = await write(rest));
    }
    // Two first saves at once: the second changes the row the first one made.
    if (error?.code === '23505') {
      ({ data: row, error } = await sb.from('user_availability_prefs').update(patch)
        .eq('user_id', user.id).is('workspace_id', null).select('*').maybeSingle());
    }
    if (error) return res.status(500).json({ error: error.message });

    // Every workspace whose widget shows this operator.
    publishCacheInvalidation([`user:${user.id}`]);
    const prefs = mergeWithDefaults(row, locale, edition, tz);
    const status = computeLiveStatus(prefs);
    return res.json({ prefs, status });
  } catch (err: unknown) {
    return res.status(500).json({ error: errorMessage(err) || 'Failed to update availability' });
  }
});

// ── GET /api/availability/team/:workspaceId ───────────────────────
// Live presence for every member of a workspace. Used by the inbox
// assignee dropdown and Team page so operators can see who's around.
// Auth: a member of the workspace who is neither suspended nor past the
// plan's seat limit (authorizeWorkspaceAccess); the service client does the
// computation.
availabilityRouter.get('/team/:workspaceId', async (req, res) => {
  try {
    const { config, user } = ctx(req);
    const workspaceId = req.params.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });

    if (!(await authorizeWorkspaceAccessFor(req, res, user.id, workspaceId))) return;

    // A member a pair hides from the viewer (services/teamVisibility.ts) is not listed.
    const [everyone, hidden] = await Promise.all([
      listWorkspacePresence(config, workspaceId),
      hiddenMembersFor(config, workspaceId, user.id),
    ]);
    const presence = everyone.filter((p) => !hidden.has(p.user_id));
    return res.json({ presence, fetched_at: new Date().toISOString() });
  } catch (err: unknown) {
    return res.status(500).json({ error: errorMessage(err) || 'Failed to load team presence' });
  }
});