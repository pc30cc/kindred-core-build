import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
import type { BusinessHoursConfig } from '@/types/models';
import type { Edition } from '../../shared/edition';
import { isPackLanguage, type TextDirection } from '../../shared/visitorLanguages';
import { DAY_KEYS, MAX_INTERVALS_PER_DAY, isValidTimeZone } from '../../shared/callbackSlots';
import { screenShareAbility } from '@/lib/screenShare';
import type { ScreenShareView } from '../../shared/callScreenShare';
/**
 * Call Center — workspace + admin client API.
 * All endpoints require a Supabase auth bearer token.
 */

const API_BASE = RESOLVED_API_BASE || '';

/** A failed request: the server's error code (or null), the HTTP status and the server's details when it gave any. */
export interface CallCenterApiError extends Error {
  code: string | null;
  status: number;
  /** e.g. `invalid_body`'s zod `flatten()` (`formErrors`, `fieldErrors`). */
  details?: unknown;
}

type ApiErrorBody = { error?: unknown; message?: unknown; details?: unknown; raw?: string } | null;

function apiError(message: string, code: unknown, status: number, details?: unknown): CallCenterApiError {
  return Object.assign(new Error(message), {
    code: typeof code === 'string' && code ? code : null,
    status,
    ...(details !== undefined ? { details } : {}),
  });
}

/** CC-2H Phase 7 — Friendly messages for known transient/infra errors. */
const FRIENDLY_API_ERRORS: Record<string, string> = {
  auth_provider_unreachable:
    'Authentication provider is temporarily unreachable. Please retry in a moment.',
};

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {credentials: 'include', 
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let body: ApiErrorBody = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
  if (!res.ok) {
    const code = String(body?.error || body?.message || `HTTP ${res.status}`);
    const friendly = FRIENDLY_API_ERRORS[String(body?.error || '')];
    throw Object.assign(apiError(friendly || code, body?.error, res.status, body?.details), { body });
  }
  return body as T;
}

export interface CallCenterWorkspaceSettings {
  id: string;
  workspace_id: string;
  enabled: boolean;
  public_key: string | null;
  allowed_domains: string[];
  widget_position: string;
  widget_theme: Record<string, unknown>;
  widget_template_id?: string;
  display_name: string | null;
  avatar_url: string | null;
  voice_enabled: boolean;
  video_enabled: boolean;
  callback_enabled: boolean;
  pre_call_form_enabled: boolean;
  pre_call_form_schema: unknown[];
  business_hours: Record<string, unknown>;
  offline_behavior: string;
  recording_enabled: boolean;
  recording_consent_required: boolean;
  operator_video_visible_to_visitor?: boolean;
  routing_mode: string;
  default_department_id: string | null;
  /** Visitors pick a department in the widget (with the platform's departments switch). */
  departments_enabled?: boolean;
  allow_visitor_department_choice?: boolean;
  created_at: string;
  updated_at: string;
  /** A visitor language id (shared/visitorLanguages.ts). */
  widget_default_locale?: string | null;
  widget_enabled_locales?: string[] | null;
  widget_custom_texts?: Record<string, Record<string, string>> | null;
  /*
   * Migration 277 (the 2026-10 call widget design). Present only when the
   * backend that answered and its database have them (a rolling deploy can
   * pair a new dashboard with either); see callWidgetDesignPatch.
   */
  /** The call button (shared/callLauncherStyles.ts); round_label when unknown. */
  launcher_style?: string;
  /** Visitors book a callback from slots of `business_hours` (off by default). */
  callback_slots_enabled?: boolean;
  /** Slot length in minutes (10–240). */
  callback_slot_minutes?: number;
  /** Open days offered, today included (1–14). */
  callback_days_ahead?: number;
  /** Callbacks per slot (1–100); null = unlimited. */
  callback_slot_capacity?: number | null;
}

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

/** The colour keys of `widget_theme` (server/services/callCenter/presentation.ts callWidgetThemeSchema). */
export const CALL_WIDGET_THEME_COLOURS = ['primary', 'accent', 'surface', 'text', 'muted', 'danger'] as const;

/**
 * The theme a save sends, in the only colour shape the server accepts
 * (`#rrggbb`): an emptied colour is left out (the widget's own default
 * again), `#rgb` is spelt out, and `invalid` names the first colour the
 * server would refuse (the whole save would fail on it).
 */
export function cleanCallWidgetTheme(theme: Record<string, unknown> | null | undefined): {
  theme: Record<string, unknown>;
  invalid: string | null;
} {
  const out: Record<string, unknown> = { ...(theme || {}) };
  let invalid: string | null = null;
  for (const key of CALL_WIDGET_THEME_COLOURS) {
    if (!hasOwn(out, key)) continue;
    const raw = typeof out[key] === 'string' ? (out[key] as string).trim() : '';
    if (!raw) { delete out[key]; continue; }
    const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(raw);
    const full = /^#?([0-9a-f]{6})$/i.exec(raw);
    if (short) out[key] = `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
    else if (full) out[key] = `#${full[1]}`.toLowerCase();
    else if (!invalid) invalid = key;
  }
  return { theme: out, invalid };
}

/**
 * The widget texts a save sends: each trimmed (the widget shows what is
 * stored), an empty one left out (the widget's own copy again), a language
 * with none left dropped.
 */
export function cleanCallWidgetTexts(
  texts: Record<string, Record<string, string>> | null | undefined,
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [locale, entries] of Object.entries(texts || {})) {
    const kept: Record<string, string> = {};
    for (const [key, value] of Object.entries(entries || {})) {
      const text = typeof value === 'string' ? value.trim() : '';
      if (text) kept[key] = text;
    }
    if (Object.keys(kept).length) out[locale] = kept;
  }
  return out;
}

