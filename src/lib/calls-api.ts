import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
import { screenShareAbility } from '@/lib/screenShare';
import type { ScreenShareView, ShareClientStop } from '../../shared/callScreenShare';
/**
 * Phase 8B - Operator-side calls API client.
 *
 * Talks to the workspace-scoped /api/calls/* routes. Token endpoint
 * returns server-minted LiveKit JWT + dynamic TURN credentials. URLs
 * always come from the resolver - never hardcoded here.
 */
const API_BASE = RESOLVED_API_BASE || '';

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API_BASE + path, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    const err: Error & { code?: string; status?: number } = new Error(
      body?.error || body?.message || ('API ' + res.status),
    );
    err.code = body?.error;
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export type CallType = 'audio' | 'video' | 'screenshare' | 'meeting';
export type CallContextType = 'conversation' | 'internal' | 'verification';
export type CallState =
  | 'pending'
  | 'ringing'
  | 'connecting'
  | 'in_progress'
  | 'ended'
  | 'failed';

export interface CallSession {
  id: string;
  workspace_id: string;
  provider: string;
  call_type: CallType;
  context_type: CallContextType;
  context_id: string | null;
  state: CallState;
  provider_room_id: string | null;
  recording_enabled: boolean;
  recording_state: string;
  started_at: string | null;
  connected_at?: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
}

/** A `call_participants` row. */
export interface CallParticipant {
  id: string;
  call_session_id: string;
  participant_type: string;
  participant_id: string | null;
  provider_participant_id: string | null;
  joined_at: string | null;
  left_at: string | null;
  media_state: unknown;
  device_info: unknown;
  created_at: string;
}

/** The room as the media server sees it; null when it could not be asked. */
export interface CallRoomState {
  providerRoomId: string;
  active: boolean;
  participantCount: number;
  startedAt: string | null;
  metadata?: Record<string, unknown>;
}

export interface CallTokenResponse {
  token: string;
  expires_at: number;
  provider: string;
  rtc_url: string | null;
  ws_url: string | null;
  turn: {
    urls: string[];
    username: string | null;
    credential: string | null;
  };
  ice_policy: 'all' | 'relay';
  network: {
    rtc_url: string | null;
    ws_url: string | null;
    region: string | null;
    provider: string | null;
  };
  /** Only when a screen may be shown in this call; without it the call knows no sharing, to its end. */
  screen_share?: ScreenShareView;
}

/** What every route of a call's shared screen answers. */
interface ScreenShareAnswer { screen_share: ScreenShareView }

export interface CreateCallInput {
  workspace_id: string;
  call_type: CallType;
  /** A chat's call. One between members goes through /api/team-calls. */
  context_type: 'conversation';
  context_id: string;
  recording_enabled?: boolean;
}

export const callsApi = {
  create(input: CreateCallInput) {
    return jsonFetch<{ id: string; provider: string; provider_room_id: string; state: CallState }>(
      '/api/calls/create',
      { method: 'POST', body: JSON.stringify(input) },
    );
  },
  /**
   * Invite / ring a participant.
   *
   * Route-shape split: callers MUST pass `reason` explicitly. The known
   * operator UI add-participant flow is `'new'` and is plan-gated server
   * side. Recovery / re-ring / continuity callers pass `'reissue'` and
   * remain reachable even after a plan downgrade so in-flight sessions
   * are never stranded. When omitted, the server defaults to `'reissue'`
   * for legacy compatibility.
   */
  invite(
    callId: string,
    participant: {
      participant_type: 'visitor' | 'operator';
      participant_id?: string | null;
      reason?: 'new' | 'reissue';
    },
  ) {
    return jsonFetch<{ ok: true }>('/api/calls/' + callId + '/invite', {
      method: 'POST',
      body: JSON.stringify({ reason: 'new', ...participant }),
    });
  },
  hangup(callId: string) {
    return jsonFetch<{ ok: true }>('/api/calls/' + callId + '/hangup', { method: 'POST' });
  },
  /**
   * Pass A — Canonical end-call endpoint. Idempotent on the server side.
   * Returns the final ended summary (duration, ended_by, end_reason) so
   * the operator UI can render "Call ended · mm:ss" without polling.
   */
  end(
    callId: string,
    reason: 'operator_ended' | 'visitor_ended' | 'system_ended' | 'failed' = 'operator_ended',
  ) {
    return jsonFetch<{
      ok: true;
      call_session_id: string;
      conversation_id: string | null;
      workspace_id: string;
      state: 'ended';
      ended_at: string;
      ended_by: 'operator' | 'visitor' | 'system';
      end_reason: 'operator_ended' | 'visitor_ended' | 'system_ended' | 'failed';
      duration_seconds: number;
      was_active: boolean;
    }>('/api/calls/' + callId + '/end', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
  accept(callId: string) {
    return jsonFetch<{ ok: true }>('/api/calls/' + callId + '/accept', { method: 'POST' });
  },
  reject(callId: string) {
    return jsonFetch<{ ok: true }>('/api/calls/' + callId + '/reject', { method: 'POST' });
  },
  token(callId: string, opts?: { display_name?: string; ttl_seconds?: number }) {
    return jsonFetch<CallTokenResponse>('/api/calls/' + callId + '/token', {
      method: 'POST',
      body: JSON.stringify({ ...opts, screen_share: screenShareAbility() }),
    });
  },
  /**
   * The screen shown in a call, of the chat's calls and of the call center's.
   * `sid` is this side's own connection to the room, the one it claimed with.
   */
  screenShare(callId: string) {
    return jsonFetch<ScreenShareAnswer>('/api/calls/' + callId + '/screen-share', { cache: 'no-store' });
  },
  claimScreenShare(callId: string, sid: string) {
    return jsonFetch<ScreenShareAnswer>('/api/calls/' + callId + '/screen-share', {
      method: 'POST',
      body: JSON.stringify({ sid }),
    });
  },
  /** Ends this side's own, or the visitor's. It outlives the page that sends it. */
  stopScreenShare(callId: string, sid: string, reason: ShareClientStop) {
    return jsonFetch<ScreenShareAnswer>('/api/calls/' + callId + '/screen-share/stop', {
      method: 'POST',
      keepalive: true,
      body: JSON.stringify({ sid, reason }),
    });
  },
  state(callId: string) {
    return jsonFetch<{ session: CallSession; participants: CallParticipant[]; provider_state: CallRoomState | null; server_time?: string }>(
      '/api/calls/' + callId + '/state',
    );
  },
  startRecording(callId: string) {
    // Asked again while a recording runs: `idempotent`, with its id once known.
    return jsonFetch<{ recording_id: string | null; status: string; idempotent?: boolean }>(
      '/api/calls/' + callId + '/recording/start',
      { method: 'POST' },
    );
  },
  stopRecording(callId: string, recordingId: string) {
    return jsonFetch<{ recording_id: string; status: string }>(
      '/api/calls/' + callId + '/recording/stop',
      { method: 'POST', body: JSON.stringify({ recording_id: recordingId }) },
    );
  },
};