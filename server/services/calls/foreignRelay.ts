/**
 * Which relay a caller in the relay's countries is handed, and Cloudflare's
 * credentials for it (deploy/iran-relay/README.md, "The relay abroad").
 *
 * Installed apps take one list of TURN URLs with one username and password,
 * freeze it for the call and never ask again, so the choice is made here, per
 * token, and a caller whose call did not work gets the next route when they
 * call again. What a caller's last call did is kept in this process only: a
 * restart forgets it, and the first route is tried again.
 */
import net from 'node:net';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { isTerminalCallState } from './callStateGuards.js';
import {
  CLOUDFLARE_TURN_URLS,
  type CloudflareRoute,
  type ForeignRelay,
  type RelayRoute,
} from './foreignRelaySettings.js';

const CLOUDFLARE_API = 'https://rtc.live.cloudflare.com/v1/turn/keys';
/** A token waits this long for Cloudflare, then goes out with another route. */
const MINT_TIMEOUT_MS = 2_000;
/** After a refusal or a timeout nothing is asked for this long. */
const MINT_PAUSE_MS = 60_000;
/**
 * Cloudflare cuts a relayed call when its credentials expire, and the apps
 * cannot renew them: they outlast any call, and are revoked when it ends.
 */
const CREDENTIAL_TTL_SECONDS = 24 * 3600;
/** One caller's new pairs per hour; past it they get our own relay. */
const MINTS_PER_CALLER_PER_HOUR = 30;
const REVOKE_EVERY_MS = 60_000;

/** An answered call this short, dialled again this soon, is taken as one that did not work. */
const SHORT_CALL_MS = 45_000;
const REDIAL_WITHIN_MS = 3 * 60_000;
/** A call that ended sooner than this after its token was given up on, not failed. */
const TIME_TO_JOIN_MS = 12_000;
/** How long a route that failed a caller goes to the back of their list. */
const ROUTE_REST_MS = 30 * 60_000;
const OWN_CHECK_MS = 30_000;
const OWN_CONNECT_TIMEOUT_MS = 1_500;
const MAX_REMEMBERED = 5_000;

export interface RelayCaller {
  /** Who is calling, the same on their next call. */
  key: string;
  callId: string;
  memberId?: string | null;
}

export interface RelayCredentials {
  urls: string[];
  username: string;
  credential: string;
}

interface IssuedPair extends RelayCredentials {
  callId: string;
  keyId: string;
  token: string;
  issuedAt: number;
}

interface CallerMemory {
  callId: string;
  route: RelayRoute;
  /** When this call's first token was made. */
  at: number;
  /** Routes that failed this caller, and until when they wait. */
  resting: Map<RelayRoute, number>;
}

const callers = new Map<string, CallerMemory>();
/** By `<call>:<caller>:<route>`: a caller asking twice for one call gets the same pair. */
const pairs = new Map<string, IssuedPair>();
const mints = new Map<string, number[]>();
/** The key Cloudflare last refused, and until when it is left alone; a newly saved key is tried at once. */
let mintPause: { token: string; until: number } | null = null;
let ownCheck: { key: string; at: number; alive: Promise<boolean> } | null = null;
let revokeTimer: NodeJS.Timeout | null = null;

export function resetForeignRelayState(): void {
  callers.clear();
  pairs.clear();
  mints.clear();
  mintPause = null;
  ownCheck = null;
  if (revokeTimer) clearInterval(revokeTimer);
  revokeTimer = null;
}

function trim<V>(map: Map<string, V>): void {
  while (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value as string);
}

/**
 * One username and password from Cloudflare. Null when it refuses, is slow or
 * answers something else; then nothing is asked for a minute, so its outage
 * costs one token two seconds and not every one. The key is never logged.
 * `pause: false` is the call check: what it runs into must not touch calls.
 */