// ── Call widget design settings (migration 277) ─────────────────────────────

/** The settings migration 277 adds (server/services/callCenter/settings.ts CALL_WIDGET_DESIGN_COLUMNS). */
export const CALL_WIDGET_DESIGN_KEYS = [
  'launcher_style',
  'callback_slots_enabled',
  'callback_slot_minutes',
  'callback_days_ahead',
  'callback_slot_capacity',
] as const;
export type CallWidgetDesignKey = (typeof CALL_WIDGET_DESIGN_KEYS)[number];


/**
 * The migration-277 settings a save sends: only those the loaded settings
 * have (a backend whose database lacks 277 returns none, and its PUT would
 * fail on them) and only those the admin changed (a backend from before the
 * design reads a database that already has 277 and returns the columns, but
 * its strict PUT refuses them: an untouched one must never be resent).
 */
export function callWidgetDesignPatch(
  loaded: object | null | undefined,
  draft: object | null | undefined,
): Partial<Pick<CallCenterWorkspaceSettings, CallWidgetDesignKey>> {
  const out: Record<string, unknown> = {};
  if (!loaded || !draft) return out;
  for (const key of CALL_WIDGET_DESIGN_KEYS) {
    if (!hasOwn(loaded, key) || !hasOwn(draft, key)) continue;
    const value = (draft as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (JSON.stringify(value) !== JSON.stringify((loaded as Record<string, unknown>)[key])) out[key] = value;
  }
  return out;
}

/**
 * The settings save failed because the server is not updated yet: its
 * database has no migration 277 (the backend answers 503
 * migration_pending), or the backend is still the one from before the design
 * (the dashboard and the backend deploy minutes apart) and its strict schema
 * refused a migration-277 key (400 invalid_body, "Unrecognized key(s) in
 * object: 'launcher_style'"). Either way: try again in a few minutes.
 */
export function isMigrationPendingError(error: unknown): boolean {
  const e = error as { status?: unknown; code?: unknown; details?: unknown } | null;
  if (!e || typeof e !== 'object') return false;
  if (e.status === 503 && e.code === 'migration_pending') return true;
  if (e.status !== 400 || e.code !== 'invalid_body') return false;
  const form = isPlainObject(e.details) ? e.details.formErrors : null;
  return Array.isArray(form) && form.some((m) => typeof m === 'string'
    && m.startsWith('Unrecognized key')
    && CALL_WIDGET_DESIGN_KEYS.some((key) => m.includes(`'${key}'`)));
}

// ── Callback hours (call_center_settings.business_hours) ────────────────────

const HHMM_STRICT = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_STRICT = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const MAX_HOURS_OVERRIDES = 60;
const MAX_OVERRIDE_LABEL = 120;

/** The caps of the strict hours shape, for the editor (so the page never builds hours the server refuses). */
export const CALLBACK_HOURS_LIMITS = {
  intervalsPerDay: MAX_INTERVALS_PER_DAY,
  overrides: MAX_HOURS_OVERRIDES,
  labelLength: MAX_OVERRIDE_LABEL,
} as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((k) => keys.includes(k));
}
function isStrictInterval(value: unknown): boolean {
  return isPlainObject(value) && onlyKeys(value, ['from', 'to'])
    && typeof value.from === 'string' && HHMM_STRICT.test(value.from)
    && typeof value.to === 'string' && HHMM_STRICT.test(value.to);
}
function isStrictDay(value: unknown): boolean {
  return Array.isArray(value) && value.length <= MAX_INTERVALS_PER_DAY && value.every(isStrictInterval);
}
function isStrictOverride(value: unknown): boolean {
  if (!isPlainObject(value) || !onlyKeys(value, ['date', 'closed', 'intervals', 'label'])) return false;
  if (typeof value.date !== 'string' || !DATE_STRICT.test(value.date)) return false;
  if (value.closed !== undefined && typeof value.closed !== 'boolean') return false;
  if (value.intervals !== undefined && !isStrictDay(value.intervals)) return false;
  return value.label === undefined || (typeof value.label === 'string' && value.label.length <= MAX_OVERRIDE_LABEL);
}

/**
 * Callback hours a save may store: `{}` (no hours) or the chat's business
 * hours shape, strictly: HH:mm times, at most six intervals a day, a time
 * zone the runtime knows, at most 60 dated overrides. The client side of the
 * server's callbackHoursSchema (server/services/callCenter/presentation.ts,
 * a test keeps them in agreement). A stored value that fails it is a legacy
 * one: shown read-only, never rewritten unless the admin replaces it.
 */
export function isCallbackHoursStrict(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (Object.keys(value).length === 0) return true;
  if (!onlyKeys(value, ['enabled', 'timezone', 'weekly', 'overrides'])) return false;
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false;
  if (value.timezone !== undefined && !(typeof value.timezone === 'string' && isValidTimeZone(value.timezone))) return false;
  const weekly = value.weekly;
  if (!isPlainObject(weekly) || !onlyKeys(weekly, DAY_KEYS)) return false;
  if (!DAY_KEYS.every((day) => weekly[day] === undefined || isStrictDay(weekly[day]))) return false;
  if (value.overrides === undefined) return true;
  return Array.isArray(value.overrides) && value.overrides.length <= MAX_HOURS_OVERRIDES && value.overrides.every(isStrictOverride);
}

/**
 * The schedule a workspace's callback hours start from: 09:00–17:00 on the
 * edition's working week (Iran: Saturday to Wednesday, in Tehran time;
 * International: Monday to Friday, in the admin's browser zone, else UTC).
 */
