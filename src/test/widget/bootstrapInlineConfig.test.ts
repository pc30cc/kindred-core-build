// @vitest-environment node
/**
 * POST /api/widget/bootstrap with `include_config`, sent as text/plain (the
 * loader's CORS-simple request), through the middleware chain server/index.ts
 * mounts for the widget: the JSON body parser (middleware/bodyParsers.ts),
 * cookies, widgetCorsMiddleware, the pre-auth and per-IP limiters, and the
 * real widgetRouter — over an in-memory database that counts every read.
 *
 *   - text/plain JSON is parsed on /api/widget/bootstrap (16 KB) and not on
 *     other widget paths (/track and /visitor-presence: widgetBodyToken.test.ts);
 *   - `config` is exactly the GET /config body (same JSON text), for both
 *     editions, AI on/off and smart rules on/off, under a fixed clock;
 *   - no `config` without the flag, or when GET /config would not be a 200;
 *   - disabled / not found / ORIGIN_DENIED / ORIGIN_REQUIRED / MISSING_WORKSPACE
 *     answer exactly as before, `protocol` (3) only on what the handler answers;
 *   - a second page view (bootstrap + GET /config) reads nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { STATUS_CODES } from 'node:http';
import { createFakeDb, allowAllRpc, widgetScenarioTables, WS, SHOP_ORIGIN, type FakeDb } from './widgetConfigFakeDb';
import { runtimeDictLocale } from '../../../server/services/widget/manifest.js';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-inline-config';
const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => holder.db.client.from(t),
    rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
  }),
}));
// A built manifest: every asset content-hashed.
vi.mock('../../../server/services/widget/manifest.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/widget/manifest.js')>();
  const hashed = (n: string) => n.replace(/\.(js|css)$/, (m) => `.abcdef12${m}`);
  return {
    ...real,
    getWidgetAssetName: (n: string) => hashed(n),
    // The runtime in the widget's language, as the build names it.
    getRuntimeAssetName: (locale: string) => hashed(`runtime-${locale}.js`),
    getOptionalWidgetAssetName: (n: string) => (n.includes('fonts') || n.includes('intl') ? hashed(n) : null),
    getLoaderVersion: () => 'lv123456789a',
  };
});
vi.mock('../../../server/services/email/index.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: vi.fn() }));

const { widgetRouter } = await import('../../../server/routes/widget.js');
const { jsonBodyParser } = await import('../../../server/middleware/bodyParsers.js');
const { widgetCorsMiddleware } = await import('../../../server/middleware/widgetCors.js');
const sec = await import('../../../server/middleware/security.js');
const snapshotMod = await import('../../../server/services/widget/configSnapshot.js');

function buildApp() {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { serverConfig: unknown }).serverConfig = {
      supabaseUrl: 'https://x.supabase.co',
      supabaseAnonKey: 'a',
      supabaseServiceRoleKey: 'SERVICE_KEY',
    };
    next();
  });
  // server/index.ts: the body parser, then cookies, then the widget mounts.
  app.use(jsonBodyParser());
  app.use(cookieParser());
  app.use(['/api/widget/bootstrap', '/api/widget/boot'], widgetCorsMiddleware(), sec.widgetBootstrapRateLimiter, sec.widgetBootstrapGlobalCeiling);
  app.post('/api/widget/track-probe', (req, res) => res.json({ body: req.body ?? null }));
  app.use('/api/widget', widgetCorsMiddleware(), sec.widgetRateLimiter, sec.widgetWorkspaceRateLimiter, sec.widgetSessionRateLimiter, widgetRouter);
  // server/index.ts's error handler: body-parser's 4xx keep their status.
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    const status = Number(err.status);
    if (res.headersSent) return next(err);
    if (status >= 400 && status < 500) return res.status(status).json({ error: STATUS_CODES[status] || 'Bad Request' });
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
const app = buildApp();

const T0 = new Date('2026-10-14T10:00:00Z').getTime();
let clock = T0;

async function resetCaches() {
  snapshotMod.__resetWidgetConfigCachesForTests();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
  (await import('../../../server/services/ai-agent/platformSettings.js')).__resetPlatformAiAgentSettingsCache();
  (await import('../../../server/middleware/featureGating.js')).clearEntitlementCache();
  (await import('../../../server/services/billing/locks/state.js')).clearLockStateCache();
  (await import('../../../server/services/widget/public.js')).__resetWidgetOriginCaches();
}

/** A fresh database and caches; the clock moves past every rate-limit window. */
async function scenario(opts: Parameters<typeof widgetScenarioTables>[0], edit?: (t: ReturnType<typeof widgetScenarioTables>) => void) {
  clock += 61_000;
  vi.setSystemTime(clock);
  const tables = widgetScenarioTables(opts);
  edit?.(tables);
  holder.db = createFakeDb(tables, { rpc: allowAllRpc });
  await resetCaches();
}

