/**
 * Calls from the chat, and showing a screen in a call (docs/visitor-widget/
 * P7.md): what the server, the two widgets and the operator's panel say to
 * each other about them.
 *
 * One person of a call shows their screen at a time. Who that is stands in
 * `call_sessions.screen_share` (migration 466); everything else is worked out
 * from the call's row and from who is in the room. A call that is recorded, or
 * about to be, shares nothing, and one that shares is not recorded: a
 * recording takes the whole room, a shown screen included.
 *
 * Nothing here ever holds a user id, a name or an address: a participant is
 * the opaque identity the room already knows.
 *
 * Pure: no I/O, no Node or browser API.
 */
import { CALL_SCREEN_SHARE_KEY, WIDGET_CALL_ACTIONS_KEY } from './visitorWidgetPlanKeys.js';

// ─── What is switched on ──────────────────────────────────────────────────

/** Before migration 466: a save of either switch answers 409 with it. */
export const CALLS_MIGRATION_REQUIRED = { error: 'calls_migration_required' } as const;

/** Each part's column of widget_settings (migration 466) and its plan key. */
export const CALL_SWITCHES = {
  /** Voice, video and callback offered inside the chat; the call center's own server decides which of them there are. */
  actions: { column: 'call_actions_enabled', planKey: WIDGET_CALL_ACTIONS_KEY },
  /** Showing a screen in a live call, of the chat and of the call center. */
  share: { column: 'call_screen_share_enabled', planKey: CALL_SCREEN_SHARE_KEY },
} as const;
export type CallPart = keyof typeof CALL_SWITCHES;
export type CallParts = Readonly<Record<CallPart, boolean>>;
export const CALL_PARTS_OFF: CallParts = { actions: false, share: false };

/** What of it is on: the plan gives it AND the workspace turned it on; sharing also needs the Super Admin's own switch. */
export function callParts(
  features: Readonly<Record<string, boolean>> | null | undefined,
  settings: Readonly<Record<string, unknown>> | null | undefined,
  platformShares: boolean,
): CallParts {
  const on = (part: CallPart) => features?.[CALL_SWITCHES[part].planKey] === true && settings?.[CALL_SWITCHES[part].column] === true;
  return { actions: on('actions'), share: platformShares === true && on('share') };
}

// ─── Limits ───────────────────────────────────────────────────────────────

export const SCREEN_SHARE_LIMITS = {
  /** A right to show that brought no picture within this is given up: its holder crashed, or closed the picker late. */
  publishWithinMs: 30_000,
  /** How long after an answer a recording that starts by itself may still come. */
  autoRecordGraceMs: 30_000,
  /** How long a client waits for its new right to reach it before it gives up. */
  permissionWaitMs: 8_000,
  /** While a screen is shown, its holder asks the server this often whether it still may. */
  checkEveryMs: 30_000,
  /** An operator asks to see the visitor's screen at most this often, and the question stays this long. */
  askEveryMs: 10_000,
  askShownMs: 60_000,
  /** What a screen is sent as: sharp before smooth. */
  maxFps: 15,
  maxBitrate: 1_500_000,
} as const;

// ─── The call's row ───────────────────────────────────────────────────────

/** Who shows: the visitor, or the workspace's side. */
export type ShareSide = 'visitor' | 'operator';