export async function mintCloudflarePair(
  relay: ForeignRelay,
  { ttlSeconds = CREDENTIAL_TTL_SECONDS, pause = true }: { ttlSeconds?: number; pause?: boolean } = {},
): Promise<{ username: string; credential: string } | null> {
  if (pause && mintPause?.token === relay.api_token && Date.now() < mintPause.until) return null;
  try {
    const res = await fetch(`${CLOUDFLARE_API}/${encodeURIComponent(relay.key_id)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${relay.api_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: ttlSeconds }),
      signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json() as { iceServers?: unknown };
    const servers = [body?.iceServers].flat() as Array<{ username?: unknown; credential?: unknown } | undefined>;
    const pair = servers.find((s) => typeof s?.username === 'string' && s.username && typeof s?.credential === 'string' && s.credential);
    if (!pair) throw new Error('no credentials in the answer');
    return { username: pair.username as string, credential: pair.credential as string };
  } catch (err) {
    if (pause) mintPause = { token: relay.api_token, until: Date.now() + MINT_PAUSE_MS };
    console.warn('[calls] Cloudflare TURN gave no credentials:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function revokePair(pair: Pick<IssuedPair, 'keyId' | 'token' | 'username'>): Promise<boolean> {
  try {
    const res = await fetch(
      `${CLOUDFLARE_API}/${encodeURIComponent(pair.keyId)}/credentials/${encodeURIComponent(pair.username)}/revoke`,
      { method: 'POST', headers: { Authorization: `Bearer ${pair.token}` }, signal: AbortSignal.timeout(5_000) },
    );
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

/**
 * Takes back the pairs of calls that are over: Cloudflare relays to any
 * address, at our cost, for as long as a pair is valid. Whatever ended the
 * call, its row says so, so this reads the rows instead of hooking each end.
 */
export async function revokeEndedPairs(config: ServerConfig): Promise<number> {
  for (const [key, pair] of pairs) {
    if (Date.now() - pair.issuedAt > CREDENTIAL_TTL_SECONDS * 1000) pairs.delete(key);
  }
  const ids = [...new Set([...pairs.values()].map((p) => p.callId))].slice(0, 200);
  if (ids.length === 0) return 0;
  const { data, error } = await getServiceClient(config).from('call_sessions').select('id, state').in('id', ids);
  if (error) return 0;
  const over = new Set(((data ?? []) as Array<{ id: string; state: string }>)
    .filter((row) => isTerminalCallState(row.state)).map((row) => row.id));
  let revoked = 0;
  for (const [key, pair] of [...pairs]) {
    if (!over.has(pair.callId)) continue;
    if (await revokePair(pair)) {
      pairs.delete(key);
      revoked += 1;
    }
  }
  return revoked;
}

function startRevoking(config: ServerConfig): void {
  if (revokeTimer) return;
  revokeTimer = setInterval(() => {
    void revokeEndedPairs(config).catch(() => { /* the next minute tries again */ });
  }, REVOKE_EVERY_MS);
  revokeTimer.unref?.();
}

function mayMint(callerKey: string): boolean {
  const recent = (mints.get(callerKey) ?? []).filter((at) => Date.now() - at < 3_600_000);
  if (recent.length >= MINTS_PER_CALLER_PER_HOUR) return false;
  mints.set(callerKey, [...recent, Date.now()]);
  trim(mints);
  return true;
}

async function cloudflareCredentials(
  config: ServerConfig,
  relay: ForeignRelay,
  route: CloudflareRoute,
  caller: RelayCaller,
): Promise<RelayCredentials | null> {
  const key = `${caller.callId}:${caller.key}:${route}`;
  const held = pairs.get(key);
  if (held && held.keyId === relay.key_id && Date.now() - held.issuedAt < (CREDENTIAL_TTL_SECONDS * 1000) / 2) {
    return { urls: held.urls, username: held.username, credential: held.credential };
  }
  if (!mayMint(caller.key)) return null;
  const minted = await mintCloudflarePair(relay);
  if (!minted) return null;
  const urls = [...CLOUDFLARE_TURN_URLS[route]];
  pairs.set(key, { ...minted, urls, callId: caller.callId, keyId: relay.key_id, token: relay.api_token, issuedAt: Date.now() });
  trim(pairs);
  startRevoking(config);
  return { urls, ...minted };
}

function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(OWN_CONNECT_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * Whether our own relay answers from here, over TCP, at most every 30 s. From
 * abroad is the right side to ask from: a relay in Iran that cannot be reached
 * from LiveKit's country cannot reach LiveKit either. A relay with no TCP
 * address cannot be asked this way and counts as up.
 */
async function ownRelayAnswers(urls: readonly string[]): Promise<boolean> {
  const targets = urls.flatMap((url) => {
    const m = /^(turns?):(\[[^\]]+\]|[^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?$/i.exec(url);
    if (!m || (m[4] ?? (m[1].toLowerCase() === 'turns' ? 'tcp' : 'udp')).toLowerCase() !== 'tcp') return [];
    return [{ host: m[2].replace(/^\[|\]$/g, ''), port: Number(m[3] ?? (m[1].toLowerCase() === 'turns' ? 5349 : 3478)) }];
  });
  if (targets.length === 0) return true;
  const key = JSON.stringify(targets);
  if (!ownCheck || ownCheck.key !== key || Date.now() - ownCheck.at > OWN_CHECK_MS) {
    const once = async () => (await Promise.all(targets.map((t) => connects(t.host, t.port)))).some(Boolean);
    // Twice before it counts as down: one lost packet is no outage.
    ownCheck = { key, at: Date.now(), alive: once().then((ok) => ok || once()) };
  }
  return ownCheck.alive;
}

interface CallRow {
  id: string;
  context_id?: string | null;
  connected_at?: string | null;
  ended_at?: string | null;
  metadata?: { team_call?: { caller_user_id?: string; callee_user_id?: string } } | null;
}

/** The other side of a member's call, the same when they call again; null when it cannot be told. */
function otherSide(row: CallRow | undefined): string | null {
  const team = row?.metadata?.team_call;
  if (team) return [team.caller_user_id, team.callee_user_id].sort().join(' ');
  return row?.context_id ?? null;
}

/**
 * Whether the caller's last call says its route did not work. It does when it
 * ended within the last three minutes and either
 *   - they never got into its room, though they had time to (LiveKit reports a
 *     participant once their media path is up); or
 *   - it was answered, was over within 45 s and this is the same call again: a
 *     visitor calling back, or a member and the same person or conversation.
 *     An operator taking one short call after another is only working.
 */
async function lastCallFailed(config: ServerConfig, caller: RelayCaller, last: CallerMemory): Promise<boolean> {
  try {
    const sb = getServiceClient(config);
    const { data } = await sb.from('call_sessions')
      .select('id, context_id, connected_at, ended_at, metadata').in('id', [last.callId, caller.callId]);
    const rows = (data ?? []) as CallRow[];
    const row = rows.find((r) => r.id === last.callId);
    if (!row?.ended_at) return false;
    const ended = Date.parse(row.ended_at);
    if (Date.now() - ended > REDIAL_WITHIN_MS) return false;
    const answered = row.connected_at ? Date.parse(row.connected_at) : null;
    if (answered !== null && ended - answered < SHORT_CALL_MS) {
      const side = otherSide(row);
      if (!caller.memberId || (side !== null && side === otherSide(rows.find((r) => r.id === caller.callId)))) return true;
    }
    // A member's call nobody answered has no room to be missing from. A
    // visitor's `connected_at` is itself their arrival, so it cannot be asked for.
    if ((caller.memberId && answered === null) || ended - last.at < TIME_TO_JOIN_MS) return false;
    const joined = sb.from('call_participants').select('id').eq('call_session_id', last.callId).not('joined_at', 'is', null);
    const { data: found, error } = await (caller.memberId
      ? joined.eq('participant_id', caller.memberId)
      : joined.eq('participant_type', 'visitor')).limit(1);
    return !error && (found ?? []).length === 0;
  } catch {
    return false;
  }
}

export interface RelayPick {
  route: RelayRoute;
  /** Cloudflare's credentials; null for our own relay, whose are already made. */
  credentials: RelayCredentials | null;
}

/**
 * The route for this caller: the first in the Super Admin's order that is
 * usable and has not just failed them. The same call keeps its route. When
 * everything looks unusable the answer is `own`, which is what the call would
 * have had without any of this.
 */
export async function pickRelay(
  config: ServerConfig,
  relay: ForeignRelay,
  caller: RelayCaller,
  ownUrls: readonly string[],
): Promise<RelayPick> {
  const now = Date.now();
  const last = callers.get(caller.key);
  const resting = new Map([...(last?.resting ?? [])].filter(([, until]) => until > now));
  let order = [...relay.order];
  if (last && last.callId === caller.callId && order.includes(last.route)) {
    order = [last.route, ...order.filter((r) => r !== last.route)];
  } else {
    if (last && await lastCallFailed(config, caller, last)) resting.set(last.route, now + ROUTE_REST_MS);
    order = [...order.filter((r) => !resting.has(r)), ...order.filter((r) => resting.has(r))];
  }
  let pick: RelayPick = { route: 'own', credentials: null };
  for (const route of order) {
    if (route === 'own') {
      if (ownUrls.length === 0 || !(await ownRelayAnswers(ownUrls))) continue;
      pick = { route, credentials: null };
      break;
    }
    const credentials = await cloudflareCredentials(config, relay, route, caller);
    if (!credentials) continue;
    pick = { route, credentials };
    break;
  }
  callers.delete(caller.key);
  callers.set(caller.key, { callId: caller.callId, route: pick.route, at: last?.callId === caller.callId ? last.at : now, resting });
  trim(callers);
  console.info(`[calls] relay route ${pick.route} for call ${caller.callId.slice(0, 8)}`);
  return pick;
}