/** The loader's bootstrap: a CORS-simple POST, the JSON body labelled text/plain. */
function bootstrapTextPlain(body: Record<string, unknown>, origin: string | null = SHOP_ORIGIN, path = '/api/widget/bootstrap') {
  const r = request(app).post(path).set('Host', 'api.test').set('Content-Type', 'text/plain;charset=UTF-8');
  if (origin) r.set('Origin', origin);
  return r.send(JSON.stringify(body));
}

function getConfig(token: string) {
  return request(app).get(`/api/widget/config?workspace_id=${WS}`)
    .set('Host', 'api.test').set('Origin', SHOP_ORIGIN).set('X-Widget-Token', token);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('body parsing', () => {
  it('parses a text/plain JSON body on /api/widget/bootstrap, and not on an arbitrary widget path', async () => {
    await scenario({ edition: 'international', ai: true, smart: true });
    const boot = await bootstrapTextPlain({ workspace_id: WS });
    expect(boot.status).toBe(200);
    expect(typeof boot.body.session_token).toBe('string');
    expect(boot.body.workspace_id).toBe(WS);

    const probe = await request(app).post('/api/widget/track-probe').set('Content-Type', 'text/plain').send(JSON.stringify({ a: 1 }));
    expect(probe.body.body).toEqual({});
    const probeJson = await request(app).post('/api/widget/track-probe').set('Content-Type', 'application/json').send(JSON.stringify({ a: 1 }));
    expect(probeJson.body.body).toEqual({ a: 1 });
  });

  it('a malformed text/plain body is a 400; a body over 16 KB is a 413', async () => {
    await scenario({ edition: 'international', ai: true, smart: true });
    const bad = await request(app).post('/api/widget/bootstrap').set('Origin', SHOP_ORIGIN).set('Content-Type', 'text/plain').send('{"workspace_id":');
    expect(bad.status).toBe(400);
    const big = await bootstrapTextPlain({ workspace_id: WS, pad: 'x'.repeat(17 * 1024) });
    expect(big.status).toBe(413);
  });
});

describe('include_config: the GET /config body inline', () => {
  const cases: Array<Parameters<typeof widgetScenarioTables>[0]> = [];
  for (const edition of ['iran', 'international'] as const) {
    for (const ai of [true, false]) {
      for (const smart of [true, false]) cases.push({ edition, ai, smart });
    }
  }

  it.each(cases)('is byte-identical to GET /config — %o', async (opts) => {
    await scenario(opts);
    const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(boot.status).toBe(200);
    expect(boot.body.protocol).toBe(3);
    expect(boot.body.config).toBeTypeOf('object');
    const cfg = await getConfig(boot.body.session_token);
    expect(cfg.status).toBe(200);
    expect(JSON.stringify(boot.body.config)).toBe(cfg.text);
    expect(boot.body.config).toEqual(cfg.body);
    // The edition / AI / smart branches really differ between the cases.
    expect(cfg.body.edition).toBe(opts.edition);
    expect(cfg.body.smart.enabled).toBe(opts.smart);
    expect(cfg.body.aiAgent.disabledByPlatform).toBe(!opts.ai);
    // Hashed assets carry no ?v=; the realtime modules are named.
    // The runtime in the language the body makes the widget speak.
    expect(cfg.body.runtimeUrl).toBe(`https://app.test/widget/runtime-${runtimeDictLocale(cfg.body.widgetLanguage, cfg.body.locale)}.abcdef12.js`);
    expect(cfg.body.modules.rt_centrifugo).toBe('https://app.test/widget/runtime-rt-centrifugo.abcdef12.js');
  });

  it('without the flag there is no config key (an old loader sees the old shape)', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const boot = await request(app).post('/api/widget/bootstrap').set('Host', 'api.test').set('Origin', SHOP_ORIGIN)
      .set('Content-Type', 'application/json').send({ workspace_id: WS });
    expect(boot.status).toBe(200);
    expect(boot.body).not.toHaveProperty('config');
    expect(Object.keys(boot.body)).toEqual([
      'session_token', 'workspace_id', 'workspace_name', 'expires_at', 'platform_display_name', 'edition',
      'visitor_id', 'is_new_visitor', 'visitor_credential', 'visitor_cookie', 'availability', 'effective_policy', 'version', 'protocol',
    ]);
  });

  it('no config when GET /config would not be a 200 (no widget_settings row): the loader then asks, and gets the same 404', async () => {
    await scenario({ edition: 'international', ai: true, smart: true }, (t) => { t.widget_settings = []; });
    const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(boot.status).toBe(200);
    expect(boot.body).not.toHaveProperty('config');
    const cfg = await getConfig(boot.body.session_token);
    expect(cfg.status).toBe(404);
    expect(cfg.body).toEqual({ error: 'Widget not found or not configured' });
  });

  it('a second page view reads nothing (bootstrap + GET /config)', async () => {
    await scenario({ edition: 'international', ai: true, smart: true });
    const first = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    await getConfig(first.body.session_token);
    holder.db.resetCalls();
    const second = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(second.status).toBe(200);
    expect(second.body.config).toBeTypeOf('object');
    const cfg = await getConfig(second.body.session_token);
    expect(cfg.status).toBe(200);
    expect(holder.db.calls.log).toEqual([]);
  });
});

