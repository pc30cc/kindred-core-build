import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
/**
 * User availability API — self-hosted Express endpoint.
 * Always sends a fresh Supabase JWT to avoid stale tokens.
 */

const API_BASE = RESOLVED_API_BASE;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  const res = await fetch(`${API_BASE}${path}`, {credentials: 'include', ...init, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error || `Request failed: ${res.status}`);
  return body as T;
}

export interface AvailabilityInterval {
  from: string; // HH:mm
  to: string;
}

export interface AvailabilityDay {
  enabled: boolean;
  intervals: AvailabilityInterval[];
}

export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export type WeeklySchedule = Record<DayKey, AvailabilityDay>;

export interface AvailabilityPrefs {
  force_offline: boolean;
  available_when_using_app: boolean;
  /** "Away from desk", chosen in the account menu (absent from older servers). */
  manual_away?: boolean;
  schedule_enabled: boolean;
  timezone: string;
  weekly_schedule: WeeklySchedule;
}

export interface LiveStatus {
  state: 'online' | 'offline';
  reason: string;
}

export interface AvailabilityResponse {
  prefs: AvailabilityPrefs;
  status: LiveStatus;
}

/**
 * `locale` and the browser's zone let the server pick a sensible default
 * timezone for operators who have never saved one: in the Iranian edition by
 * locale (fa → Asia/Tehran, tr → Europe/Istanbul, else UTC); in the
 * International edition the browser's zone, else UTC. A save sends them too:
 * the change that starts the schedule stores the zone the page showed.
 */
function zoneQuery(locale?: string): string {
  const params = new URLSearchParams();
  if (locale) params.set('locale', locale);
  let tz = '';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    tz = '';
  }
  if (locale && tz) params.set('tz', tz);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function fetchAvailability(locale?: string) {
  return request<AvailabilityResponse>(`/api/availability${zoneQuery(locale)}`);
}

/** A keepalive request (a week of hours, far below the browsers' 64 KiB): one sent as the tab closes still arrives. */
export function updateAvailability(updates: Partial<AvailabilityPrefs>, locale?: string) {
  return request<AvailabilityResponse>(`/api/availability${zoneQuery(locale)}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
    keepalive: true,
  });
}

// ── Team presence ───────────────────────────────────────────────

/** LEGACY: "connected AND customer-available". Kept for old consumers. */
export type OperatorState = 'online' | 'offline';

/** Internal, teammate-facing presence. Never shown to visitors. */
export type OperatorPresenceState = 'active' | 'away' | 'disconnected' | 'offline';

/** What visitors see — manual status + personal schedule only. */
export type CustomerAvailability = 'available' | 'unavailable';

export interface OperatorPresence {
  user_id: string;
  state: OperatorState;
  presence_state?: OperatorPresenceState;
  customer_availability?: CustomerAvailability;
  manual?: 'online' | 'offline' | 'invisible';
  connected?: boolean;
  reason: string;
  full_name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
  /** Last heartbeat seen for this operator (null when never/stale). */
  last_seen_at?: string | null;
}

export interface TeamPresenceResponse {
  presence: OperatorPresence[];
  fetched_at: string;
}

export function fetchTeamPresence(workspaceId: string) {
  return request<TeamPresenceResponse>(`/api/availability/team/${workspaceId}`);
}