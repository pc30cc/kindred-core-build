// @vitest-environment node
/**
 * What the routes answer when the request, not the server, is at fault: a
 * missing or wrong field is a 400, a row that is not there a 404, a page,
 * date or filter that cannot be read falls back or is a 400. A 500 is kept
 * for real failures, and none of these answers carries the database's text.
 * And two first reads at the same moment both get the row one of them made.
 *
 * The real routers over the real data layer (the in-process PostgREST engine)
 * on a database built by the whole chain, because the database's own types
 * and constraints are what used to answer.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import request, { type Response } from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

// Whether calls are on is another matter: here they are.
vi.mock('../../../server/services/calls/controlPlane.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/calls/controlPlane.js')>()),
  loadEffectiveCallChannels: async () => ({ queue_enabled: true, visitor_initiated_audio: true, visitor_initiated_video: true }),
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

const DATABASE_TEXT = /violates|invalid input|invalid byte|coerce|relation "|syntax|duplicate key|failed to parse|out of range/i;

suite('what the routes answer to a request they cannot carry out', () => {
  let chain: FullChainDatabase;
  let app: express.Express;
  let config: import('../../../server/config.js').ServerConfig;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row | undefined> => (await q(sql, params))[0];

  const owner = randomUUID();
  const superAdmin = randomUUID();
  const ws = randomUUID();
  const unknown = randomUUID();
  const tokens: Record<string, string> = {};
  const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, user = owner) => {
    const r = request(app)[method](path).set({ Authorization: `Bearer ${tokens[user]}` });
    return body === undefined ? r : r.send(body);
  };
  const expectAnswer = (res: Response, status: number, error?: string) => {
    expect({ status: res.status, body: res.body }).toMatchObject({ status, body: error ? { error } : {} });
    expect(res.text).not.toMatch(DATABASE_TEXT);
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `route_answers_${Date.now()}`);
    for (const [id, name] of [[owner, 'Owner'], [superAdmin, 'Admin']]) {
      await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, `p-${id.slice(0, 8)}@test.local`, name]);
    }
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [superAdmin]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, owner]);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    delete process.env.DATABASE_MAX_ROWS;
    config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/admin/management', (await import('../../../server/routes/adminManagement.js')).adminManagementRouter);
    app.use('/api/admin/calls', (await import('../../../server/routes/adminCalls.js')).adminCallsRouter);
    app.use('/api/ai-billing', (await import('../../../server/routes/aiBilling.js')).aiBillingRouter);
    app.use('/api/ai-agent', (await import('../../../server/routes/aiAgent.js')).aiAgentRouter);
    app.use('/api/availability', (await import('../../../server/routes/availability.js')).availabilityRouter);
    app.use('/api/billing', (await import('../../../server/routes/billingAccount.js')).billingAccountRouter);
    app.use('/api/call-center', (await import('../../../server/routes/callCenter.js')).callCenterRouter);
    app.use('/api/calls', (await import('../../../server/routes/calls.js')).callsRouter);
    app.use('/api/cdn', (await import('../../../server/routes/cdn.js')).cdnRouter);
    app.use('/api/conversations', (await import('../../../server/routes/conversations.js')).conversationsRouter);
    app.use('/api/knowledge-base', (await import('../../../server/routes/knowledgeBase.js')).knowledgeBaseRouter);
    app.use('/api/notifications', (await import('../../../server/routes/notifications.js')).notificationsRouter);
    app.use('/api/plans', (await import('../../../server/routes/plans.js')).plansRouter);
    app.use('/api/realtime', (await import('../../../server/routes/realtime.js')).realtimeRouter);
    app.use('/api/visitor-intel', (await import('../../../server/routes/visitors.js')).visitorsAdminRouter);
    app.use('/api/workspace-departments', (await import('../../../server/routes/workspaceDepartments.js')).workspaceDepartmentsRouter);
    app.use('/api/workspaces', (await import('../../../server/routes/workspaceSmartRules.js')).workspaceSmartRulesRouter);
    app.use('/api/workspaces', (await import('../../../server/routes/workspaces.js')).workspacesRouter);
    // As in server/index.ts: what a handler rejects with.
    app.use(((_err, _req, res, _next) => { res.status(500).json({ error: 'Internal server error' }); }) as express.ErrorRequestHandler);
    for (const id of [owner, superAdmin]) {
      tokens[id] = (await createSession(config as never, { userId: id, email: `p-${id.slice(0, 8)}@test.local` })).token;
    }
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('the realtime change log lists the newest 50 rows, with the same fields as ever', async () => {
    await q(
      `INSERT INTO public.realtime_provider_audit (changed_by, action, vendor, prev_vendor, config_diff, result, ip_address, created_at)
       SELECT $1, 'step_' || n, 'centrifugo', NULL, jsonb_build_object('n', n), 'ok', '192.0.2.1', now() - make_interval(mins => n)
         FROM generate_series(1, 55) n`,
      [superAdmin],
    );
    const res = await send('get', '/api/realtime/admin/audit', undefined, superAdmin);
    expectAnswer(res, 200);
    expect(res.body.entries).toHaveLength(50);
    expect(res.body.entries.map((e: Row) => e.action)).toEqual(Array.from({ length: 50 }, (_, i) => `step_${i + 1}`));
    expect(Object.keys(res.body.entries[0]).sort()).toEqual(
      ['action', 'changed_by', 'config_diff', 'created_at', 'error_message', 'id', 'prev_vendor', 'result', 'vendor'],
    );
    expect(res.body.entries[0].config_diff).toEqual({ n: 1 });
    expectAnswer(await send('get', '/api/realtime/admin/audit'), 403);
  });

  describe('rows made by the first read', () => {
    it("a workspace's call center settings asked for several times at once: one row, and everyone gets it", async () => {
      const { getOrCreateWorkspaceSettings } = await import('../../../server/services/callCenter/settings.js');
      for (let round = 0; round < 5; round++) {
        const fresh = randomUUID();
        await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Fresh', $2, $3)`, [fresh, `ws-${fresh.slice(0, 8)}`, owner]);
        const got = await Promise.all(Array.from({ length: 6 }, () => getOrCreateWorkspaceSettings(config, fresh)));
        const rows = await q(`SELECT public_key FROM public.call_center_settings WHERE workspace_id = $1`, [fresh]);
        expect(rows).toHaveLength(1);
        expect(new Set(got.map((s) => s.public_key))).toEqual(new Set([rows[0].public_key]));
      }
    });

    it("the platform's call center settings too", async () => {
      const { getPlatformCallCenterSettings, invalidatePlatformCallCenterCache } = await import('../../../server/services/callCenter/settings.js');
      await q(`DELETE FROM public.platform_call_center_settings`);
      invalidatePlatformCallCenterCache();
      const got = await Promise.all(Array.from({ length: 6 }, () => getPlatformCallCenterSettings(config)));
      expect(got.map((s) => s?.call_center_enabled)).toEqual(Array(6).fill(false));
      expect(await q(`SELECT 1 FROM public.platform_call_center_settings`)).toHaveLength(1);
    });

    it('the default AI topics seeded twice at once are there once', async () => {
      const results = await Promise.all(Array.from({ length: 4 }, () => send('post', '/api/ai-agent/topics/seed-defaults', { workspaceId: ws }, superAdmin)));
      for (const res of results) expectAnswer(res, 200);
      const rows = await q(`SELECT slug FROM public.ai_agent_topics WHERE workspace_id = $1`, [ws]);
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((r) => r.slug)).size).toBe(rows.length);
      expect(results.reduce((n, r) => n + Number(r.body.created), 0)).toBe(rows.length);
    });

    it('two first saves of the notification switches at once both land', async () => {
      const results = await Promise.all([
        send('patch', '/api/notifications/prefs?platform=web', { play_sound: false }),
        send('patch', '/api/notifications/prefs?platform=web', { play_sound: false }),
        send('patch', '/api/notifications/prefs?platform=web', { play_sound: false }),
      ]);
      for (const res of results) expectAnswer(res, 200);
      expect(await q(`SELECT play_sound FROM public.user_notification_prefs WHERE user_id = $1 AND platform = 'web'`, [owner]))
        .toEqual([{ play_sound: false }]);
    });

    it('two first saves of one language of the branding at once both land, a later one keeps the rest', async () => {
      const path = '/api/admin/management/platform-branding-localized';
      const results = await Promise.all(Array.from({ length: 4 }, () => send('put', path, { locale: 'de', meta_title: 'Titel' }, superAdmin)));
      for (const res of results) expectAnswer(res, 200);
      const later = await send('put', path, { locale: 'de', platform_name: 'Marke' }, superAdmin);
      expect(later.body.branding).toMatchObject({ locale: 'de', platform_name: 'Marke', meta_title: 'Titel' });
      expect(await q(`SELECT platform_name, meta_title FROM public.platform_branding_localized WHERE locale = 'de'`))
        .toEqual([{ platform_name: 'Marke', meta_title: 'Titel' }]);
    });

    it("an operator's first two availability changes at once both land", async () => {
      const results = await Promise.all([
        send('patch', '/api/availability', { force_offline: true }),
        send('patch', '/api/availability', { available_when_using_app: false }),
        send('patch', '/api/availability', { force_offline: true }),
      ]);
      for (const res of results) expectAnswer(res, 200);
      expect(await q(`SELECT force_offline, available_when_using_app FROM public.user_availability_prefs WHERE user_id = $1`, [owner]))
        .toEqual([{ force_offline: true, available_when_using_app: false }]);
    });

    it('a visitor who asks for a call twice at once waits once', async () => {
      const session = await one(
        `INSERT INTO public.visitor_sessions (workspace_id, visitor_id) VALUES ($1, 'visitor-1') RETURNING id`, [ws],
      );
      const { enqueueCall } = await import('../../../server/services/calls/queue.js');
      const entries = await Promise.all(Array.from({ length: 4 }, () => enqueueCall(config, {
        workspaceId: ws, channel: 'audio', visitorSessionId: session!.id as string,
      })));
      expect(new Set(entries.map((e) => e.id)).size).toBe(1);
      expect(await q(`SELECT 1 FROM public.call_queue_entries WHERE workspace_id = $1`, [ws])).toHaveLength(1);
    });
  });

  describe('smart rules', () => {
    const base = `/api/workspaces/${ws}/smart-rules`;
    // What the panel's editor sends for a new rule (SmartRuleDraft).
    const draft = {
      name: 'Pricing hint', description: null, status: 'draft', priority: 100, schema_version: 1, published_version: 0,
      trigger_config: { type: 'time_on_page', seconds: 20 },
      audience_config: { match: 'all', conditions: [] },
      content_config: { default_locale: 'en', locales: {} },
      presentation_config: { mode: 'launcher_nudge', action: 'open_chat' },
      schedule_config: {}, frequency_config: { mode: 'once_per_session' }, behavior_config: {},
    };

    it('what the panel sends is saved, an unfinished draft included', async () => {
      const made = await send('post', base, draft);
      expectAnswer(made, 200);
      expect(made.body.rule).toMatchObject({ name: 'Pricing hint', status: 'draft', priority: 100 });
      const url = `${base}/${made.body.rule.id}`;
      const saved = await send('patch', url, { ...made.body.rule, name: 'Pricing', priority: 0, status: 'paused' });
      expectAnswer(saved, 200);
      expect(saved.body.rule).toMatchObject({ name: 'Pricing', priority: 0, status: 'paused' });
      // `active` is reached by publishing only: nothing to write, the rule as it is.
      const nothing = await send('patch', url, { status: 'active' });
      expectAnswer(nothing, 200);
      expect(nothing.body.rule).toMatchObject({ name: 'Pricing', status: 'paused' });
    });

    it('a live rule stays live while its next version is written, and the list says it waits', async () => {
      const ready = { ...draft, content_config: { default_locale: 'en', locales: { en: { title: '', body: 'Need help?', cta_label: '' } } } };
      const url = `${base}/${(await send('post', base, ready)).body.rule.id}`;
      const listed = async () => {
        const res = await send('get', base, undefined);
        expectAnswer(res, 200);
        const rule = (res.body.rules as Array<Record<string, unknown>>).find((r) => url.endsWith(String(r.id)))!;
        expect(Object.keys(rule).filter((k) => /^published_/.test(k)).sort()).toEqual(['published_at', 'published_version']);
        return { status: rule.status, waits: rule.unpublished_changes };
      };
      expect(await listed()).toEqual({ status: 'draft', waits: true });
      expectAnswer(await send('post', `${url}/publish`, {}), 200);
      expect(await listed()).toEqual({ status: 'active', waits: false });
      // The internal name is not something a visitor gets.
      expectAnswer(await send('patch', url, { name: 'Pricing, renamed' }), 200);
      expect(await listed()).toEqual({ status: 'active', waits: false });
      expectAnswer(await send('patch', url, { trigger_config: { type: 'time_on_page', seconds: 40 } }), 200);
      expect(await listed()).toEqual({ status: 'active', waits: true });
      expectAnswer(await send('post', `${url}/publish`, {}), 200);
      expect(await listed()).toEqual({ status: 'active', waits: false });
      expectAnswer(await send('patch', url, { priority: 7 }), 200);
      expect(await listed()).toEqual({ status: 'active', waits: true });
    });

    it.each([
      ['no name', { ...draft, name: undefined }],
      ['a blank name', { ...draft, name: '   ' }],
      ['a name over 80 characters', { ...draft, name: 'x'.repeat(81) }],
      ['a priority that is a word', { ...draft, priority: 'high' }],
      ['a priority out of range', { ...draft, priority: 1001 }],
      ['no priority', { ...draft, priority: null }],
      ['an unknown status', { ...draft, status: 'live' }],
      ['a config that is not an object', { ...draft, trigger_config: null }],
      ['a config that is a list', { ...draft, audience_config: [] }],
      ['a description that is not text', { ...draft, description: { a: 1 } }],
    ])('%s is a 400 and names the field', async (_name, body) => {
      const before = await one(`SELECT count(*)::int AS n FROM public.widget_smart_rules`);
      const res = await send('post', base, body);
      expectAnswer(res, 400, 'validation_failed');
      expect(res.body.issues).toHaveLength(1);
      expect(await one(`SELECT count(*)::int AS n FROM public.widget_smart_rules`)).toEqual(before);
    });

    it('a rule that is not there is a 404, whatever its id looks like', async () => {
      for (const id of [unknown, 'x']) {
        expectAnswer(await send('patch', `${base}/${id}`, { name: 'New' }), 404, 'not_found');
        expectAnswer(await send('patch', `${base}/${id}`, {}), 404, 'not_found');
        expectAnswer(await send('post', `${base}/${id}/publish`, {}), 404, 'not_found');
        expectAnswer(await send('post', `${base}/${id}/unpublish`, {}), 404, 'not_found');
      }
      expectAnswer(await send('delete', `${base}/x`), 200);
    });
  });

  describe('AI nudge settings', () => {
    const url = `/api/workspaces/${ws}/ai-nudge-settings`;
    it('what the panel sends is saved', async () => {
      for (const body of [
        { enabled: true }, { mode: 'active' }, { guidance: null }, { guidance: 'x'.repeat(600) },
        { include_paths: ['/pricing'] }, { exclude_paths: [] }, { max_per_session: 4 }, { cooldown_seconds: 90 },
      ]) expectAnswer(await send('patch', url, body), 200);
      expect(await one(`SELECT enabled, mode, include_paths, max_per_session, cooldown_seconds, length(guidance) AS g FROM public.widget_ai_nudge_settings WHERE workspace_id = $1`, [ws]))
        .toEqual({ enabled: true, mode: 'active', include_paths: ['/pricing'], max_per_session: 4, cooldown_seconds: 90, g: 500 });
    });

    it.each([
      [{ max_per_session: 15 }, 'invalid_max_per_session'], [{ max_per_session: 'two' }, 'invalid_max_per_session'],
      [{ cooldown_seconds: 90_000 }, 'invalid_cooldown_seconds'], [{ cooldown_seconds: null }, 'invalid_cooldown_seconds'],
    ])('%j is a 400 that names the number', async (body, error) => {
      expectAnswer(await send('patch', url, body), 400, error);
    });

    it.each([
      [{ enabled: 'yes' }], [{ enabled: null }], [{ mode: 'loud' }], [{ include_paths: '/pricing' }], [{ guidance: 5 }],
    ])('%j is a 400', async (body) => {
      expectAnswer(await send('patch', url, body), 400, 'invalid_body');
    });
  });

  describe("the platform's AI settings", () => {
    const url = '/api/ai-agent/platform/settings';
    it('what the Super Admin page sends is saved, and keys it does not own are ignored', async () => {
      const res = await send('patch', url, {
        disabled_message: null, ai_proactive_default_mode: 'conservative', ai_proactive_max_per_session_ceiling: 4,
        ai_proactive_min_confidence_floor: 0.6, learning_enabled: true, id: 5, whatever: {},
      }, superAdmin);
      expectAnswer(res, 200);
      expect(res.body.settings).toMatchObject({ ai_proactive_default_mode: 'conservative', ai_proactive_max_per_session_ceiling: 4 });
      expect(Number(res.body.settings.ai_proactive_min_confidence_floor)).toBe(0.6);
    });

    it.each([
      [{ learning_enabled: 'fuzz' }], [{ learning_enabled: null }], [{ ai_proactive_default_mode: 'loud' }],
      [{ max_customer_visible_nav_items: 1e308 }], [{ ai_proactive_max_message_length: 1.5 }],
      [{ ai_proactive_min_confidence_floor: 'high' }], [{ disabled_message: ['x'] }],
    ])('%j is a 400', async (body) => {
      expectAnswer(await send('patch', url, body, superAdmin), 400, 'invalid_body');
    });
  });

  describe('plan overrides and usage corrections', () => {
    it.each([['module', 'moduleKey', 'live_visitors'], ['channel', 'channelKey', 'telegram']])('a %s override', async (kind, key, name) => {
      const url = `/api/plans/admin/overrides/${kind}`;
      const ok = await send('post', url, { workspaceId: ws, [key]: name, enabled: false }, superAdmin);
      expectAnswer(ok, 200);
      expect(ok.body.override).toMatchObject({ workspace_id: ws, enabled: false });
      for (const body of [
        {}, { workspaceId: ws, enabled: true }, { workspaceId: ws, [key]: name }, { workspaceId: 'x', [key]: name, enabled: true },
        { workspaceId: ws, [key]: { a: 1 }, enabled: true }, { workspaceId: ws, [key]: name, enabled: 'maybe' },
        { workspaceId: ws, [key]: name, enabled: true, adminNotes: { a: 1 } },
      ]) expectAnswer(await send('post', url, body, superAdmin), 400);
      expectAnswer(await send('post', url, { workspaceId: unknown, [key]: name, enabled: true }, superAdmin), 404, 'workspace_not_found');
    });

    it('a limit override', async () => {
      const url = '/api/plans/admin/overrides/limit';
      const body = { workspaceId: ws, limitKey: 'max_agents', limitValue: 5 };
      expectAnswer(await send('post', url, body, superAdmin), 200);
      expectAnswer(await send('post', url, { ...body, limitValue: 1e12 }, superAdmin), 400);
      expectAnswer(await send('post', url, { ...body, workspaceId: 'x' }, superAdmin), 400);
      expectAnswer(await send('post', url, { ...body, workspaceId: unknown }, superAdmin), 404, 'workspace_not_found');
    });

    it('a usage correction', async () => {
      const url = '/api/plans/admin/usage/adjust';
      expectAnswer(await send('post', url, { workspaceId: ws, counter: 'messages_count', value: 7, period: '2026-11' }, superAdmin), 200);
      expect(await one(`SELECT messages_count FROM public.workspace_usage_counters WHERE workspace_id = $1 AND period = '2026-11'`, [ws]))
        .toEqual({ messages_count: 7 });
      for (const body of [
        {}, { workspaceId: ws, value: 1 }, { workspaceId: ws, counter: 'messages_count' },
        { workspaceId: ws, counter: 'workspace_id', value: 1 }, { workspaceId: ws, counter: 'messages_count', value: 1.5 },
        { workspaceId: ws, counter: 'messages_count', value: 1e12 }, { workspaceId: ws, counter: 'messages_count', value: 1, period: 'soon' },
      ]) expectAnswer(await send('post', url, body, superAdmin), 400);
      expectAnswer(await send('post', url, { workspaceId: unknown, counter: 'messages_count', value: 1 }, superAdmin), 404, 'workspace_not_found');
    });
  });

  it('a call asked for with a wrong body is a 400', async () => {
    expectAnswer(await send('post', '/api/calls/create', { workspace_id: ws, call_type: 'smoke', context_type: 'internal' }), 400, 'invalid_body');
  });

  it('a department that is not there is a 404', async () => {
    const url = `/api/workspace-departments/${ws}`;
    const [own] = await q(`INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, 'Fallback test') RETURNING id`, [ws]);
    expectAnswer(await send('patch', `${url}/${own.id}`, { cc_fallback_department_id: unknown }), 400, 'fallback_department_not_found');
    for (const id of [unknown, 'x']) {
      expectAnswer(await send('patch', `${url}/${id}`, { name: 'Sales' }), 404, 'department_not_found');
    }
    const made = await send('post', url, { name: 'Sales' });
    expectAnswer(made, 201);
    const renamed = await send('patch', `${url}/${made.body.department.id}`, { name: 'Support' });
    expectAnswer(renamed, 200);
    expect(renamed.body.department.name).toBe('Support');
    // Nothing to change is no error either.
    const same = await send('patch', `${url}/${made.body.department.id}`, {});
    expectAnswer(same, 200);
    expect(same.body.department.name).toBe('Support');
  });

  it('a role that does not exist cannot be removed from a user', async () => {
    const url = `/api/admin/management/users/${owner}/roles`;
    expectAnswer(await send('delete', `${url}/agent`, undefined, superAdmin), 400, 'invalid_role');
    expectAnswer(await send('post', url, { role: 'moderator' }, superAdmin), 200);
    expectAnswer(await send('delete', `${url}/moderator`, undefined, superAdmin), 200);
    expect(await q(`SELECT role FROM public.user_roles WHERE user_id = $1`, [owner])).toEqual([]);
  });

  it("the call center's retired department delete answers like create and update", async () => {
    const res = await send('delete', `/api/call-center/departments/${unknown}?workspaceId=${ws}`);
    expectAnswer(res, 410, 'department_management_moved');
    expect(res.body.manage_url).toBe('/settings/team-departments');
  });

  describe('lists', () => {
    const numbers = [
      'limit=abc&offset=-5&page=99999999999999999999&pageSize=1e9', 'limit=-5&offset=1e30&page=-3&pageSize=-1',
      'limit=1.5&offset=2.5&page=1.5&pageSize=2.5', 'limit=Infinity&offset=Infinity&page=Infinity&pageSize=Infinity',
      'limit=5&limit=6&offset=1&offset=2&page=1&page=2', 'limit=&offset=&page=&pageSize=',
    ];
    const lists: Array<[string, string]> = [
      ['page history', `/api/visitor-intel/${unknown}/page-history?workspace_id=${ws}`],
      ['live visitors', `/api/visitor-intel/live?workspace_id=${ws}`],
      ['ledger', `/api/billing/account/${ws}/ledger?`],
      ['help articles', `/api/knowledge-base/articles?workspaceId=${ws}`],
      ['AI runs', `/api/ai-agent/runs?workspaceId=${ws}`],
      ['learning candidates', `/api/ai-agent/learning-candidates?workspaceId=${ws}`],
      ['knowledge files', `/api/ai-agent/files?workspaceId=${ws}`],
      ['calls', `/api/call-center/calls?workspaceId=${ws}`],
      ['recordings', `/api/call-center/recordings?workspaceId=${ws}`],
    ];
    it.each(lists)('%s: page numbers that cannot be read, or are past any page, are a page all the same', async (_name, path) => {
      // The AI pages are a plan's; a Super Admin passes that.
      const reader = path.startsWith('/api/ai-agent') ? superAdmin : owner;
      for (const query of numbers) expectAnswer(await send('get', `${path}&${query}`, undefined, reader), 200);
    });
    it('a page past the last row is an empty page with the total', async () => {
      await q(
        `INSERT INTO public.billing_account_ledger (workspace_id, currency, amount_minor, kind, balance_after, idempotency_key)
         SELECT $1, 'IRR', 10, 'topup', 10 * n, 'row-' || n FROM generate_series(1, 3) n`, [ws],
      );
      await q(`INSERT INTO public.ai_agent_runs (workspace_id, run_type, status, input_text) SELECT $1, 'auto_reply', 'replied', 'hello ' || n FROM generate_series(1, 3) n`, [ws]);
      const ledger = await send('get', `/api/billing/account/${ws}/ledger?page=9&pageSize=2`);
      expectAnswer(ledger, 200);
      expect(ledger.body).toEqual({ items: [], total: 3, page: 9, pageSize: 2 });
      const second = await send('get', `/api/billing/account/${ws}/ledger?page=2&pageSize=2`);
      expect(second.body).toMatchObject({ total: 3, page: 2 });
      expect(second.body.items).toHaveLength(1);
      const runs = await send('get', `/api/ai-agent/runs?workspaceId=${ws}&page=9&pageSize=2&search=hello&filter=answered`, undefined, superAdmin);
      expectAnswer(runs, 200);
      expect(runs.body).toEqual({ runs: [], total: 3, page: 9, pageSize: 2, totalPages: 2 });
    });
    it('so is one of the Super Admin\'s lists, the regression batches, the AI credit history and the SEO lists', async () => {
      await q(`INSERT INTO public.audit_logs (action, entity_type) SELECT 'past.last.row', 'test' FROM generate_series(1, 3)`);
      const audit = await send('get', '/api/admin/management/audit-logs?action=past.last.row&limit=2&offset=8', undefined, superAdmin);
      expectAnswer(audit, 200);
      expect(audit.body).toMatchObject({ logs: [], total: 3 });
      expect((await send('get', '/api/admin/management/audit-logs?action=past.last.row&limit=2&offset=2', undefined, superAdmin)).body.logs).toHaveLength(1);
      // By the person, by the names the page's words stand for, and by several names at once.
      await q(`INSERT INTO public.audit_logs (action, entity_type, user_id) VALUES ('trail.by.person', 'test', $1), ('trail.by.words', 'test_words', NULL)`, [superAdmin]);
      const found = async (query: string) => {
        const answer = await send('get', `/api/admin/management/audit-logs?${query}`, undefined, superAdmin);
        expectAnswer(answer, 200);
        return (answer.body.logs as Array<{ action: string }>).map((row) => row.action).filter((action) => action.startsWith('trail.')).sort();
      };
      const [person] = await q('SELECT email FROM public.profiles WHERE id = $1', [superAdmin]);
      expect(await found(`limit=200&search=${encodeURIComponent(String(person.email))}`)).toEqual(['trail.by.person']);
      expect(await found('search=no-such-text&searchActions=trail.by.words,trail.by.person')).toEqual(['trail.by.person', 'trail.by.words']);
      expect(await found('search=no-such-text&searchEntityTypes=test_words')).toEqual(['trail.by.words']);
      expect(await found('action=trail.by.words,trail.by.person')).toEqual(['trail.by.person', 'trail.by.words']);
      const recordings = await send('get', '/api/admin/calls/recordings?offset=50&status=on_hold', undefined, superAdmin);
      expectAnswer(recordings, 200);
      expect(recordings.body).toMatchObject({ items: [], total: 0, offset: 50 });
      const history = await send('get', `/api/ai-billing/workspaces/${ws}/history?offset=20`);
      expectAnswer(history, 200);
      expect(history.body).toMatchObject({ entries: [], total: 0 });

      const past = { limit: 2, offset: 40 };
      const keywords = await import('../../../server/services/seo/keywordResearchService.js');
      const site = randomUUID();
      const crawl = await import('../../../server/services/seo/crawlService.js');
      const backlinks = await import('../../../server/services/seo/backlinkService.js');
      const ranks = await import('../../../server/services/seo/rankTrackingService.js');
      const explorer = await import('../../../server/services/seo/siteExplorerService.js');
      const { listRegressionBatches } = await import('../../../server/services/ai-agent/regressionRunner.js');
      const { listEmailSuppressions } = await import('../../../server/services/email/suppressions.js');
      const empty = await Promise.all([
        crawl.listCrawlsForSite(config, ws, site, past),
        backlinks.listBacklinkScansForSite(config, ws, site, past),
        backlinks.listBacklinks(config, ws, site, past),
        keywords.listKeywordResearchRunsForSite(config, ws, site, past),
        keywords.listKeywordResults(config, ws, site, past),
        ranks.listTrackedKeywordsForSite(config, ws, site, past),
        explorer.listExplorerBacklinks(config, ws, site, past),
        explorer.listExplorerKeywords(config, ws, site, past),
        explorer.listExplorerCompetitors(config, ws, site, past),
        listRegressionBatches(config, ws, past),
        listEmailSuppressions(config, past),
      ]);
      for (const list of empty) expect(list.total).toBe(0);
    }, 60_000); // The services load on their first import.
    it('AI runs without a page: the limit alone', async () => {
      for (const limit of ['abc', '-5', '0', '1e30']) {
        expectAnswer(await send('get', `/api/ai-agent/runs?workspaceId=${ws}&limit=${limit}`, undefined, superAdmin), 200);
      }
    });
    it('a status that does not exist is a 400 where the status is a fixed set', async () => {
      expectAnswer(await send('get', `/api/call-center/calls?workspaceId=${ws}&status=%27`), 400, 'invalid_status');
      expectAnswer(await send('get', `/api/knowledge-base/articles?workspaceId=${ws}&status=%27`), 400, 'invalid_status');
      for (const status of ['pending', 'active', 'ended', 'missed']) {
        expectAnswer(await send('get', `/api/call-center/calls?workspaceId=${ws}&status=${status}`), 200);
      }
      for (const status of ['all', 'draft', 'published', 'archived']) {
        expectAnswer(await send('get', `/api/knowledge-base/articles?workspaceId=${ws}&status=${status}`), 200);
      }
    });
    it("the inbox's status is `all` or statuses the database knows", async () => {
      const list = (status: string) => send('get', `/api/conversations?workspace_id=${ws}&status=${encodeURIComponent(status)}`);
      for (const status of ["'", 'open,live', ',', 'all,open']) expectAnswer(await list(status), 400, 'Invalid query');
      for (const status of ['', 'all', 'open', 'resolved', 'resolved,closed', 'open, pending,resolved', 'open,']) expectAnswer(await list(status), 200);
    });
    it('the two fixed sets are the database\'s', async () => {
      const { LIVE_CALL_STATES, TERMINAL_CALL_STATES } = await import('../../../server/services/calls/callStateGuards.js');
      const { KB_ARTICLE_STATUSES } = await import('../../../server/routes/knowledgeBase.js');
      const labels = async (type: string) => (await q(
        `SELECT enumlabel FROM pg_enum WHERE enumtypid = ('public.' || $1)::regtype ORDER BY 1`, [type],
      )).map((r) => r.enumlabel);
      expect([...LIVE_CALL_STATES, ...TERMINAL_CALL_STATES].sort()).toEqual(await labels('call_state'));
      expect([...KB_ARTICLE_STATUSES].sort()).toEqual(await labels('article_status'));
    });
  });

  it('a plan with the slug of another plan is a 409 that says so, created or renamed', async () => {
    const plan = (slug: string) => ({ name: 'Plan', slug, prices: { IRR: { monthly: 1_000_000 } } });
    expectAnswer(await send('post', '/api/plans/admin', plan('slug_one'), superAdmin), 200);
    const other = await send('post', '/api/plans/admin', plan('slug_two'), superAdmin);
    expectAnswer(await send('post', '/api/plans/admin', plan('slug_one'), superAdmin), 409, 'slug_taken');
    expectAnswer(await send('put', `/api/plans/admin/${other.body.plan.id}`, { slug: 'slug_one' }, superAdmin), 409, 'slug_taken');
    expect(await q(`SELECT slug FROM public.billing_plans WHERE slug LIKE 'slug\\_%' ORDER BY slug`)).toEqual([{ slug: 'slug_one' }, { slug: 'slug_two' }]);
  });

  it('purging the CDN when there is none says so', async () => {
    const res = await send('post', '/api/cdn/purge', { workspaceId: ws, paths: [`/workspace/${ws}/a.png`] });
    expectAnswer(res, 409, 'No CDN provider configured');
    expect(res.body).toMatchObject({ success: false, code: 'no_cdn_provider' });
  });

  it('warm-geo: numbers that cannot be read are a 400 and start no cooldown', async () => {
    const url = '/api/visitor-intel/warm-geo';
    for (const body of [{ lookback_days: { a: 1 } }, { lookback_days: 'soon' }, { limit: [{ a: 1 }] }, { lookback_days: '9'.repeat(400), limit: 'x' }]) {
      expectAnswer(await send('post', url, { workspace_id: ws, ...body }), 400, 'invalid_body');
    }
    expectAnswer(await send('post', url, { workspace_id: ws, lookback_days: 7, limit: 100, force: false }), 200);
  });

  it('a workspace without a branding row reads the defaults, and its first save writes the row', async () => {
    const url = `/api/workspaces/${ws}/branding`;
    const row = () => q(`SELECT workspace_id, support_email, primary_color FROM public.workspace_branding WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.workspace_branding WHERE workspace_id = $1`, [ws]);
    const read = await send('get', url);
    expectAnswer(read, 200);
    expect(read.body.branding).toMatchObject({ workspace_id: ws, primary_color: '#3B82F6', logo_url: null, contact_info: {} });
    expect(await row()).toEqual([]);
    // The row is the route's workspace, whatever the body names.
    const saved = await send('patch', url, { support_email: 'help@example.com', workspace_id: unknown });
    expectAnswer(saved, 200);
    expect(await row()).toEqual([{ workspace_id: ws, support_email: 'help@example.com', primary_color: '#3B82F6' }]);
    // The defaults read before are the new row's own.
    expect(saved.body.branding).toMatchObject({ ...read.body.branding, support_email: 'help@example.com' });
    expectAnswer(await send('patch', url, { primary_color: '#112233' }), 200);
    expect(await row()).toEqual([{ workspace_id: ws, support_email: 'help@example.com', primary_color: '#112233' }]);
  });
});