describe('an AI that answers only while the team is away', () => {
  const ANSWERS = { suppressGreeting: true, visitorFacing: true, introCapable: true };
  const SILENT = { suppressGreeting: false, visitorFacing: false, introCapable: false };
  const mode = (value: string, teamAway: boolean) => (t: ReturnType<typeof widgetScenarioTables>) => {
    t.ai_agent_settings[0].mode = value;
    t.widget_settings[0].business_hours = null;
    t.user_availability_prefs[0].force_offline = teamAway;
  };
  const availabilityNow = (token: string) => request(app).get(`/api/widget/availability?workspace_id=${WS}`)
    .set('Host', 'api.test').set('Origin', SHOP_ORIGIN).set('X-Widget-Token', token);

  it('the team online: the widget is told the AI does not answer; the team away: that it does', async () => {
    await scenario({ edition: 'iran', ai: true, smart: false }, mode('auto_reply_when_offline', false));
    const online = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(online.body.config.availability.state).toBe('online');
    expect(online.body.config.aiAgent).toMatchObject({ ...SILENT, enabled: true, mode: 'auto_reply_when_offline', reason: 'operators_online' });
    await scenario({ edition: 'iran', ai: true, smart: false }, mode('auto_reply_when_offline', true));
    const away = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(away.body.config.availability.state).toBe('offline');
    expect(away.body.config.aiAgent).toMatchObject({ ...ANSWERS, providerReady: true, reason: 'ok' });
  });

  it('nothing of it is remembered: on the same snapshot the last operator leaves on their schedule, the next page view and an open page hear it, without a query', async () => {
    await scenario({ edition: 'iran', ai: true, smart: false }, (t) => {
      mode('auto_reply_when_offline', false)(t);
      t.widget_settings[0].business_hours = { enabled: true, timezone: 'UTC', weekly: { wed: [{ from: '09:00', to: '12:00' }] }, overrides: [] };
    });
    vi.setSystemTime(new Date('2026-10-14T11:59:50Z'));
    const first = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(first.body.config.aiAgent).toMatchObject(SILENT);
    expect((await availabilityNow(first.body.session_token)).body).toMatchObject({ availability: { state: 'online' }, ai_agent: SILENT });
    holder.db.resetCalls();
    vi.setSystemTime(new Date('2026-10-14T12:00:01Z'));
    const next = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(next.body.config.aiAgent).toMatchObject(ANSWERS);
    expect((await availabilityNow(first.body.session_token)).body).toMatchObject({ availability: { state: 'offline' }, ai_agent: ANSWERS });
    // (The realtime policy keeps its own, shorter memo.)
    expect(holder.db.calls.log.filter((l) => l !== 'from:realtime_failover_state')).toEqual([]);
  });

  it('every other mode does not ask the team: its answer is the same online and away, and an open page is not told of it', async () => {
    for (const [value, says] of [['auto_reply_always', ANSWERS], ['auto_reply_until_human_joins', ANSWERS], ['suggest_only', SILENT]] as const) {
      for (const away of [true, false]) {
        await scenario({ edition: 'international', ai: true, smart: false }, mode(value, away));
        const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
        expect(boot.body.config.aiAgent, `${value}, ${away ? 'away' : 'online'}`).toMatchObject(says);
        expect((await availabilityNow(boot.body.session_token)).body).not.toHaveProperty('ai_agent');
      }
    }
  });
});

