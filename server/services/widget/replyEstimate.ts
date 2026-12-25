/**
 * The estimated reply time a workspace may show its visitors
 * (`widget_settings.reply_time_estimate_enabled`, docs/visitor-widget/P1.md §5):
 * the figures of `widget_reply_estimate()` (migration 448, which holds the
 * rules), kept per workspace and hour. What may be said from them is
 * shared/replyEstimate.ts.
 *
 * GET /config answers with what is known (replyEstimateNow): the last figures
 * while one background read brings this hour's, up to a day old, since a pace
 * measured yesterday says more than "a few minutes" measured by nobody. Only
 * where nothing at all is known (a new process, the switch just turned on)
 * does it wait for the read, and never longer than FIRST_WAIT_MS. The function
 * reads up to 2,000 conversations, so reads are spread out by a small gate.
 */
import type { ServerConfig } from '../../config.js';
import { MemoCache, RateGate } from '../../lib/memoCache.js';
import { onInvalidate } from '../../lib/cacheBus.js';
import { canonicalWorkspaceId } from '../../lib/workspaceId.js';
import { getServiceClient } from '../../supabase.js';
import { getPlatformEditionOrNull } from '../platformRegion.js';
import type { BusinessHours } from '../../../shared/callbackSlots.js';
import {
  REPLY_ESTIMATE,
  openHourSlots,
  publicReplyEstimate,
  replyEstimateMinutes,
  replyEstimateTimeZone,
  type PublicReplyEstimate,
  type ReplyEstimateRow,
} from '../../../shared/replyEstimate.js';

const HOUR_MS = 3_600_000;
const TTL_MS = 30 * 60_000;
const FAILED_TTL_MS = 60_000;
const FIRST_WAIT_MS = 400;
const LAST_KNOWN_MS = 24 * HOUR_MS;
const MAX_WORKSPACES = 5_000;

/** The settings the figures depend on, with the plan applied (business hours off without `widget_business_hours`). */
export interface ReplyEstimateSettings {
  business_hours?: unknown;
}

/** `rows` null: the figures could not be read (or a database from before migration 448). */
interface Figures { rows: ReplyEstimateRow[] | null }

const cache = new MemoCache<Figures>({
  name: 'widget-reply-estimate',
  ttlMs: (v) => (v.rows ? TTL_MS : FAILED_TTL_MS),
  serveStale: (v) => v.rows !== null,
  keepPrevious: (previous, next) => previous.rows !== null && next.rows === null,
  maxStaleMs: HOUR_MS,
  retryAfterMs: FAILED_TTL_MS,
  max: () => MAX_WORKSPACES,
});

/** Each workspace's last figures, whatever their hour. */
const lastKnown = new Map<string, { at: number; rows: ReplyEstimateRow[] }>();
function keepLast(id: string, rows: ReplyEstimateRow[]): void {
  lastKnown.delete(id);
  lastKnown.set(id, { at: Date.now(), rows });
  if (lastKnown.size > MAX_WORKSPACES) lastKnown.delete(lastKnown.keys().next().value as string);
}

// An hour begins for every workspace at once: 5 reads together, then 2 a second.
const gate = new RateGate('widget-reply-estimate', () => 2, () => 5, 10_000);

const hourOf = (at: number) => Math.floor(at / HOUR_MS);
const keyOf = (workspaceId: string, hour: number) => `${workspaceId}:${hour}`;

function rowsOf(data: unknown): ReplyEstimateRow[] {
  return (Array.isArray(data) ? data : []).map((r: Record<string, unknown>) => ({
    department_id: typeof r.department_id === 'string' && r.department_id ? r.department_id : null,
    comparable: r.comparable === true,
    sample: Number(r.sample) || 0,
    answered: Number(r.answered) || 0,
    median_seconds: typeof r.median_seconds === 'number' ? r.median_seconds : null,
  }));
}

