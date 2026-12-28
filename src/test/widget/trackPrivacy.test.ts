// @vitest-environment node
/**
 * POST /api/widget/track and visitor privacy (P-01,
 * server/services/widget/trackingPrivacy.ts), through the real widgetRouter
 * over a recording database double:
 *
 *   - a tracked page is stored as its path (no `?email=…&token=…`, no
 *     fragment) unless the workspace keeps query strings; a new session's
 *     referrer has no query string either way;
 *   - while the workspace waits for consent, nothing is written until the
 *     request says the visitor consented; `consent: false` is never tracked;
 *   - a browser sending Global Privacy Control (`Sec-GPC: 1`) is tracked only
 *     with consent, whatever the workspace's setting;
 *   - a database before migration 281 (no such columns) reads the settings
 *     again without them, and the defaults apply;
 *   - Smart Engagement's figures, the AI nudges and the live presence follow
 *     the same setting; a page from before they said it is not dropped;
 *   - a crawler Bot analytics names is answered ok and nothing is read or
 *     stored for it: page view, session, presence, event, nudge.
 *
 * And the helpers themselves (trackedPage, trackedReferrer, trackingAllowed).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-track-privacy';

type Row = Record<string, unknown>;
interface Op { table: string; kind: 'select' | 'insert' | 'update'; columns: string; returning?: boolean; payload?: Row; filters: Array<[string, unknown]> }

const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, ops: [] as Op[], noPrivacyColumns: false, settingsFailOnce: false, presenceUpdateFails: false }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: () => Promise.resolve({ data: null, error: null }),
    from(table: string) {
      const op: Op = { table, kind: 'select', columns: '*', filters: [] };
      const run = (): { data: unknown; error: unknown } => {
        db.ops.push(op);
        if (op.kind !== 'select') {
          if (op.kind === 'insert' && table === 'visitor_sessions') return { data: { id: 'sess-new' }, error: null };
          if (op.kind === 'update' && table === 'visitor_presence') {
            if (db.presenceUpdateFails) return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
            // The rows it changed, when it asks for them.
            const hit = (db.tables[table] || []).filter((r) => op.filters.every(([c, v]) => r[c] === v));
            return { data: op.returning ? hit : null, error: null };
          }
          return { data: null, error: null };
        }
        if (table === 'widget_settings' && db.settingsFailOnce) {
          db.settingsFailOnce = false;
          return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
        }
        if (table === 'widget_settings' && db.noPrivacyColumns && op.columns.includes('tracking_')) {
          return { data: null, error: { code: '42703', message: 'column "tracking_requires_consent" does not exist' } };
        }
        const rows = (db.tables[table] || []).filter((r) => op.filters.every(([c, v]) => r[c] === v));
        const pick = (r: Row) => {
          if (op.columns === '*') return { ...r };
          const out: Row = {};
          for (const c of op.columns.split(',').map((x) => x.trim())) out[c] = r[c];
          return out;
        };
        return { data: rows.length ? pick(rows[0]) : null, error: null };
      };
      const b: Record<string, unknown> = {
        select(cols?: string) { if (op.kind === 'select') op.columns = cols || '*'; else op.returning = true; return b; },
        insert(payload: Row) { op.kind = 'insert'; op.payload = payload; return b; },
        update(payload: Row) { op.kind = 'update'; op.payload = payload; return b; },
        eq(c: string, v: unknown) { op.filters.push([c, v]); return b; },
        in() { return b; },
        is() { return b; },
        neq() { return b; },
        gte() { return b; },
        order() { return b; },
        limit() { return b; },
        maybeSingle() { return Promise.resolve(run()); },
        single() { return Promise.resolve(run()); },
        then(ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) { return Promise.resolve(run()).then(ok, err); },
      };
      return b;
    },
  }),
}));
vi.mock('../../../server/services/email/index.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: vi.fn() }));
vi.mock('../../../server/services/billing/visitorLimit.js', async (orig) => ({
  ...(await orig<object>()),
  enforceMaxVisitorsLimitIfNewThisMonth: async () => true,
}));

const { widgetRouter } = await import('../../../server/routes/widget.js');
const { createSessionToken } = await import('../../../server/services/widget/security.js');
const { trackedPage, trackedReferrer, trackingAllowed, trackingAllowedOrOlderPage } = await import('../../../server/services/widget/trackingPrivacy.js');
const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
// /event reads the settings through the workspace's widget snapshot.
const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');

const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const ORIGIN = 'https://shop.example';
const VISITOR = 'aaaaaaaa-0000-4000-8000-000000000001';

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: unknown }).serverConfig = {
    supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY',
  };
  next();
});
app.use(express.json());
app.use('/api/widget', widgetRouter);

function track(body: Row, headers: Record<string, string> = {}) {
  db.ops.length = 0;
  let r = request(app).post('/api/widget/track')
    .set('Origin', ORIGIN)
    .set('X-Widget-Token', createSessionToken(WS, ORIGIN))
    .set('X-Forwarded-For', '45.33.32.156');
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return r.send({
    workspace_id: WS, visitor_id: VISITOR, event: 'page_view', browser: 'Chrome', device: 'Desktop', os: 'Linux',
    current_page: '/shop/checkout?email=sara%40example.com&token=s3cret#step-2',
    referrer: 'https://search.test/results?q=sara%40example.com',
    ...body,
  });
}
const writes = () => db.ops.filter((o) => o.kind !== 'select');
const written = (table: string, kind: Op['kind'] = 'insert') => writes().find((w) => w.table === table && w.kind === kind)?.payload;

function settings(over: Row = {}) {
  db.tables.widget_settings = [{ workspace_id: WS, store_raw_ip: false, tracking_requires_consent: false, tracking_keep_query: false, ...over }];
}

beforeEach(() => {
  db.noPrivacyColumns = false;
  db.settingsFailOnce = false;
  db.presenceUpdateFails = false;
  db.tables = { visitor_sessions: [], workspaces: [{ id: WS, name: 'Shop' }] };
  settings();
});

describe('POST /track: what a page is', () => {
  it('the path only, and a new session\'s referrer without its query', async () => {
    const res = await track({});
    expect(res.status).toBe(200);
    expect(res.body.session_id).toBe('sess-new');
    expect(written('visitor_sessions')).toMatchObject({ current_page: '/shop/checkout', referrer: 'https://search.test/results' });
    expect(written('visitor_page_views')).toMatchObject({ url: '/shop/checkout' });
    expect(written('visitor_presence')).toMatchObject({ current_page: '/shop/checkout' });
    expect(JSON.stringify(writes())).not.toContain('s3cret');
    expect(JSON.stringify(writes())).not.toContain('example.com&');
  });

  it('with its query string when the workspace keeps it (never the fragment, never the referrer\'s)', async () => {
    settings({ tracking_keep_query: true });
    await track({});
    expect(written('visitor_sessions')).toMatchObject({
      current_page: '/shop/checkout?email=sara%40example.com&token=s3cret',
      referrer: 'https://search.test/results',
    });
  });

  it('a new session has no referrer when it is another page of the site itself', async () => {
    for (const referrer of ['https://shop.example/cart?step=1', 'https://www.shop.example/']) {
      await track({ referrer });
      expect(written('visitor_sessions')).toMatchObject({ current_page: '/shop/checkout', referrer: null });
    }
    await track({ referrer: 'https://notshop.example/' });
    expect(written('visitor_sessions')).toMatchObject({ referrer: 'https://notshop.example/' });
  });

  it('a database before migration 281: the settings read again without the new columns, the defaults apply', async () => {
    db.noPrivacyColumns = true;
    const res = await track({});
    expect(res.body.session_id).toBe('sess-new');
    expect(written('visitor_sessions')).toMatchObject({ current_page: '/shop/checkout' });
  });
});

describe('POST /track: how long a value may be', () => {
  // Every open panel reads these back for each live visitor.
  const long = 'x'.repeat(8_000);

  it('a new session: the same limits as POST /api/visitors/track', async () => {
    const res = await track({ visitor_id: long, browser: long, device: long, os: long, current_page: `/${long}`, referrer: `https://a.test/${long}` });
    expect(res.status).toBe(200);
    const row = written('visitor_sessions') as Record<string, string>;
    expect({
      visitor_id: row.visitor_id.length, browser: row.browser.length, device: row.device.length, os: row.os.length,
      current_page: row.current_page.length, referrer: row.referrer.length,
    }).toEqual({ visitor_id: 255, browser: 100, device: 100, os: 100, current_page: 2048, referrer: 2048 });
    expect((written('visitor_presence') as Record<string, string>).current_page).toHaveLength(2048);
  });

  it('a known session, found by the same shortened id, and only text is a value', async () => {
    db.tables.visitor_sessions = [{ id: 'sess-1', workspace_id: WS, visitor_id: 'x'.repeat(255), current_page: '/old', browser: 'Chrome', device: 'Desktop', os: 'Linux', last_seen_at: new Date().toISOString() }];
    const res = await track({ visitor_id: long, browser: long, device: { a: long }, os: long, current_page: `/${long}` });
    expect(res.body.session_id).toBe('sess-1');
    const row = written('visitor_sessions', 'update') as Record<string, string | undefined>;
    expect(row.browser).toHaveLength(100);
    expect(row.os).toHaveLength(100);
    expect(row.device).toBeUndefined();
    expect(row.current_page).toHaveLength(2048);
  });
});

describe('POST /track: consent', () => {
  it('while the workspace waits for consent: nothing without it, everything with it', async () => {
    settings({ tracking_requires_consent: true });
    const held = await track({});
    expect(held.body).toEqual({ ok: true, tracked: false });
    expect(writes()).toEqual([]);

    const given = await track({ consent: true });
    expect(given.body.session_id).toBe('sess-new');
    expect(written('visitor_sessions')).toBeTruthy();
  });

  it('settings that cannot be read (a timeout, not an older database) are the cautious side: consent asked', async () => {
    settings({ tracking_requires_consent: true });
    db.settingsFailOnce = true;
    const held = await track({});
    expect(held.body).toEqual({ ok: true, tracked: false });
    expect(writes()).toEqual([]);
  });

  it('a refusal is never tracked, wherever', async () => {
    const res = await track({ consent: false });
    expect(res.body).toEqual({ ok: true, tracked: false });
    expect(writes()).toEqual([]);
  });

  it('Global Privacy Control: tracked only with consent, whatever the workspace says', async () => {
    const held = await track({}, { 'Sec-GPC': '1' });
    expect(held.body).toEqual({ ok: true, tracked: false });
    expect(writes()).toEqual([]);
    const given = await track({ consent: true }, { 'Sec-GPC': '1' });
    expect(given.body.session_id).toBe('sess-new');
  });
});

describe('POST /track: a session another form made', () => {
  // The pre-chat form makes the session of a visitor who is not tracked yet,
  // without a presence row: the Visitors list starts from that row.
  const session = { id: 'sess-1', workspace_id: WS, visitor_id: VISITOR, current_page: null, browser: null, device: null, os: null, last_seen_at: new Date().toISOString() };

  it('has its presence row from the first tracked page on, and only one', async () => {
    settings({ tracking_requires_consent: true });
    db.tables.visitor_sessions = [session];
    const res = await track({ consent: true });
    expect(res.body.session_id).toBe('sess-1');
    expect(written('visitor_presence')).toEqual({ workspace_id: WS, visitor_session_id: 'sess-1', status: 'online', current_page: '/shop/checkout' });

    db.tables.visitor_presence = [{ id: 'pres-1', workspace_id: WS, visitor_session_id: 'sess-1', status: 'offline', current_page: null }];
    await track({ consent: true });
    expect(written('visitor_presence', 'update')).toMatchObject({ status: 'online', current_page: '/shop/checkout' });
    expect(written('visitor_presence')).toBeUndefined();
  });

  it('no row is added when the update failed: it may have one', async () => {
    db.tables.visitor_sessions = [session];
    db.presenceUpdateFails = true;
    const res = await track({});
    expect(res.status).toBe(200);
    expect(res.body.session_id).toBe('sess-1');
    expect(written('visitor_presence')).toBeUndefined();
  });
});

describe('POST /event (gsAnalytics.track): the same rules', () => {
  function event(body: Row, headers: Record<string, string> = {}) {
    __resetWidgetConfigCachesForTests();
    db.ops.length = 0;
    let r = request(app).post('/api/widget/event')
      .set('Origin', ORIGIN)
      .set('X-Widget-Token', createSessionToken(WS, ORIGIN))
      .set('X-Forwarded-For', '45.33.32.156');
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    return r.send({ workspace_id: WS, session_id: 'sess-1', event_name: 'signup', properties: {}, page_url: '/signup?email=sara%40example.com', ...body });
  }

  it('the page without its query string', async () => {
    const res = await event({});
    expect(res.status).toBe(200);
    expect(written('web_analytics_events')).toMatchObject({ event_name: 'signup', page_url: '/signup' });
  });

  it('nothing while consent is asked for (the workspace or GPC) and not given; a refusal never', async () => {
    settings({ tracking_requires_consent: true });
    expect((await event({})).body).toEqual({ ok: true, tracked: false });
    expect(written('web_analytics_events')).toBeUndefined();
    await event({ consent: true });
    expect(written('web_analytics_events')).toBeTruthy();

    settings();
    expect((await event({}, { 'Sec-GPC': '1' })).body).toEqual({ ok: true, tracked: false });
    expect(written('web_analytics_events')).toBeUndefined();
    await event({ consent: true }, { 'Sec-GPC': '1' });
    expect(written('web_analytics_events')).toBeTruthy();
    expect((await event({ consent: false })).body).toEqual({ ok: true, tracked: false });
    expect(written('web_analytics_events')).toBeUndefined();
  });
});

describe('POST /smart/event, POST /nudge/evaluate and PUT /action: the same setting', () => {
  const send = (method: 'post' | 'put', path: string, body: Row, headers: Record<string, string> = {}) => {
    __resetWidgetConfigCachesForTests();
    db.ops.length = 0;
    let r = request(app)[method](`/api/widget/${path}`).set('Origin', ORIGIN).set('X-Widget-Token', createSessionToken(WS, ORIGIN)).set('X-Forwarded-For', '45.33.32.156');
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    return r.send({ workspace_id: WS, ...body });
  };
  const signed = () => issueVisitorCredential({ v: VISITOR, w: WS, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
  const figure = (over: Row, headers?: Record<string, string>) => send('post', 'smart/event', { rule_id: VISITOR, rule_version: 1, event_type: 'shown', idempotency_key: 'k-123456', ...over }, headers);
  const nudge = (over: Row, headers?: Record<string, string>) => send('post', 'nudge/evaluate', over, headers);
  const beat = (over: Row, headers?: Record<string, string>) => send('put', 'action', { action: 'heartbeat', session_id: 'sess-1', current_page: '/a', ...over }, { 'x-widget-visitor': signed(), ...headers });
  async function refused(over: Row, headers?: Record<string, string>) {
    for (const [name, call, body] of [['smart/event', figure, { ok: true, tracked: false }], ['nudge/evaluate', nudge, { decision: 'suppress' }], ['action', beat, { ok: true, tracked: false }]] as const) {
      const res = await call(over, headers);
      expect([res.status, res.body], name).toEqual([200, body]);
      expect(writes(), name).toEqual([]);
    }
  }
  async function taken(over: Row, headers?: Record<string, string>) {
    for (const [name, call] of [['smart/event', figure], ['action', beat]] as const) expect((await call(over, headers)).body, name).not.toHaveProperty('tracked');
  }

  it('hold while the workspace waits for consent and nothing was said, and after a no', async () => {
    settings({ tracking_requires_consent: true });
    await refused({ consent: null });
    await refused({ consent: false });
    await taken({ consent: true });
    // A page from before these requests said it sends them only once it may.
    await taken({});
  });

  it('on the default setting only a no or the browser\'s signal holds them', async () => {
    settings();
    await taken({ consent: null });
    await taken({});
    await refused({ consent: false });
    await refused({ consent: null }, { 'Sec-GPC': '1' });
    await taken({ consent: true }, { 'Sec-GPC': '1' });
  });
});

describe('the helpers', () => {
  it('trackedPage keeps the path (and the query only when asked), never the fragment', () => {
    expect(trackedPage('/a/b?x=1#y', false)).toBe('/a/b');
    expect(trackedPage('/a/b?x=1#y', true)).toBe('/a/b?x=1');
    expect(trackedPage('https://shop.example/p?token=1', false)).toBe('https://shop.example/p');
    expect(trackedPage('', false)).toBeNull();
    expect(trackedPage(null, true)).toBeNull();
    expect(trackedPage('?only=query', false)).toBeNull();
  });

  it('trackedReferrer never keeps a query string', () => {
    expect(trackedReferrer('https://mail.test/inbox?u=sara@example.com')).toBe('https://mail.test/inbox');
    expect(trackedReferrer(undefined)).toBeNull();
    expect(trackedReferrer('https://mail.test/inbox', 'null')).toBe('https://mail.test/inbox');
  });

  it('trackingAllowed: consent decides; without an answer, the workspace and GPC', () => {
    const req = (gpc?: string) => ({ get: (h: string) => (h.toLowerCase() === 'sec-gpc' ? gpc : undefined) }) as never;
    const asks = { requiresConsent: true, keepQuery: false };
    const free = { requiresConsent: false, keepQuery: false };
    expect(trackingAllowed(req(), free, undefined)).toBe(true);
    expect(trackingAllowed(req(), free, null)).toBe(true);
    expect(trackingAllowed(req(), free, false)).toBe(false);
    expect(trackingAllowed(req(), asks, undefined)).toBe(false);
    expect(trackingAllowed(req(), asks, true)).toBe(true);
    expect(trackingAllowed(req('1'), free, undefined)).toBe(false);
    expect(trackingAllowed(req('1'), free, true)).toBe(true);
    // Only an absent word is an older page; null is "nothing was said".
    expect([trackingAllowedOrOlderPage(req(), free, null), trackingAllowedOrOlderPage(req('1'), free, null), trackingAllowedOrOlderPage(req(), asks, null)]).toEqual([true, false, false]);
    expect(trackingAllowedOrOlderPage(req('1'), asks, undefined)).toBe(true);
    // Only `true` is consent.
    expect(trackingAllowed(req(), asks, 'yes')).toBe(false);
  });
});

describe('a crawler that runs the page\'s scripts', () => {
  const GOOGLEBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/130.0.0.0 Safari/537.36';
  const HEADLESS = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36';
  const post = (path: string, body: Row) => {
    db.ops.length = 0;
    return request(app).post(`/api/widget/${path}`).set('Origin', ORIGIN).set('X-Widget-Token', createSessionToken(WS, ORIGIN))
      .set('User-Agent', GOOGLEBOT).send({ workspace_id: WS, ...body });
  };

  it('is no visit and nobody online', async () => {
    const res = await track({}, { 'User-Agent': GOOGLEBOT });
    expect([res.status, res.body]).toEqual([200, { ok: true, tracked: false }]);
    expect(writes()).toEqual([]);
    expect((await track({}, { 'User-Agent': HEADLESS })).body.session_id).toBe('sess-new');
  });

  it('has no event, no nudge and no figure of one', async () => {
    const event = await post('event', { event_name: 'signup' });
    expect([event.status, event.body]).toEqual([200, { ok: true, tracked: false }]);
    expect(writes()).toEqual([]);
    const shown = await post('smart/event', { rule_id: VISITOR, rule_version: 1, event_type: 'shown', idempotency_key: 'k-123456' });
    expect([shown.status, shown.body]).toEqual([200, { ok: true }]);
    expect(writes()).toEqual([]);
    const nudge = await post('nudge/evaluate', {});
    expect([nudge.status, nudge.body]).toEqual([200, { decision: 'suppress' }]);
    expect(writes()).toEqual([]);
  });
});