describe('unchanged answers', () => {
  it('disabled widget: {disabled, fallback} (+ protocol), no token, no config', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true }, (t) => { t.widget_settings[0].enabled = false; });
    const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(boot.status).toBe(200);
    expect(boot.body).toEqual({ disabled: true, fallback: true, protocol: 3 });
  });

  it('disabled widget, no allow-list (any site): a third-party page can read the answer, so the loader removes its launcher', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true }, (t) => {
      t.widget_settings[0].enabled = false;
      t.widget_settings[0].allowed_domains = [];
    });
    for (const path of ['/api/widget/boot', '/api/widget/bootstrap']) {
      const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true }, 'https://any-site.example', path);
      expect(boot.body).toEqual({ disabled: true, fallback: true, protocol: 3 });
      expect(boot.headers['access-control-allow-origin']).toBe('https://any-site.example');
      expect(boot.headers['access-control-allow-credentials']).toBe('true');
      expect(boot.headers['set-cookie']).toBeUndefined();
    }
  });

  it('disabled widget: an origin outside its allow-list still gets no CORS grant', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true }, (t) => { t.widget_settings[0].enabled = false; });
    const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true }, 'https://evil.example');
    expect(boot.body).toEqual({ disabled: true, fallback: true, protocol: 3 });
    expect(boot.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('unknown workspace: 404 {disabled, error} as before', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const boot = await bootstrapTextPlain({ workspace_id: '99999999-9999-4999-8999-999999999999', include_config: true });
    expect(boot.status).toBe(404);
    // `protocol` on an error too: the loader tells it from an older backend's
    // answer to /boot, a route that backend does not have.
    expect(boot.body).toEqual({ disabled: true, error: 'Workspace not found', protocol: 3 });
  });

  it('a workspace that does not exist: the asking page reads the 404, on both paths, and gets nothing with it', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    for (const path of ['/api/widget/boot', '/api/widget/bootstrap']) {
      for (const id of ['99999999-9999-4999-8999-999999999999', 'not-a-uuid']) {
        const boot = await bootstrapTextPlain({ workspace_id: id, include_config: true }, 'https://any-site.example', path);
        expect(boot.status).toBe(404);
        expect(boot.body).toEqual({ disabled: true, error: 'Workspace not found', protocol: 3 });
        expect(boot.headers['access-control-allow-origin']).toBe('https://any-site.example');
        expect(boot.headers['set-cookie']).toBeUndefined();
      }
    }
    // Only this answer of these two paths: the settings of the same id stay closed.
    const config = await request(app).get('/api/widget/config?workspace_id=99999999-9999-4999-8999-999999999999')
      .set('Host', 'api.test').set('Origin', 'https://any-site.example');
    expect(config.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('a workspace that could not be read is not a missing one: 503, never "disabled"', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    holder.db = createFakeDb(widgetScenarioTables({ edition: 'iran', ai: true, smart: true }), { rpc: allowAllRpc, failingTables: new Set(['workspaces']) });
    const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(boot.status).toBe(503);
    expect(boot.body).toEqual({ error: 'Bootstrap failed', protocol: 3 });
  });

  it('an origin outside the allow-list: 403 ORIGIN_DENIED, no credential, no CORS grant', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true }, 'https://evil.example');
    expect(boot.status).toBe(403);
    expect(boot.body).toEqual({ error: 'Origin not authorized', code: 'ORIGIN_DENIED', protocol: 3 });
    expect(boot.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('no Origin and no Referer: 403 ORIGIN_REQUIRED', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true }, null);
    expect(boot.status).toBe(403);
    expect(boot.body.code).toBe('ORIGIN_REQUIRED');
    expect(boot.body.session_token).toBeUndefined();
  });

  it('no workspace_id and an unmapped origin: 400 MISSING_WORKSPACE', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const boot = await bootstrapTextPlain({ include_config: true });
    expect(boot.status).toBe(400);
    expect(boot.body.code).toBe('MISSING_WORKSPACE');
  });

  it('the allowed origin gets the credentialed CORS contract and the visitor cookie', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const boot = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(boot.headers['access-control-allow-origin']).toBe(SHOP_ORIGIN);
    expect(boot.headers['access-control-allow-credentials']).toBe('true');
    expect(String(boot.headers['set-cookie'] || '')).toContain('dvsid=');
    expect(boot.headers['cache-control']).toBe('no-store, no-cache, must-revalidate');
  });
});

