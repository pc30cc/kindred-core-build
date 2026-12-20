// @vitest-environment node
/**
 * GET/PUT /api/onboarding (server/routes/onboarding.ts; migration 309;
 * docs/operations/ONBOARDING_GUIDE.md), the real route over an in-memory
 * database.
 *
 * Proven: before 309 the GET reads "no guide" and the PUT is 409; the
 * brand's switch (the platform flag `onboarding_guide`) off or missing reads
 * as off and nothing else is read; a person with no row has never finished
 * the tour, a backfilled one is `preexisting`; the checklist is only for the
 * workspace's owner or an admin, its ticks read live from the workspace's
 * data (and a failed read is "not done"); every write is the caller's own
 * row, validated (known goals and tips only, each once), and closing the
 * checklist is per workspace, only one the person belongs to.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  missing: new Set<string>(),
  failing: new Set<string>(),
  reads: [] as string[],
  user: 'u-owner' as string | null,
}));

function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let max = Infinity;
      const rows = () => (state.tables[table] ??= []);
      const run = () => {
        state.reads.push(table);
        if (state.missing.has(table)) return { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } };
        if (state.failing.has(table)) return { data: null, error: { code: 'XX000', message: `${table} unavailable` } };
        return { data: structuredClone(rows().filter((r) => filters.every((f) => f(r)))).slice(0, max), error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
        is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
        not: (c: string, op: string, v: unknown) => {
          if (op === 'is' && v === null) filters.push((r) => (r[c] ?? null) !== null);
          return b;
        },
        limit: (n: number) => { max = n; return b; },
        maybeSingle: async () => { const o = run(); return { data: (o.data as Row[] | null)?.[0] ?? null, error: o.error }; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
        upsert: async (row: Row, opts?: { onConflict?: string }) => {
          if (state.missing.has(table)) return run();
          const key = opts?.onConflict ?? 'id';
          const i = rows().findIndex((r) => r[key] === row[key]);
          if (i >= 0) rows()[i] = { ...rows()[i], ...row }; else rows().push({ ...row });
          return { data: null, error: null };
        },
      };
      return b;
    },
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requireUser: async (_req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
    if (!state.user) { res.status(401).json({ error: 'Unauthorized' }); return null; }
    return state.user;
  },
  authorizeWorkspaceAccessFor: async (
    _req: unknown,
    res: { status: (n: number) => { json: (b: unknown) => void } },
    userId: string,
    workspaceId: string,
  ) => {
    const member = (state.tables.workspace_members ?? []).find((m) => m.workspace_id === workspaceId && m.user_id === userId);
    if (!member) { res.status(403).json({ error: 'Not a workspace member' }); return null; }
    return { userId, isAdmin: false, role: member.role };
  },
}));

const { onboardingRouter } = await import('../../../server/routes/onboarding.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/onboarding', onboardingRouter);

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';

function flag(enabled: boolean): Row {
  return { id: 'f1', workspace_id: null, key: 'onboarding_guide', enabled };
}

beforeEach(() => {
  state.tables = {
    user_onboarding: [],
    feature_flags: [flag(true), { id: 'f2', workspace_id: WS, key: 'onboarding_guide', enabled: false }],
    workspace_members: [
      { workspace_id: WS, user_id: 'u-owner', role: 'owner', suspended_at: null },
      { workspace_id: WS, user_id: 'u-agent', role: 'agent', suspended_at: null },
    ],
  };
  state.missing = new Set();
  state.failing = new Set();
  state.reads = [];
  state.user = 'u-owner';
});

const get = (q = `?workspaceId=${WS}`) => request(app).get(`/api/onboarding${q}`);
const put = (body: unknown) => request(app).put('/api/onboarding').send(body as object);
const stored = (user = 'u-owner') => state.tables.user_onboarding.find((r) => r.user_id === user);

describe('GET /api/onboarding', () => {
  it('before 309: no guide, and no other read', async () => {
    state.missing.add('user_onboarding');
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: false, enabled: false, checklist: null, tour: { outcome: null } });
    expect(state.reads).toEqual(['user_onboarding']);
  });

  it('the brand switch off, or its flag missing, reads as off: nothing else is read', async () => {
    state.tables.feature_flags = [flag(false)];
    let res = await get();
    expect(res.body).toMatchObject({ available: true, enabled: false, checklist: null });
    state.tables.feature_flags = [{ id: 'f2', workspace_id: WS, key: 'onboarding_guide', enabled: true }];
    state.reads = [];
    res = await get();
    expect(res.body).toMatchObject({ available: true, enabled: false });
    expect(state.reads).toEqual(['user_onboarding', 'feature_flags']);
  });

  it('a person with no row has never finished the tour; a backfilled one is preexisting', async () => {
    let res = await get('');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: true, enabled: true, tour: { outcome: null, version: 1 }, goals: [], tipsSeen: [], role: null, checklist: null });
    state.tables.user_onboarding.push({ user_id: 'u-owner', tour_outcome: 'preexisting', tour_version: 1, goals: [], tips_seen: [], checklist_hidden: [] });
    res = await get('');
    expect(res.body.tour.outcome).toBe('preexisting');
  });

  it('refuses a malformed workspace id and an anonymous caller', async () => {
    expect((await get('?workspaceId=nope')).status).toBe(400);
    state.user = null;
    expect((await get()).status).toBe(401);
  });

  it('the checklist is for the owner or an admin only, never for an agent or a non-member', async () => {
    let res = await get();
    expect(res.body.role).toBe('owner');
    expect(res.body.checklist).toEqual({ hidden: false, steps: { widget: false, channel: false, kb: false, ai: false, team: true } });
    state.user = 'u-agent';
    res = await get();
    expect(res.body.role).toBe('agent');
    expect(res.body.checklist).toBeNull();
    state.user = 'u-stranger';
    res = await get();
    expect(res.body.role).toBeNull();
    expect(res.body.checklist).toBeNull();
    state.tables.workspace_members.push({ workspace_id: WS, user_id: 'u-admin', role: 'admin', suspended_at: '2026-12-01T00:00:00Z' });
    state.user = 'u-admin';
    expect((await get()).body.checklist).toBeNull();
  });

  it('ticks follow the workspace data, each only for what really happened', async () => {
    state.tables.workspace_members = state.tables.workspace_members.filter((m) => m.user_id === 'u-owner');
    const steps = async () => (await get()).body.checklist.steps;
    expect(await steps()).toEqual({ widget: false, channel: false, kb: false, ai: false, team: false });

    state.tables.conversations = [{ id: 'c1', workspace_id: WS, visitor_session_id: null }];
    state.tables.channel_integrations = [{ id: 'ch1', workspace_id: WS, status: 'pending' }];
    state.tables.knowledge_base_articles = [{ id: 'a1', workspace_id: WS, status: 'draft' }];
    state.tables.ai_agent_settings = [{ id: 's1', workspace_id: WS, enabled: false }];
    state.tables.workspace_invitations = [{ id: 'i1', workspace_id: WS, revoked_at: '2026-12-01T00:00:00Z' }];
    state.tables.visitor_sessions = [{ id: 'v0', workspace_id: OTHER_WS }];
    expect(await steps()).toEqual({ widget: false, channel: false, kb: false, ai: false, team: false });

    state.tables.conversations.push({ id: 'c2', workspace_id: WS, visitor_session_id: 'v9' });
    state.tables.channel_integrations.push({ id: 'ch2', workspace_id: WS, status: 'connected' });
    state.tables.knowledge_base_articles.push({ id: 'a2', workspace_id: WS, status: 'published' });
    state.tables.ai_agent_settings[0].enabled = true;
    state.tables.workspace_invitations.push({ id: 'i2', workspace_id: WS, revoked_at: null });
    expect(await steps()).toEqual({ widget: true, channel: true, kb: true, ai: true, team: true });

    state.tables.conversations = [];
    state.tables.visitor_sessions.push({ id: 'v1', workspace_id: WS });
    expect((await steps()).widget).toBe(true);
  });

  it('a failed read shows its step as not done, the rest as they are', async () => {
    state.tables.knowledge_base_articles = [{ id: 'a2', workspace_id: WS, status: 'published' }];
    state.tables.ai_agent_settings = [{ id: 's1', workspace_id: WS, enabled: true }];
    state.failing.add('knowledge_base_articles');
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.checklist.steps).toMatchObject({ kb: false, ai: true });
  });

  it('a failed read of the person\'s own row is a 500, never "new person"', async () => {
    state.failing.add('user_onboarding');
    expect((await get()).status).toBe(500);
  });
});

describe('PUT /api/onboarding', () => {
  it('before 309: 409 migration_required', async () => {
    state.missing.add('user_onboarding');
    const res = await put({ action: 'tour', outcome: 'completed' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('migration_required');
  });

  it('records how the tour ended, with the goals, on the caller\'s own row', async () => {
    const res = await put({ action: 'tour', outcome: 'completed', goals: ['calls', 'chat'] });
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ tour_outcome: 'completed', tour_version: 1, goals: ['chat', 'calls'] });
    expect(typeof stored()?.tour_finished_at).toBe('string');
    expect(state.tables.user_onboarding).toHaveLength(1);
    const view = (await get()).body;
    expect(view.tour.outcome).toBe('completed');
    expect(view.goals).toEqual(['chat', 'calls']);
  });

  it('the tour can record the one-time tips it covered', async () => {
    await put({ action: 'tour', outcome: 'skipped', tips: ['ai_unlocked'] });
    expect(stored()).toMatchObject({ tour_outcome: 'skipped', tips_seen: ['ai_unlocked'] });
    expect((await put({ action: 'tour', outcome: 'completed', tips: ['nope'] })).status).toBe(400);
  });

  it('a replay by an existing account ends like anyone else\'s', async () => {
    state.tables.user_onboarding.push({ user_id: 'u-owner', tour_outcome: 'preexisting', tour_version: 1, goals: [], tips_seen: [], checklist_hidden: [] });
    await put({ action: 'tour', outcome: 'skipped' });
    expect(stored()?.tour_outcome).toBe('skipped');
  });

  it('validates: known outcomes, goals and tips only', async () => {
    expect((await put({ action: 'tour', outcome: 'preexisting' })).status).toBe(400);
    expect((await put({ action: 'goals', goals: ['chat', 'crypto'] })).status).toBe(400);
    expect((await put({ action: 'tip', tip: 'anything' })).status).toBe(400);
    expect((await put({ action: 'nope' })).status).toBe(400);
    expect(state.tables.user_onboarding).toHaveLength(0);
  });

  it('goals replace the earlier ones; a tip is kept once', async () => {
    await put({ action: 'goals', goals: ['ai'] });
    await put({ action: 'goals', goals: ['channels', 'chat', 'chat'] });
    expect(stored()?.goals).toEqual(['chat', 'channels']);
    await put({ action: 'tip', tip: 'ai_unlocked' });
    await put({ action: 'tip', tip: 'ai_unlocked' });
    expect(stored()?.tips_seen).toEqual(['ai_unlocked']);
    expect(stored()?.tour_outcome).toBeNull();
  });

  it('closing the checklist is per workspace, and only in a workspace the person belongs to', async () => {
    expect((await put({ action: 'checklist', workspaceId: WS, hidden: true })).status).toBe(200);
    expect((await get()).body.checklist.hidden).toBe(true);
    expect((await put({ action: 'checklist', workspaceId: OTHER_WS, hidden: true })).status).toBe(403);
    expect(stored()?.checklist_hidden).toEqual([WS]);
    await put({ action: 'checklist', workspaceId: WS, hidden: false });
    expect((await get()).body.checklist.hidden).toBe(false);
  });
});
