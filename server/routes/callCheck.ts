/**
 * The call check: a page anyone with a link opens on their phone, which places
 * a synthetic call through our real LiveKit over one route at a time and says
 * whether sound and picture went both ways (deploy/iran-relay/README.md, "The
 * relay abroad"). It exists because nothing measured from a data centre says
 * what a mobile network does.
 *
 * No account: the link is signed by a Super Admin and lives 48 hours. A start
 * gives out what a call token does and no more: two short-lived tokens for a
 * throwaway room, and one relay's credentials for an hour.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { boundedArray } from '../lib/boundedZod.js';
import { platformSigningSecret } from '../lib/platformSecret.js';
import { recordAudit } from '../services/auditLog.js';
import { getServiceClient } from '../supabase.js';
import { getClientCountry } from '../utils/clientIp.js';
import { mintCloudflarePair } from '../services/calls/foreignRelay.js';
import { CLOUDFLARE_TURN_URLS, RELAY_ROUTES } from '../services/calls/foreignRelaySettings.js';
import { signedInTurn } from '../services/calls/participantToken.js';
import { resolveCallProvider } from '../services/calls/providerResolver.js';
import { getCallNetworkBundle, getForeignRelay } from '../services/calls/rtcResolver.js';

export const callCheckRouter = Router();

const LINK_TTL_MS = 48 * 3_600_000;
const CREDENTIAL_TTL_SECONDS = 3_600;
/** A route takes under a minute; its room is closed after this, whoever is in it. */
const ROOM_LIFE_MS = 3 * 60_000;
/** Per link and hour: about eight runs of the page. A link can be passed on to anyone. */
const PER_LINK_PER_HOUR = { start: 40, report: 10 } as const;
/** `direct` is no relay at all: what a phone gets on a good network, for comparison. */
const ROUTES = ['direct', ...RELAY_ROUTES] as const;

function signature(expires: string): Buffer {
  return createHmac('sha256', platformSigningSecret()).update(`call-check:${expires}`).digest().subarray(0, 18);
}

export function signCallCheck(): { token: string; expiresAt: string } {
  const at = Date.now() + LINK_TTL_MS;
  const expires = at.toString(36);
  return { token: `${expires}.${signature(expires).toString('base64url')}`, expiresAt: new Date(at).toISOString() };
}

export function callCheckLinkValid(token: unknown): boolean {
  if (typeof token !== 'string' || !platformSigningSecret()) return false;
  const [expires, sent, more] = token.split('.');
  if (!expires || !sent || more !== undefined) return false;
  const given = Buffer.from(sent, 'base64url');
  const wanted = signature(expires);
  return given.length === wanted.length && timingSafeEqual(given, wanted) && parseInt(expires, 36) > Date.now();
}

const used = new Map<string, number[]>();

export function resetCallCheckLimits(): void {
  used.clear();
}

/** Whether this link may do it once more this hour. Only signed links get here, so the map stays small. */
function withinLimit(link: string, what: keyof typeof PER_LINK_PER_HOUR): boolean {
  const since = Date.now() - 3_600_000;
  for (const [key, times] of used) if (times[times.length - 1] < since) used.delete(key);
  const key = `${what}:${link}`;
  const recent = (used.get(key) ?? []).filter((at) => at > since);
  if (recent.length >= PER_LINK_PER_HOUR[what]) return false;
  used.set(key, [...recent, Date.now()]);
  return true;
}

const linkOf = (req: Request) => (req.body as { t: string }).t;
const serverConfig = (req: Request) => (req as unknown as { serverConfig: ServerConfig }).serverConfig;

callCheckRouter.use((req: Request, res: Response, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!callCheckLinkValid((req.body as { t?: unknown } | undefined)?.t)) {
    return res.status(403).json({ error: 'link_expired' });
  }
  next();
});

/** The routes this deployment can try. */
callCheckRouter.post('/routes', async (req, res) => {
  const config = serverConfig(req);
  const { turn } = await getCallNetworkBundle(config);
  const abroad = await getForeignRelay(config);
  res.json({ routes: ROUTES.filter((r) => r === 'direct' || (r === 'own' ? turn.urls.length > 0 : abroad !== null)) });
});

callCheckRouter.post('/start', async (req, res) => {
  const parsed = z.object({ route: z.enum(ROUTES) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_route' });
  if (!withinLimit(linkOf(req), 'start')) return res.status(429).json({ error: 'too_many' });
  const { route } = parsed.data;
  const config = serverConfig(req);
  try {
    const network = await getCallNetworkBundle(config);
    const id = randomBytes(9).toString('base64url');
    let turn: { urls: readonly string[]; username: string | null; credential: string | null } = { urls: [], username: null, credential: null };
    if (route === 'own') {
      // One holder per link: the relay's port quota counts by it.
      const own = await signedInTurn(
        config,
        { ...network.turn, credential_ttl_seconds: CREDENTIAL_TTL_SECONDS },
        `call-check:${linkOf(req)}`,
      );
      turn = { urls: own.urls, username: own.username, credential: own.credential };
    } else if (route !== 'direct') {
      const abroad = await getForeignRelay(config);
      const pair = abroad && await mintCloudflarePair(abroad, { ttlSeconds: CREDENTIAL_TTL_SECONDS, pause: false });
      if (pair) turn = { urls: CLOUDFLARE_TURN_URLS[route], ...pair };
    }
    if (!network.ws_url || (route !== 'direct' && turn.urls.length === 0)) {
      return res.status(503).json({ error: 'route_unavailable' });
    }
    const provider = resolveCallProvider('livekit');
    const room = `call_check_${id}`;
    setTimeout(() => {
      void provider.closeRoom(config, room).catch(() => { /* it closes by itself once empty */ });
    }, ROOM_LIFE_MS).unref();
    const token = async (side: string) => (await provider.createParticipantToken(config, {
      callSessionId: `call-check-${id}`,
      providerRoomId: room,
      participantId: `${side}-${id}`,
      participantType: 'visitor',
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
      ttlSeconds: 600,
    })).token;
    res.json({
      id,
      ws_url: network.ws_url,
      tokens: [await token('a'), await token('b')],
      turn,
      ice_policy: route === 'direct' ? 'all' : 'relay',
    });
  } catch (err) {
    console.warn('[call-check] start failed:', err instanceof Error ? err.message : String(err));
    res.status(503).json({ error: 'route_unavailable' });
  }
});

const count = z.number().finite().min(0).max(1e12);
const reportSchema = z.object({
  network: z.enum(['mci', 'irancell', 'rightel', 'wifi', 'other']),
  results: boundedArray(z.object({
    route: z.enum(ROUTES),
    ok: z.boolean(),
    seconds: count,
    connect_ms: count.nullable(),
    longest_gap_ms: count,
    video_bytes: count,
    audio_bytes: count,
    reconnects: count,
    transport: z.string().max(40).nullable(),
    error: z.string().max(200).nullable(),
  }), ROUTES.length, 1),
});

/** What the page measured, into the audit log: no address, only the country Cloudflare saw. */
callCheckRouter.post('/report', async (req, res) => {
  const parsed = reportSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_report' });
  if (!withinLimit(linkOf(req), 'report')) return res.status(429).json({ error: 'too_many' });
  const config = serverConfig(req);
  await recordAudit(config, getServiceClient(config), {
    workspace_id: null,
    user_id: null,
    action: 'call_check.report',
    entity_type: 'call_check',
    entity_id: null,
    new_value: {
      ...parsed.data,
      country: getClientCountry(req),
      user_agent: String(req.headers['user-agent'] ?? '').slice(0, 200),
    },
  });
  res.json({ ok: true });
});