describe('POST /boot: the same bootstrap, the path the current loader tries first', () => {
  const strip = (b: Record<string, unknown>) => {
    // A new visitor each time: its id and credential differ.
    const { session_token: _t, expires_at: _e, visitor_id: _v, is_new_visitor: _n, visitor_credential: _c, ...rest } = b;
    return rest;
  };

  it('answers exactly what /bootstrap answers (text/plain body, inline config, protocol, CORS)', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const viaBootstrap = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    const viaBoot = await bootstrapTextPlain({ workspace_id: WS, include_config: true }, SHOP_ORIGIN, '/api/widget/boot');
    expect(viaBoot.status).toBe(200);
    expect(viaBoot.body.protocol).toBe(3);
    expect(typeof viaBoot.body.session_token).toBe('string');
    expect(strip(viaBoot.body)).toEqual(strip(viaBootstrap.body));
    expect(viaBoot.headers['access-control-allow-origin']).toBe(SHOP_ORIGIN);
    expect(viaBoot.headers['access-control-allow-credentials']).toBe('true');
  });

  it('keeps every refusal of /bootstrap: unknown workspace, refused origin, no origin', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const unknown = await bootstrapTextPlain({ workspace_id: '99999999-9999-4999-8999-999999999999' }, SHOP_ORIGIN, '/api/widget/boot');
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ disabled: true, error: 'Workspace not found', protocol: 3 });
    const evil = await bootstrapTextPlain({ workspace_id: WS }, 'https://evil.example', '/api/widget/boot');
    expect(evil.status).toBe(403);
    expect(evil.body.code).toBe('ORIGIN_DENIED');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const none = await bootstrapTextPlain({ workspace_id: WS }, null, '/api/widget/boot');
    expect(none.status).toBe(403);
    expect(none.body.code).toBe('ORIGIN_REQUIRED');
    expect(none.body.session_token).toBeUndefined();
  });
});

describe('one workspace, one cache key (every uuid spelling PostgreSQL accepts)', () => {
  it('upper case, braces and missing hyphens reach the same snapshot: no second build, the canonical id answered', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    const first = await bootstrapTextPlain({ workspace_id: WS, include_config: true });
    expect(first.status).toBe(200);
    holder.db.resetCalls();
    for (const spelling of [WS.toUpperCase(), `{${WS}}`, WS.replace(/-/g, '')]) {
      const boot = await bootstrapTextPlain({ workspace_id: spelling, include_config: true });
      expect(boot.status).toBe(200);
      expect(boot.body.workspace_id).toBe(WS);
      expect(boot.body.config).toBeTruthy();
    }
    expect(holder.db.calls.from).toBe(0);
    expect(holder.db.calls.rpc).toBe(0);
  });

  it('a value that is no uuid: 404 as an unknown workspace, no workspace read', async () => {
    await scenario({ edition: 'iran', ai: true, smart: true });
    holder.db.resetCalls();
    for (const path of ['/api/widget/bootstrap', '/api/widget/boot']) {
      const boot = await bootstrapTextPlain({ workspace_id: 'not-a-uuid', include_config: true }, SHOP_ORIGIN, path);
      expect(boot.status).toBe(404);
      expect(boot.body).toEqual({ disabled: true, error: 'Workspace not found', protocol: 3 });
    }
    // Only CORS's page-origin lookup, once (then cached per host).
    expect(holder.db.calls.log.filter((l) => l !== 'from:workspace_domains')).toEqual([]);
    expect(holder.db.calls.from).toBeLessThanOrEqual(1);
  });
});

describe('an unreadable widget_settings row', () => {
  it('does not switch the origin allow-list off: no token for any origin while the row cannot be read', async () => {
    clock += 61_000;
    vi.setSystemTime(clock);
    holder.db = createFakeDb(widgetScenarioTables({ edition: 'iran', ai: true, smart: true }), {
      rpc: allowAllRpc,
      failingTables: new Set(['widget_settings']),
    });
    await resetCaches();
    const evil = await bootstrapTextPlain({ workspace_id: WS, include_config: true }, 'https://evil.example');
    expect(evil.body.session_token).toBeUndefined();
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    // The (cached, degraded) snapshot does not open it on the next request either.
    const again = await bootstrapTextPlain({ workspace_id: WS }, 'https://evil.example', '/api/widget/boot');
    expect(again.body.session_token).toBeUndefined();
  });
});