async function load(config: ServerConfig, workspaceId: string, settings: ReplyEstimateSettings, now: Date): Promise<Figures> {
  try {
    await gate.acquire();
    const hours = (settings.business_hours ?? null) as BusinessHours | null;
    const fallback = (await getPlatformEditionOrNull(config)) === 'international' ? 'UTC' : 'Asia/Tehran';
    const { data, error } = await getServiceClient(config).rpc('widget_reply_estimate', {
      p_workspace_id: workspaceId,
      p_timezone: replyEstimateTimeZone(hours, fallback),
      p_now: now.toISOString(),
      p_open_hours: openHourSlots(hours),
    });
    if (error) throw new Error(error.message);
    const rows = rowsOf(data);
    keepLast(workspaceId, rows);
    return { rows };
  } catch (err) {
    console.warn('[widget-reply-estimate] not read:', err instanceof Error ? err.message : err);
    return { rows: null };
  }
}

/** For GET /config: what is known now, or null (the header says when it waits, and how long). */
export async function replyEstimateNow(
  config: ServerConfig, workspaceId: string, settings: ReplyEstimateSettings, now: Date = new Date(),
): Promise<PublicReplyEstimate | null> {
  const id = canonicalWorkspaceId(workspaceId);
  if (!id) return null;
  const key = keyOf(id, hourOf(now.getTime()));
  const read = cache.get(key, () => load(config, id, settings, now));
  read.catch(() => undefined);
  let known = cache.peek(key);
  if (!known?.rows) {
    const last = lastKnown.get(id);
    if (last && Date.now() - last.at < LAST_KNOWN_MS) return publicReplyEstimate(last.rows);
    // (A read that failed a moment ago is not waited for again.)
    if (!known) known = await firstRead(read);
  }
  return known?.rows ? publicReplyEstimate(known.rows) : null;
}

function firstRead(read: Promise<Figures>): Promise<Figures | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), FIRST_WAIT_MS);
    timer.unref?.();
    read.then(resolve, () => resolve(undefined)).finally(() => clearTimeout(timer));
  });
}

/** The figures themselves, for the panel: waits. Null when they cannot be read. */
export async function readReplyEstimate(
  config: ServerConfig, workspaceId: string, settings: ReplyEstimateSettings, now: Date = new Date(),
): Promise<{ rows: ReplyEstimateRow[] } | null> {
  const id = canonicalWorkspaceId(workspaceId);
  if (!id) return null;
  const { rows } = await cache.get(keyOf(id, hourOf(now.getTime())), () => load(config, id, settings, now));
  return rows ? { rows } : null;
}

export interface ReplyEstimateSummary {
  /** Conversations counted: of the comparable hours once they are enough, else of all hours. */
  sample: number;
  minSample: number;
  windowDays: number;
  minutes: number | null;
  reason: 'ok' | 'too_few' | 'too_slow' | 'unavailable';
}

/** What the panel says beside the switch: the whole workspace at this hour, by the visitors' own rule. */
export function replyEstimateSummary(read: { rows: readonly ReplyEstimateRow[] } | null): ReplyEstimateSummary {
  const base = { minSample: REPLY_ESTIMATE.minSample, windowDays: REPLY_ESTIMATE.windowDays };
  if (!read) return { sample: 0, ...base, minutes: null, reason: 'unavailable' };
  const whole = read.rows.filter((r) => r.department_id === null);
  const near = whole.find((r) => r.comparable);
  const row = near && near.sample >= REPLY_ESTIMATE.minSample ? near : whole.find((r) => !r.comparable);
  const sample = row?.sample ?? 0;
  if (!row || sample < REPLY_ESTIMATE.minSample) return { sample, ...base, minutes: null, reason: 'too_few' };
  const minutes = replyEstimateMinutes(row.median_seconds);
  return { sample, ...base, minutes, reason: minutes === null ? 'too_slow' : 'ok' };
}

// The opening hours may have changed with the settings: read again, the last
// known figures meanwhile. (A resync, which names nothing that changed, leaves
// them: they are an hour's at most.)
onInvalidate('widget', (workspaceId, { resync }) => {
  if (!workspaceId) {
    if (!resync) cache.clear();
    return;
  }
  const id = canonicalWorkspaceId(workspaceId);
  if (!id) return;
  cache.invalidate(keyOf(id, hourOf(Date.now())));
});

/** Test-only: forget every figure. */
export function __resetReplyEstimateForTests(): void {
  cache.clear();
  lastKnown.clear();
  gate.reset();
}