/** `call_sessions.screen_share`. Server only: no route answers it. */
export interface StoredScreenShare {
  v: 1;
  /** This claim's own id: a late answer of an earlier one changes nothing. */
  id: string;
  side: ShareSide;
  /** The holder's identity in the room, and the connection they claimed it on: another tab is another connection. */
  identity: string;
  sid: string;
  /** `granted`: may show now. `live`: the room has the picture. */
  state: 'granted' | 'live';
  /** ISO time of the claim. */
  at: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const short = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The stored share, checked again. Null for none, and for one this build cannot read (which is still one: see hasScreenShare). */
export function readScreenShare(value: unknown): StoredScreenShare | null {
  const s = record(value);
  if (!s || s.v !== 1 || typeof s.id !== 'string' || !UUID.test(s.id)) return null;
  if ((s.side !== 'visitor' && s.side !== 'operator') || (s.state !== 'granted' && s.state !== 'live')) return null;
  if (!short(s.identity, 200) || !short(s.sid, 100) || typeof s.at !== 'string' || !Number.isFinite(Date.parse(s.at))) return null;
  return { v: 1, id: s.id, side: s.side, identity: s.identity, sid: s.sid, state: s.state, at: s.at };
}

/** Whether the row says that somebody shows, readable or not: a recording starts only when it says nothing. */
export const hasScreenShare = (value: unknown): boolean => value !== null && value !== undefined;

/** The recording states in which a call may share: nothing is recorded, and nothing is being saved. */
export const RECORDING_ALLOWS_SHARE = ['disabled', 'failed', 'available'] as const;
export const recordingBlocksShare = (state: unknown): boolean => !(RECORDING_ALLOWS_SHARE as readonly unknown[]).includes(state);

// ─── Who is in the room ───────────────────────────────────────────────────

/** One connection of the room, as the media server tells it. */
export interface RoomMember {
  identity: string;
  sid: string;
  attributes: Readonly<Record<string, string>>;
  /** Whether it has a screen in the room now. */
  showsScreen: boolean;
}
/** Who is in the call's room, and whether a recorder is there too: it takes a shown screen along, whatever the call's row says. */
export interface CallRoom {
  people: RoomMember[];
  recorded: boolean;
}

/**
 * What a client can do, said when it asks for its token and written on the
 * token by the server, so that the room itself tells it: an app that draws
 * every picture as the other person's camera says nothing, and no screen is
 * shown while it is in the call.
 */
export const SHARE_ATTRIBUTES = { view: 'share_view', start: 'share_start' } as const;
export interface ShareAbility {
  /** It draws a shown screen as a screen. */
  view: true;
  /** Its browser can show one (getDisplayMedia). */
  start: boolean;
}

/** `screen_share` of a token request; null when the client does not know sharing. */
export function readShareAbility(value: unknown): ShareAbility | null {
  const asked = record(value);
  return asked?.view === true ? { view: true, start: asked.start === true } : null;
}

export const shareAttributes = (ability: ShareAbility): Record<string, string> => ({
  [SHARE_ATTRIBUTES.view]: '1',
  ...(ability.start ? { [SHARE_ATTRIBUTES.start]: '1' } : {}),
});

type Attributes = Readonly<Record<string, string>> | null | undefined;
export const canViewShare = (attributes: Attributes): boolean => attributes?.[SHARE_ATTRIBUTES.view] === '1';
export const canStartShare = (attributes: Attributes): boolean => attributes?.[SHARE_ATTRIBUTES.start] === '1';

// ─── What a client is told ────────────────────────────────────────────────

/** Why nobody can start now, in the order it is judged. Each is an error code and the key of its words too. */
export const SCREEN_SHARE_BLOCKS = ['call_not_active', 'call_recording', 'screen_share_busy', 'nobody_there', 'viewer_cannot_show'] as const;
export type ScreenShareBlock = (typeof SCREEN_SHARE_BLOCKS)[number];

export interface ScreenShareView {
  /** Whose screen the call shows. */
  holder: ShareSide | null;
  /** Whether that is the one who asks. */
  mine: boolean;
  /** Why they could not start now; null when they could, or already do. */
  blocked: ScreenShareBlock | null;
}

/** The share as one participant sees it. `others`: who else is in the room, when that was asked. */
export function screenShareView(input: {
  live: boolean;
  recording: boolean;
  share: Pick<StoredScreenShare, 'side' | 'identity'> | null;
  me: string | null;
  others?: ReadonlyArray<Pick<RoomMember, 'attributes'>>;
}): ScreenShareView {
  const { live, recording, share, me, others } = input;
  const holder = live && share ? share.side : null;
  const mine = holder !== null && me !== null && share!.identity === me;
  let blocked: ScreenShareBlock | null = null;
  if (!live) blocked = 'call_not_active';
  else if (recording) blocked = 'call_recording';
  else if (holder && !mine) blocked = 'screen_share_busy';
  else if (others && !others.length) blocked = 'nobody_there';
  else if (others && !others.every((other) => canViewShare(other.attributes))) blocked = 'viewer_cannot_show';
  return { holder, mine, blocked };
}

/**
 * Whether a stored share is over although nobody said so: its connection has
 * left the room, or it never brought a picture. `room` is the whole room.
 */
export function isShareStale(share: StoredScreenShare, room: readonly RoomMember[], now: number): boolean {
  const holder = room.find((member) => member.identity === share.identity && member.sid === share.sid);
  return !holder || (!holder.showsScreen && now - Date.parse(share.at) > SCREEN_SHARE_LIMITS.publishWithinMs);
}

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every answer of the share routes that is no 200, and its status. */
export const SCREEN_SHARE_REFUSALS = {
  plan_forbidden: 403,
  screen_share_disabled: 403,
  not_in_call: 409,
  call_not_active: 409,
  call_recording: 409,
  screen_share_busy: 409,
  nobody_there: 409,
  viewer_cannot_show: 409,
  provider_error: 502,
  entitlements_unavailable: 503,
} as const satisfies Record<ScreenShareBlock, 409> & Record<string, number>;
export type ScreenShareRefusal = keyof typeof SCREEN_SHARE_REFUSALS;

/** `code` beside `error`: a 403 without one makes the chat widget renew its session and ask again. */
export function screenShareRefusal(error: ScreenShareRefusal): { status: number; body: Record<string, unknown> } {
  return {
    status: SCREEN_SHARE_REFUSALS[error],
    body: {
      error,
      code: error,
      ...(error === 'plan_forbidden' ? { capability: CALL_SCREEN_SHARE_KEY, upgrade_required: true } : {}),
      ...(error === 'entitlements_unavailable' ? { retryable: true } : {}),
    },
  };
}

/** A recording asked for while a screen is shown: the other half of the same rule. */
export const SCREEN_SHARE_ACTIVE = 'screen_share_active';

/** Why a share ended, for the call's history. A client says one of the first list. */
export const SHARE_CLIENT_STOPS = ['stopped', 'source_ended', 'interrupted', 'failed'] as const;
export const SHARE_SERVER_STOPS = ['left', 'handed_over', 'viewer', 'recording', 'switched_off', 'stale'] as const;
export type ShareClientStop = (typeof SHARE_CLIENT_STOPS)[number];
export type ShareStop = ShareClientStop | (typeof SHARE_SERVER_STOPS)[number];

// ─── What participants say to each other ──────────────────────────────────

/** The room's data topic. `ask`: an operator would like to see the visitor's screen. `no`: not now. Neither starts anything. */
export const SHARE_TOPIC = 'screen_share';
export type ShareMessage = 'ask' | 'no';

export const shareMessage = (t: ShareMessage): string => JSON.stringify({ v: 1, t });

export function readShareMessage(text: unknown): ShareMessage | null {
  if (typeof text !== 'string' || text.length > 200) return null;
  try {
    const said = record(JSON.parse(text));
    return said?.v === 1 && (said.t === 'ask' || said.t === 'no') ? said.t : null;
  } catch {
    return null;
  }
}