export function defaultCallbackHours(edition: Edition | null | undefined, browserZone: string | null | undefined): BusinessHoursConfig {
  const iran = edition !== 'international';
  const open: readonly string[] = iran ? ['sat', 'sun', 'mon', 'tue', 'wed'] : ['mon', 'tue', 'wed', 'thu', 'fri'];
  const weekly: BusinessHoursConfig['weekly'] = {};
  for (const day of DAY_KEYS) weekly[day] = open.includes(day) ? [{ from: '09:00', to: '17:00' }] : [];
  return {
    enabled: true,
    timezone: iran ? 'Asia/Tehran' : isValidTimeZone(browserZone) ? browserZone : 'UTC',
    weekly,
    overrides: [],
  };
}

// ── Callbacks: the reference code visitors see ──────────────────────────────

/** The reference code the call widget shows a visitor for a booked callback (screen 19): the id's first 8 characters, upper-cased. */
export function callbackReference(id: string): string {
  return String(id || '').slice(0, 8).toUpperCase();
}

/** Persian (۰–۹) and Arabic-Indic (٠–٩) digits as ASCII: a code or phone typed on a Persian keyboard. */
function asciiDigits(value: string): string {
  return value.replace(/[\u06F0-\u06F9\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) & 0xf));
}

/** A callback's own words for the search: name, subject, notes, e-mail, phone and its reference code. */
export function callbackMatchesSearch(c: CallbackRequest, query: string): boolean {
  const term = asciiDigits(String(query || '').trim().replace(/^#/, '').trim().toLowerCase());
  if (!term) return true;
  const meta = isPlainObject(c.metadata) ? c.metadata : {};
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return asciiDigits([text(meta.name), text(meta.subject), c.notes, c.contact_email, c.contact_phone, callbackReference(c.id)]
    .map((value) => text(value))
    .join(' ')
    .toLowerCase())
    .includes(term);
}

/**
 * The widget's languages as the bootstrap gives them (the server's
 * computeEffectiveCallCenterLocales, a test keeps them in agreement): the
 * workspace's languages the platform offers (all of the platform's while it
 * chose none; English when nothing is left), and its default when offered,
 * else the platform's, else the first. A visitor language pack only while it
 * is in `packs` (the settings answer's `pack_languages`); a workspace whose
 * languages were all packs taken back reads the platform's.
 */
export function effectiveCallWidgetLocales(
  platform: { widget_available_locales?: readonly string[] | null; widget_default_locale?: string | null } | null | undefined,
  workspace: { widget_enabled_locales?: readonly string[] | null; widget_default_locale?: string | null } | null | undefined,
  packs: readonly string[] = [],
): { default_locale: string; available: string[] } {
  const platformAvailable = (platform?.widget_available_locales || []).filter((l) => l && (!isPackLanguage(l) || packs.includes(l)));
  const wsEnabled = workspace?.widget_enabled_locales;
  const filtered = wsEnabled && wsEnabled.length > 0
    ? wsEnabled.filter((l) => platformAvailable.includes(l))
    : platformAvailable.slice();
  const available = filtered.length > 0 ? filtered
    : platformAvailable.length > 0 && wsEnabled?.some(isPackLanguage) ? platformAvailable.slice() : ['en'];
  const wsDefault = workspace?.widget_default_locale || null;
  const platDefault = platform?.widget_default_locale || 'en';
  const def = wsDefault && available.includes(wsDefault)
    ? wsDefault
    : available.includes(platDefault) ? platDefault : available[0];
  return { default_locale: def, available };
}

/** A visitor language pack the call widget may speak, beside English, Persian and Turkish (absent from an older backend). */
export interface CallPackLanguage {
  id: string;
  name: string;
  english: string;
  dir: TextDirection;
}

export interface CallCenterPlatformSettings {
  call_center_enabled: boolean;
  voice_calls_enabled: boolean;
  video_calls_enabled: boolean;
  callback_requests_enabled: boolean;
  call_recording_enabled: boolean;
  screen_share_enabled: boolean;
  call_transfer_enabled: boolean;
  departments_enabled: boolean;
  advanced_routing_enabled: boolean;
  max_concurrent_calls_per_workspace: number;
  max_queue_size_per_workspace: number;
  max_monthly_call_minutes_per_workspace: number;
  max_callback_requests_per_month: number;
  max_recording_storage_mb: number;
  disabled_message: Record<string, unknown>;
  callback_show_when_online: boolean;
  callback_min_seconds_between_requests: number;
  callback_max_per_ip_per_hour: number;
  callback_require_contact: boolean;
  callback_min_message_length: number;
  callback_honeypot_enabled: boolean;
  callback_min_form_seconds: number;
  ringback_enabled: boolean;
  ringback_mode: 'tone' | 'music' | 'off';
  ringback_music_path?: string | null;
  ringback_music_url: string | null;
  ringback_announcement_audio_path?: string | null;
  ringback_queue_audio_paths?: Record<string, string> | null;
  queue_show_position: boolean;
  queue_show_eta: boolean;
  queue_eta_seconds_per_position: number;
  queue_offer_callback_after_seconds: number;
  operator_new_call_sound_enabled: boolean;
  /** A visitor language id (shared/visitorLanguages.ts). */
  widget_default_locale: string;
  widget_available_locales: string[];
}

export interface CallCenterEffectiveCaps {
  call_center_enabled: boolean;
  workspace_call_center_visible: boolean;
  voice_enabled: boolean;
  video_enabled: boolean;
  callback_enabled: boolean;
  recording_enabled: boolean;
  max_concurrent_calls: number;
  max_monthly_call_minutes: number;
  max_queue_size: number;
}

export interface RecordingCapability {
  enabled_by_platform: boolean;
  enabled_by_plan: boolean;
  /** The Voice & Video recording switches (Super Admin's and Settings → Providers). Absent from an older backend. */
  enabled_by_channels?: boolean;
  enabled_by_workspace: boolean;
  consent_required: boolean;
  provider_supported: boolean;
  provider_configured: boolean;
  effective_enabled: boolean;
  reason?: string;
}

export interface CallCenterRecordingStatus {
  recording_enabled: boolean;
  recording_state: string;
  consent_given: boolean;
  consent_at: string | null;
  provider: string | null;
  recording_id_masked: string | null;
  has_artifact: boolean;
  playback_available: false;
  download_available: false;
  started_at: string | null;
  stopped_at: string | null;
  reason?: string;
  capability: {
    effective_enabled: boolean;
    consent_required: boolean;
    provider_supported: boolean;
    provider_configured: boolean;
    reason?: string;
  };
  last_error?: string | null;
}

export interface CallCenterRecordingStartResponse {
  ok: true;
  recording_state: 'recording' | 'pending';
  /** Null while a recording already on its way (`idempotent`) has no id yet. */
  recording_id_masked: string | null;
  has_artifact: boolean;
  provider: string;
  started_at: string;
  idempotent?: boolean;
}

export interface CallCenterRecordingStopResponse {
  ok: true;
  recording_state: 'finalizing' | 'available' | 'failed';
  recording_id_masked: string;
  has_artifact: true;
  stopped_at: string;
}

export interface CallCenterOverview {
  today_calls: number;
  waiting_calls: number;
  active_calls: number;
  missed_today: number;
  callbacks_pending: number;
  /** Today's answered calls, their share (%) and their average length (server/services/callCenter/callDay.ts). Null: nothing to count. */
  answered_today?: number | null;
  answer_rate?: number | null;
  avg_handle_seconds?: number | null;
  /** The month's call minutes are used up, and no new call is taken: their number. Absent from an older server. */
  minutes_used_up?: { limit: number } | null;
  provider: { provider: string; ready: boolean; error?: string };
  recording?: RecordingCapability;
}

export interface CallSession {
  id: string;
  workspace_id: string;
  state: string;
  call_type: string;
  visitor_name: string | null;
  visitor_email: string | null;
  visitor_phone: string | null;
  subject: string | null;
  page_url: string | null;
  page_title: string | null;
  /** The site the widget ran on (the request's Origin); `page_url` is linked only on it. */
  origin?: string | null;
  created_at: string;
  /** When the visitor was first in the call. Not on every projection. */
  connected_at?: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  end_reason: string | null;
  provider: string | null;
  provider_room_id: string | null;
  entry_source: string | null;
  /**
   * Present on every route that selects the row with `*` (queue join, call
   * detail, call list). Optional here because a few projections omit them.
   */
  visitor_session_id?: string | null;
  contact_id?: string | null;
  assigned_agent_id?: string | null;
  /** A call handed over: the operator who was on it, and stays until a colleague comes. */
  transfer_from_agent_id?: string | null;
  department_id?: string | null;
  recording_enabled?: boolean;
  recording_state?: string;
  metadata?: Record<string, unknown>;
  /** The latest visitor rating, attached by the call list (the detail returns it beside the call). */
  rating?: { rating: number; comment: string | null; created_at: string } | null;
}

export interface CallEvent {
  id: string;
  call_session_id: string;
  event_type: string;
  actor_type: string | null;
  actor_id: string | null;
  payload: unknown;
  created_at: string;
}

export interface QueueEntry {
  id: string;
  call_session_id: string;
  state: string;
  channel: string;
  priority: number;
  created_at: string;
  /** Set on a call in progress that was handed over: when it was first answered. */
  accepted_at?: string | null;
  /** When it was last routed: for a call handed over, when that was. */
  last_routing_at?: string | null;
  call_session?: CallSession;
}

/** Since when a row of the line waits for an operator: a call handed over waits for the colleague from then. */
export function waitingSince(entry: Pick<QueueEntry, 'created_at' | 'accepted_at' | 'last_routing_at'>): string {
  return (entry.accepted_at && entry.last_routing_at) || entry.created_at;
}

export interface CallbackRequest {
  id: string;
  workspace_id: string;
  status: string;
  channel: string;
  /** Canonical visitor session behind this callback (Geo/IP unification). */
  visitor_session_id?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  notes?: string | null;
  metadata?: Record<string, unknown> | null;
  scheduled_for?: string | null;
  requested_at?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
  handled_by?: string | null;
  created_at: string;
}

export interface CallCenterCapabilities {
  platform_enabled: boolean;
  workspace_enabled: boolean;
  workspace_call_center_visible: boolean;
  platform_callback_enabled: boolean;
  /** This member may answer calls and be available for them (absent from an older backend). */
  viewer_may_operate?: boolean;
  /** Their Decline ends a waiting call for the whole team; without it a call is only put away on their own desk. */
  viewer_may_decline_for_all?: boolean;
  settings_exists: boolean;
  effective: CallCenterEffectiveCaps;
  recording?: RecordingCapability;
}

// ── Departments / presence / routing types ───────────────────────
export type CallCenterRoutingMode = 'broadcast' | 'round_robin' | 'least_busy';
export type CallCenterPresenceStatus = 'available' | 'busy' | 'away' | 'offline';

export interface CallCenterDepartment {
  id: string;
  workspace_id: string;
  name: string;
  slug: string;
  description: string | null;
  color: string | null;
  icon: string | null;
  enabled: boolean;
  sort_order: number;
  routing_mode: CallCenterRoutingMode;
  fallback_department_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  agent_count?: number;
}

export interface CallCenterDepartmentAgent {
  id: string;
  workspace_id: string;
  department_id: string;
  user_id: string;
  role: 'agent' | 'supervisor';
  priority: number;
  enabled: boolean;
  max_concurrent_calls: number | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface CallCenterAgentPresence {
  user_id: string;
  workspace_id: string;
  status: CallCenterPresenceStatus;
  status_message: string | null;
  active_call_count: number;
  last_seen_at: string | null;
  updated_at: string;
  /** Resolved server-side from `profiles` so operator surfaces can label agents. */
  full_name?: string | null;
  email?: string | null;
}

/** A wrap-up note an operator attached to a Call Center call. */
export interface CallCenterOperatorNote {
  id: string;
  note: string;
  author_id: string;
  author_name: string | null;
  created_at: string;
}

export interface CreateDepartmentPayload {
  name: string;
  slug?: string;
  description?: string | null;
  color?: string | null;
  icon?: string | null;
  enabled?: boolean;
  sort_order?: number;
  routing_mode?: CallCenterRoutingMode;
  fallback_department_id?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AddDepartmentAgentPayload {
  user_id: string;
  role?: 'agent' | 'supervisor';
  priority?: number;
  enabled?: boolean;
  max_concurrent_calls?: number | null;
  metadata?: Record<string, unknown>;
}

export interface TransferCallPayload {
  to_agent_id?: string | null;
  to_department_id?: string | null;
  reason?: string | null;
}

/** The call log's filters; the server applies them to every call, not to the page. */
export interface CallLogFilters {
  status?: string;
  type?: string;
  /** Text in the visitor's name, e-mail or phone. */
  search?: string;
  /** The other calls of this call's visitor. */
  sameVisitorAs?: string;
}

// ── Workspace API ────────────────────────────────────────────────
export const callCenterApi = {
  getCapabilities: (workspaceId: string) =>
    jsonFetch<CallCenterCapabilities>(
      `/api/call-center/capabilities?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  getSettings: (workspaceId: string) =>
    jsonFetch<{
      settings: CallCenterWorkspaceSettings; platform: CallCenterPlatformSettings; effective: CallCenterEffectiveCaps; recording?: RecordingCapability;
      /** The registered website the call widget runs on beside allowed_domains (absent from an older backend). */
      registered_domains?: string[];
      /** The call channels the plan includes; null when it could not be read (absent from an older backend). */
      plan_channels?: { voice: boolean; video: boolean; callback: boolean } | null;
      pack_languages?: CallPackLanguage[];
      /** The call widget speaks more languages on a plan with visitor languages; this one has none. */
      pack_languages_locked?: boolean;
    }>(
      `/api/call-center/settings?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  updateSettings: (workspaceId: string, patch: Partial<CallCenterWorkspaceSettings>) =>
    jsonFetch<{ settings: CallCenterWorkspaceSettings }>(
      `/api/call-center/settings?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'PUT', body: JSON.stringify(patch) },
    ),
  getOverview: (workspaceId: string) =>
    jsonFetch<CallCenterOverview>(`/api/call-center/overview?workspaceId=${encodeURIComponent(workspaceId)}`),
  listQueue: (workspaceId: string) =>
    // `handed_over`: calls in progress a colleague gave to this operator by name.
    // `still_on`: those this operator handed over, until a colleague takes them.
    jsonFetch<{ queue: QueueEntry[]; handed_over?: QueueEntry[]; still_on?: QueueEntry[] }>(`/api/call-center/queue?workspaceId=${encodeURIComponent(workspaceId)}`),
  listCalls: (workspaceId: string, filters?: CallLogFilters & { limit?: number; offset?: number }) => {
    const p = new URLSearchParams({ workspaceId });
    if (filters?.status) p.set('status', filters.status);
    if (filters?.type) p.set('type', filters.type);
    if (filters?.search) p.set('search', filters.search);
    if (filters?.sameVisitorAs) p.set('same_visitor_as', filters.sameVisitorAs);
    if (filters?.limit) p.set('limit', String(filters.limit));
    if (filters?.offset) p.set('offset', String(filters.offset));
    return jsonFetch<{ calls: CallSession[] }>(`/api/call-center/calls?${p}`);
  },
  getCall: (workspaceId: string, callId: string) =>
    jsonFetch<{
      call: CallSession;
      events: CallEvent[];
      rating: { rating: number; comment: string | null; created_at: string } | null;
      /** The server's time of the answer (absent from an older backend). */
      server_time?: string;
    }>(
      `/api/call-center/calls/${callId}?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  /** `onlyMine`: never a call that has gone to a colleague (`call_already_accepted`). */
  acceptCall: (workspaceId: string, callId: string, onlyMine = false) =>
    jsonFetch<{
      ok: boolean;
      provider: string;
      provider_room_id: string;
      token: string;
      expires_at: string;
      connect?: {
        supported: boolean;
        provider: string;
        server_url: string | null;
        room_id: string | null;
        identity: string | null;
        reason?: string;
        /** Only when a screen may be shown in this call (docs/visitor-widget/P7.md §5.3). */
        screen_share?: ScreenShareView;
      };
    }>(
      `/api/call-center/calls/${callId}/accept?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId, ...(onlyMine ? { takeover: false } : {}), screen_share: screenShareAbility() }) },
    ),
  /** `offered_since`: a call a colleague handed to this member, refused, is everyone's from then (its row's `last_routing_at`). */
  rejectCall: (workspaceId: string, callId: string) =>
    jsonFetch<{ ok: boolean; offered_since?: string }>(
      `/api/call-center/calls/${callId}/reject?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId }) },
    ),
  /** `onlyMine`: never a call that has gone to a colleague (`call_not_yours`). */
  endCall: (workspaceId: string, callId: string, onlyMine = false) =>
    jsonFetch<{ ok: boolean }>(
      `/api/call-center/calls/${callId}/end?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId, ...(onlyMine ? { takeover: false } : {}) }) },
    ),
  getCallbacks: (workspaceId: string, status?: string) => {
    const p = new URLSearchParams({ workspaceId });
    if (status) p.set('status', status);
    return jsonFetch<{ callbacks: CallbackRequest[] }>(`/api/call-center/callbacks?${p}`);
  },
  assignCallback: (workspaceId: string, id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/call-center/callbacks/${id}/assign?workspaceId=${encodeURIComponent(workspaceId)}`, {
      method: 'POST', body: JSON.stringify({ workspaceId }),
    }),
  completeCallback: (workspaceId: string, id: string, note?: string) =>
    jsonFetch<{ ok: boolean }>(`/api/call-center/callbacks/${id}/complete?workspaceId=${encodeURIComponent(workspaceId)}`, {
      method: 'POST', body: JSON.stringify({ workspaceId, note: note || undefined }),
    }),
  cancelCallback: (workspaceId: string, id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/call-center/callbacks/${id}/cancel?workspaceId=${encodeURIComponent(workspaceId)}`, {
      method: 'POST', body: JSON.stringify({ workspaceId }),
    }),
  getAgentStatus: (workspaceId: string) =>
    jsonFetch<{ agents: Array<{ user_id?: string; status?: string; [key: string]: unknown }> }>(`/api/call-center/agent-status?workspaceId=${encodeURIComponent(workspaceId)}`),
  updateAgentStatus: (workspaceId: string, status: string) =>
    jsonFetch<{ ok: boolean }>(`/api/call-center/agent-status?workspaceId=${encodeURIComponent(workspaceId)}`, {
      method: 'POST', body: JSON.stringify({ workspaceId, status }),
    }),
  startRecording: (workspaceId: string, callId: string, recordingType?: 'composite' | 'individual' | 'audio_only') =>
    jsonFetch<CallCenterRecordingStartResponse>(
      `/api/call-center/calls/${callId}/recording/start?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId, recording_type: recordingType }) },
    ),
  stopRecording: (workspaceId: string, callId: string) =>
    jsonFetch<CallCenterRecordingStopResponse>(
      `/api/call-center/calls/${callId}/recording/stop?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId }) },
    ),
  getRecordingStatus: (workspaceId: string, callId: string) =>
    jsonFetch<CallCenterRecordingStatus>(
      `/api/call-center/calls/${callId}/recording/status?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  /**
   * Operator-side recording visibility (read-only, workspace-scoped).
   * Returns playable artifact metadata only — no storage paths, provider
   * URLs, retention, or legal-hold fields. Super-admin-only retention
   * controls remain on the /api/admin/calls/* surface.
   */
  listCallRecordings: (workspaceId: string, callId: string) =>
    jsonFetch<{
      recordings: Array<{
        id: string;
        recording_type: string | null;
        duration_seconds: number | null;
        size_bytes: number | null;
        created_at: string;
        has_storage: boolean;
      }>;
    }>(
      `/api/call-center/calls/${encodeURIComponent(callId)}/recordings?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  /**
   * Workspace-wide recordings listing (read-only).
   * Returns every recording artifact for the workspace with a minimal call
   * snapshot for display. Storage paths / provider metadata are stripped
   * server-side. Retention and deletion remain super-admin only.
   */
  listWorkspaceRecordings: (
    workspaceId: string,
    opts?: { limit?: number; offset?: number },
  ) =>
    jsonFetch<{
      recordings: Array<{
        id: string;
        call_id: string;
        recording_type: string | null;
        duration_seconds: number | null;
        size_bytes: number | null;
        created_at: string;
        has_storage: boolean;
        call: {
          visitor_name: string | null;
          visitor_email: string | null;
          call_type: string | null;
          started_at: string | null;
          ended_at: string | null;
          duration_seconds: number | null;
        } | null;
      }>;
      limit: number;
      offset: number;
    }>(
      `/api/call-center/recordings?workspaceId=${encodeURIComponent(workspaceId)}` +
        (opts?.limit ? `&limit=${opts.limit}` : '') +
        (opts?.offset ? `&offset=${opts.offset}` : ''),
    ),
  mintCallRecordingPlaybackToken: (workspaceId: string, callId: string, recordingId: string) =>
    jsonFetch<{
      recording_id: string;
      url: string;
      token: string;
      disposition: 'inline';
      expires_at: string;
      ttl_seconds: number;
    }>(
      `/api/call-center/calls/${encodeURIComponent(callId)}/recordings/${encodeURIComponent(recordingId)}/playback-token?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId }) },
    ),
  /**
   * Operator-side download (read-only, workspace-scoped).
   * Mints a short-lived attachment-scoped playback token for a recording the
   * operator can already view. Reuses the same canonical streaming route as
   * inline playback; the token's embedded disposition claim is enforced
   * server-side, so this cannot be widened or downgraded client-side.
   */
  mintCallRecordingDownloadToken: (workspaceId: string, callId: string, recordingId: string) =>
    jsonFetch<{
      recording_id: string;
      url: string;
      token: string;
      disposition: 'attachment';
      expires_at: string;
      ttl_seconds: number;
    }>(
      `/api/call-center/calls/${encodeURIComponent(callId)}/recordings/${encodeURIComponent(recordingId)}/download-token?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId }) },
    ),
  /**
   * Operator-side bulk download orchestration (read-only, workspace-scoped).
   * Mints attachment-scoped tokens for up to ~25 recordings on a single
   * call in one request. Reuses the canonical streaming route — no archive
   * is generated server-side. Per-id results carry either a tokenized URL
   * or an `error` string so a single bad id never poisons the batch.
   */
  mintCallRecordingBulkDownloadTokens: (
    workspaceId: string,
    callId: string,
    recordingIds: string[],
  ) =>
    jsonFetch<{
      limit: number;
      count: number;
      results: Array<
        | {
            recording_id: string;
            url: string;
            token: string;
            disposition: 'attachment';
            expires_at: string;
            ttl_seconds: number;
          }
        | { recording_id: string; error: string }
      >;
    }>(
      `/api/call-center/calls/${encodeURIComponent(callId)}/recordings/bulk-download-tokens?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId, recording_ids: recordingIds }) },
    ),
  /**
   * Operator-side server-side ZIP archive export (read-only, workspace-scoped).
   *
   * Posts the selected recording ids and receives a single `application/zip`
   * response containing every recording the operator is allowed to access on
   * the given call, plus a `manifest.txt` summarising any per-id exclusions
   * (cross-workspace, cross-call, missing storage, download failures, or
   * the per-request size cap). Returns the raw ZIP `Blob`.
   *
   * Reuses the canonical operator gate and the canonical storage abstraction
   * — no raw provider URLs/credentials are ever exposed.
   */
  exportCallRecordingsArchive: async (
    workspaceId: string,
    callId: string,
    recordingIds: string[],
  ): Promise<{ blob: Blob; included: number; excluded: number; filename: string }> => {
    const res = await fetch(
      `${API_BASE}/api/call-center/calls/${encodeURIComponent(callId)}/recordings/archive?workspaceId=${encodeURIComponent(workspaceId)}`,
      {credentials: 'include', 
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ workspaceId, recording_ids: recordingIds }),
      },
    );
    if (!res.ok) {
      let body: ApiErrorBody = null;
      try { body = await res.json(); } catch { /* non-JSON */ }
      throw apiError(String(body?.error || `HTTP ${res.status}`), body?.error, res.status);
    }
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename="([^"]+)"/i.exec(cd);
    const filename = m?.[1] || `call-${callId.slice(0, 8)}-recordings.zip`;
    const included = Number(res.headers.get('x-archive-included') || '0');
    const excluded = Number(res.headers.get('x-archive-excluded') || '0');
    const blob = await res.blob();
    return { blob, included, excluded, filename };
  },
  /**
   * Operator-side workspace-scoped multi-call ZIP archive export (read-only).
   *
   * Sibling of `exportCallRecordingsArchive`. Accepts an explicit
   * `[{ call_id, recording_id }]` selection collected across multiple
   * calls the operator can already access in the same workspace. The
   * server independently re-validates each pair, silently excludes any
   * cross-workspace / cross-call rows via the manifest, and returns a
   * single ZIP grouped by call directory. Same canonical caps, same
   * canonical storage abstraction, same uniform not_found semantics.
   */
  exportWorkspaceRecordingsArchive: async (
    workspaceId: string,
    items: Array<{ call_id: string; recording_id: string }>,
  ): Promise<{ blob: Blob; included: number; excluded: number; calls: number; filename: string }> => {
    const res = await fetch(
      `${API_BASE}/api/call-center/workspaces/recordings/archive?workspaceId=${encodeURIComponent(workspaceId)}`,
      {credentials: 'include', 
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ workspaceId, items }),
      },
    );
    if (!res.ok) {
      let body: ApiErrorBody = null;
      try { body = await res.json(); } catch { /* non-JSON */ }
      throw apiError(String(body?.error || `HTTP ${res.status}`), body?.error, res.status);
    }
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename="([^"]+)"/i.exec(cd);
    const filename = m?.[1] || `workspace-${workspaceId.slice(0, 8)}-recordings.zip`;
    const included = Number(res.headers.get('x-archive-included') || '0');
    const excluded = Number(res.headers.get('x-archive-excluded') || '0');
    const calls = Number(res.headers.get('x-archive-calls') || '0');
    const blob = await res.blob();
    return { blob, included, excluded, calls, filename };
  },
  uploadAvatar: async (workspaceId: string, file: File) => {
    const buf = await file.arrayBuffer();
    let bin = ''; const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const data = btoa(bin);
    return jsonFetch<{ avatar_url: string }>(
      `/api/call-center/settings/avatar?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ workspaceId, fileName: file.name, contentType: file.type, data }) },
    );
  },
  removeAvatar: (workspaceId: string) =>
    jsonFetch<{ avatar_url: null }>(
      `/api/call-center/settings/avatar?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'DELETE' },
    ),

  // ── Departments ───────────────────────────────────────────────
  listDepartments: (workspaceId: string) =>
    jsonFetch<{ departments: CallCenterDepartment[] }>(
      `/api/call-center/departments?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  getDepartment: (workspaceId: string, departmentId: string) =>
    jsonFetch<{ department: CallCenterDepartment }>(
      `/api/call-center/departments/${departmentId}?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  createDepartment: (workspaceId: string, payload: CreateDepartmentPayload) =>
    jsonFetch<{ department: CallCenterDepartment }>(
      `/api/call-center/departments?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  updateDepartment: (workspaceId: string, departmentId: string, patch: Partial<CreateDepartmentPayload>) =>
    jsonFetch<{ department: CallCenterDepartment }>(
      `/api/call-center/departments/${departmentId}?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
  deleteDepartment: (workspaceId: string, departmentId: string) =>
    jsonFetch<{ ok: boolean }>(
      `/api/call-center/departments/${departmentId}?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'DELETE' },
    ),
  listDepartmentAgents: (workspaceId: string, departmentId: string) =>
    jsonFetch<{ agents: CallCenterDepartmentAgent[] }>(
      `/api/call-center/departments/${departmentId}/agents?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  addDepartmentAgent: (workspaceId: string, departmentId: string, payload: AddDepartmentAgentPayload) =>
    jsonFetch<{ agent: CallCenterDepartmentAgent }>(
      `/api/call-center/departments/${departmentId}/agents?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  updateDepartmentAgent: (
    workspaceId: string, departmentId: string, userId: string,
    patch: Partial<Omit<AddDepartmentAgentPayload, 'user_id'>>,
  ) =>
    jsonFetch<{ agent: CallCenterDepartmentAgent }>(
      `/api/call-center/departments/${departmentId}/agents/${userId}?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
  removeDepartmentAgent: (workspaceId: string, departmentId: string, userId: string) =>
    jsonFetch<{ ok: boolean }>(
      `/api/call-center/departments/${departmentId}/agents/${userId}?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'DELETE' },
    ),
  // ── Presence ──────────────────────────────────────────────────
  getAgentPresence: (workspaceId: string) =>
    jsonFetch<{ presence: CallCenterAgentPresence[] }>(
      `/api/call-center/agents/presence?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  updateMyPresence: (
    workspaceId: string,
    status: CallCenterPresenceStatus,
    statusMessage?: string | null,
  ) =>
    jsonFetch<{ presence: CallCenterAgentPresence }>(
      `/api/call-center/agents/me/presence?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'PUT', body: JSON.stringify({ status, status_message: statusMessage ?? null }) },
    ),
  // ── Assignment + transfer ─────────────────────────────────────
  assignCall: (workspaceId: string, callId: string, agentId: string | null, reason?: string) =>
    jsonFetch<{ ok: boolean; assigned_agent_id: string | null }>(
      `/api/call-center/calls/${callId}/assign?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ agent_id: agentId, reason }) },
    ),
  transferCall: (workspaceId: string, callId: string, payload: TransferCallPayload) =>
    jsonFetch<{ ok: boolean; assigned_agent_id: string | null; department_id: string | null }>(
      `/api/call-center/calls/${callId}/transfer?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  // ── Operator wrap-up notes ────────────────────────────────────
  listCallNotes: (workspaceId: string, callId: string) =>
    jsonFetch<{ notes: CallCenterOperatorNote[] }>(
      `/api/call-center/calls/${callId}/notes?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
  addCallNote: (workspaceId: string, callId: string, note: string) =>
    jsonFetch<{ ok: boolean; note: CallCenterOperatorNote; notes: CallCenterOperatorNote[] }>(
      `/api/call-center/calls/${callId}/notes?workspaceId=${encodeURIComponent(workspaceId)}`,
      { method: 'POST', body: JSON.stringify({ note }) },
    ),
};

// ── CC-2H — LiveKit diagnostics ────────────────────────────────────
export interface LiveKitDiagnostics {
  provider: 'livekit';
  configured: boolean;
  server_url_public: string | null;
  server_url_public_normalized: string | null;
  rtc_url_present: boolean;
  ws_url_present: boolean;
  api_key_present: boolean;
  api_secret_present: boolean;
  connect_info_supported: boolean;
  connect_info_reason: string | null;
  health: {
    twirp_create_room_ready: boolean | null;
    server_reachable: boolean | null;
    rtc_validate_status: number | null;
    rtc_v1_validate_status: number | null;
    websocket_origin_hint: string | null;
  };
  warnings: string[];
}

export const callCenterDiagnosticsApi = {
  getLiveKit: (workspaceId: string) =>
    jsonFetch<LiveKitDiagnostics>(
      `/api/call-center/diagnostics/livekit?workspaceId=${encodeURIComponent(workspaceId)}`,
    ),
};

// ── Super Admin API ──────────────────────────────────────────────
export const callCenterAdminApi = {
  getPlatform: () =>
    jsonFetch<{ settings: CallCenterPlatformSettings & { id?: string }; pack_languages?: CallPackLanguage[]; stats: { enabled_workspaces: number; active_calls: number; waiting_calls: number } }>(
      `/api/call-center/admin/platform`,
    ),
  updatePlatform: (patch: Partial<CallCenterPlatformSettings>) =>
    jsonFetch<{ settings: CallCenterPlatformSettings }>(`/api/call-center/admin/platform`, {
      method: 'PUT', body: JSON.stringify(patch),
    }),
  uploadRingbackAudio: async (input: { kind: 'music' | 'announcement' | 'queue'; file: File; queue_position?: number }) => {
    const buf = await input.file.arrayBuffer();
    let bin = ''; const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return jsonFetch<{ settings: CallCenterPlatformSettings; url: string; file_key: string }>(
      `/api/call-center/admin/platform/ringback-audio`,
      {
        method: 'POST',
        body: JSON.stringify({
          kind: input.kind,
          queue_position: input.queue_position,
          fileName: input.file.name,
          contentType: input.file.type || 'audio/mpeg',
          data: btoa(bin),
        }),
      },
    );
  },
  listWorkspaces: () =>
    jsonFetch<{ workspaces: Array<{ workspace_id: string; enabled: boolean; voice_enabled: boolean; video_enabled: boolean; callback_enabled: boolean; recording_enabled: boolean; public_key: string | null; updated_at: string; workspaces: { name: string; slug: string } | null }> }>(
      `/api/call-center/admin/workspaces`,
    ),
  invalidateCache: () =>
    jsonFetch<{ ok: boolean }>(`/api/call-center/admin/cache/invalidate`, { method: 'POST' }),
};