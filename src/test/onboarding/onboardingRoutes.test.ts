// @vitest-environment node
/**
 * GET/PUT /api/onboarding (server/routes/onboarding.ts; migration 309;
 * docs/operations/ONBOARDING_GUIDE.md), the real route over an in-memory
 * database. (The same route on a real database, the whole chain:
 * src/test/integration/onboardingGuide309.pg.test.ts.)
 *
 * Proven: before 309 the GET reads "no guide" and the PUT is 409; the
 * brand's switch (the platform flag `onboarding_guide`) off or missing reads
 * as off and nothing else is read; a person with no row has never finished
 * the tour, a backfilled one is `preexisting`; the checklist is only for the
 * workspace's owner or an admin (not one whose seat the plan paused), its
 * ticks read live from the workspace's data only once it can show (after the
 * tour, not closed there), a mailbox is not a messenger, and a failed read
 * is "not done"; every write is the caller's own row, validated (known goals
 * and tips only, each once), only the columns its action owns, guarded by
 * the row's `updated_at` (a save that raced another is read again and
 * merged; one that keeps losing answers 503); a skip never undoes a finished
 * tour; a save with nothing to change writes nothing; closing the checklist
 * is per workspace, only one the person belongs to; a Super Admin signed in
 * as the person (a live session of a platform admin parked in the browser,
 * not a leftover of the person's own) is flagged and saves nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  missing: new Set<string>(),
  failing: new Set<string>(),
  reads: [] as string[],
  writes: [] as string[],
  user: 'u-owner' as string | null,
  /** `${workspaceId}:${userId}` of the seats the plan has paused. */
  seatLocked: new Set<string>(),
  /** Runs as a guarded update arrives, before it is applied: another tab's save in between. */
  beforeUpdate: null as null | ((table: string) => void),
  stamps: 0,
  /** Live sessions, token → user. */
  sessions: new Map<string, string>(),
  /** Platform admins (has_role admin). */
  admins: new Set<string>(),
  /** The sessions table cannot be read (the real lookup answers null, or throws when asked to). */
  sessionsDown: false,
  /** The platform-admin lookup (has_role) fails. */
  adminsDown: false,
}));

/** A timestamp as PostgreSQL returns one, to the microsecond. */
function pgStamp(): string {
  state.stamps += 1;
  return `2026-12-20T10:00:00.${String(state.stamps).padStart(6, '0')}+00:00`;
}

/** The columns' defaults (309), for a row the fake inserts. */
const DEFAULTS: Record<string, () => Row> = {
  user_onboarding: () => ({
    tour_outcome: null,
    tour_version: 1,
    tour_finished_at: null,
    goals: [],
    tips_seen: [],
    checklist_hidden: [],
    updated_at: pgStamp(),
  }),
};

function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let max = Infinity;
      let patch: Row | null = null;
      const rows = () => (state.tables[table] ??= []);
      const run = () => {
        (patch ? state.writes : state.reads).push(table);
        if (state.missing.has(table)) return { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } };
        if (state.failing.has(table)) return { data: null, error: { code: 'XX000', message: `${table} unavailable` } };
        if (patch) {
          state.beforeUpdate?.(table);
          const hit = rows().filter((r) => filters.every((f) => f(r)));
          for (const r of hit) Object.assign(r, structuredClone(patch));
          return { data: structuredClone(hit), error: null };
        }
        return { data: structuredClone(rows().filter((r) => filters.every((f) => f(r)))).slice(0, max), error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
        in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
        is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
        not: (c: string, op: string, v: unknown) => {
          if (op === 'is' && v === null) filters.push((r) => (r[c] ?? null) !== null);
          return b;
        },
        limit: (n: number) => { max = n; return b; },
        maybeSingle: async () => { const o = run(); return { data: (o.data as Row[] | null)?.[0] ?? null, error: o.error }; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
        update: (values: Row) => { patch = values; return b; },
        upsert: async (row: Row, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
          state.writes.push(`${table}:upsert`);
          if (state.missing.has(table)) return { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } };
          const key = opts?.onConflict ?? 'id';
          const i = rows().findIndex((r) => r[key] === row[key]);
          if (i >= 0) {
            if (!opts?.ignoreDuplicates) rows()[i] = { ...rows()[i], ...row };
          } else {
            rows().push({ ...(DEFAULTS[table]?.() ?? {}), ...row });
          }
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
  isSeatLocked: async (_config: unknown, workspaceId: string, userId: string) => state.seatLocked.has(`${workspaceId}:${userId}`),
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

vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_config: unknown, token: string, opts: { throwOnReadError?: boolean } = {}) => {
    if (state.sessionsDown) {
      if (opts.throwOnReadError) throw new Error('auth_sessions read failed');
      return null;
    }
    const userId = state.sessions.get(token);
    return userId ? { userId, email: `${userId}@test.local` } : null;
  },
}));
vi.mock('../../../server/middleware/adminBypass.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/middleware/adminBypass.js')>()),
  isGlobalAdmin: async (_config: unknown, userId: string) => !state.adminsDown && state.admins.has(userId),
  isGlobalAdminOrThrow: async (_config: unknown, userId: string) => {
    if (state.adminsDown) throw new Error('has_role failed');
    return state.admins.has(userId);
  },
}));

const { onboardingRouter } = await import('../../../server/routes/onboarding.js');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/onboarding', onboardingRouter);

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';
/** A platform admin's own session, parked while they are signed in as the person. */
const IMPERSONATING = 'gs_impersonator=parked-admin-token';

/** The workspace's data the checklist's ticks are read from. */
const PROBED = ['visitor_sessions', 'conversations', 'channel_integrations', 'knowledge_base_articles', 'ai_agent_settings', 'workspace_invitations'];

function flag(enabled: boolean): Row {
  return { id: 'f1', workspace_id: null, key: 'onboarding_guide', enabled };
}

/** The person's stored row, with 309's defaults. */
function seed(user: string, fields: Row = {}): Row {
  const row = { ...DEFAULTS.user_onboarding(), user_id: user, ...fields };
  state.tables.user_onboarding.push(row);
  return row;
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
  state.writes = [];
  state.user = 'u-owner';
  state.seatLocked = new Set();
  state.beforeUpdate = null;
  state.stamps = 0;
  state.sessions = new Map([['parked-admin-token', 'u-platform-admin'], ['own-token', 'u-owner']]);
  state.admins = new Set(['u-platform-admin']);
  state.sessionsDown = false;
  state.adminsDown = false;
});

const get = (q = `?workspaceId=${WS}`) => request(app).get(`/api/onboarding${q}`);
const put = (body: unknown) => request(app).put('/api/onboarding').send(body as object);
const stored = (user = 'u-owner') => state.tables.user_onboarding.find((r) => r.user_id === user);
const updates = () => state.writes.filter((w) => w === 'user_onboarding').length;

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
    expect(res.body).toMatchObject({
      available: true,
      enabled: true,
      impersonated: false,
      tour: { outcome: null, version: 1 },
      goals: [],
      tipsSeen: [],
      role: null,
      checklist: null,
    });
    seed('u-owner', { tour_outcome: 'preexisting' });
    res = await get('');
    expect(res.body.tour.outcome).toBe('preexisting');
  });

  it('every answer is uncached: the view, the switch off, before 309, a refusal', async () => {
    expect((await get()).headers['cache-control']).toBe('no-store');
    expect((await get('?workspaceId=nope')).headers['cache-control']).toBe('no-store');
    state.tables.feature_flags = [flag(false)];
    expect((await get()).headers['cache-control']).toBe('no-store');
    state.missing.add('user_onboarding');
    expect((await get()).headers['cache-control']).toBe('no-store');
    state.user = null;
    expect((await get()).headers['cache-control']).toBe('no-store');
  });

  it('refuses a malformed workspace id and an anonymous caller', async () => {
    expect((await get('?workspaceId=nope')).status).toBe(400);
    state.user = null;
    expect((await get()).status).toBe(401);
  });

  it('the checklist is for the owner or an admin only, never for an agent or a non-member', async () => {
    seed('u-owner', { tour_outcome: 'completed' });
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

  it('a member whose seat the plan paused reads as no member: no run over the notice, no checklist', async () => {
    state.tables.workspace_members.push({ workspace_id: WS, user_id: 'u-admin', role: 'admin', suspended_at: null });
    seed('u-admin', { tour_outcome: 'completed' });
    state.user = 'u-admin';
    expect((await get()).body).toMatchObject({ role: 'admin', checklist: { hidden: false } });
    state.seatLocked.add(`${WS}:u-admin`);
    expect((await get()).body).toMatchObject({ role: null, checklist: null });
    // The owner's seat is never paused.
    state.seatLocked.add(`${WS}:u-owner`);
    state.user = 'u-owner';
    expect((await get()).body.role).toBe('owner');
  });

  it('nothing of the workspace is read before the tour ends, nor where the checklist is closed', async () => {
    const probed = () => state.reads.filter((t) => PROBED.includes(t));
    let res = await get();
    // Not read: null, never "nothing done".
    expect(res.body.checklist).toEqual({ hidden: false, steps: null });
    expect(probed()).toEqual([]);

    const row = seed('u-owner', { tour_outcome: 'preexisting' });
    await get();
    expect(probed()).toEqual([]);

    Object.assign(row, { tour_outcome: 'skipped', checklist_hidden: [WS] });
    res = await get();
    expect(res.body.checklist).toEqual({ hidden: true, steps: null });
    expect(probed()).toEqual([]);

    row.checklist_hidden = [OTHER_WS];
    await get();
    expect(probed().sort()).toEqual([...PROBED].sort());
  });

  it('a widget that recorded a visitor answers alone: the conversations are not read', async () => {
    seed('u-owner', { tour_outcome: 'completed' });
    state.tables.visitor_sessions = [{ id: 'v1', workspace_id: WS }];
    expect((await get()).body.checklist.steps.widget).toBe(true);
    expect(state.reads).not.toContain('conversations');
  });

  it('ticks follow the workspace data, each only for what really happened', async () => {
    seed('u-owner', { tour_outcome: 'completed' });
    state.tables.workspace_members = state.tables.workspace_members.filter((m) => m.user_id === 'u-owner');
    const steps = async () => (await get()).body.checklist.steps;
    expect(await steps()).toEqual({ widget: false, channel: false, kb: false, ai: false, team: false });

    state.tables.conversations = [{ id: 'c1', workspace_id: WS, visitor_session_id: null }];
    state.tables.channel_integrations = [
      { id: 'ch1', workspace_id: WS, provider: 'telegram', status: 'pending' },
      // A mailbox is connected, but the step is about messengers.
      { id: 'ch0', workspace_id: WS, provider: 'gmail', status: 'connected' },
    ];
    state.tables.knowledge_base_articles = [{ id: 'a1', workspace_id: WS, status: 'draft' }];
    state.tables.ai_agent_settings = [{ id: 's1', workspace_id: WS, enabled: false }];
    state.tables.workspace_invitations = [{ id: 'i1', workspace_id: WS, revoked_at: '2026-12-01T00:00:00Z' }];
    state.tables.visitor_sessions = [{ id: 'v0', workspace_id: OTHER_WS }];
    expect(await steps()).toEqual({ widget: false, channel: false, kb: false, ai: false, team: false });

    state.tables.conversations.push({ id: 'c2', workspace_id: WS, visitor_session_id: 'v9' });
    state.tables.channel_integrations.push({ id: 'ch2', workspace_id: WS, provider: 'whatsapp', status: 'connected' });
    state.tables.knowledge_base_articles.push({ id: 'a2', workspace_id: WS, status: 'published' });
    state.tables.ai_agent_settings[0].enabled = true;
    state.tables.workspace_invitations.push({ id: 'i2', workspace_id: WS, revoked_at: null });
    expect(await steps()).toEqual({ widget: true, channel: true, kb: true, ai: true, team: true });

    state.tables.conversations = [];
    state.tables.visitor_sessions.push({ id: 'v1', workspace_id: WS });
    expect((await steps()).widget).toBe(true);
  });

  it('a failed read shows its step as not done, the rest as they are', async () => {
    seed('u-owner', { tour_outcome: 'completed' });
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

  it('a Super Admin signed in as the person ("Login as user") is flagged', async () => {
    expect((await get()).body.impersonated).toBe(false);
    expect((await get().set('Cookie', IMPERSONATING)).body.impersonated).toBe(true);
    expect((await get().set('Cookie', 'gs_impersonator=')).body.impersonated).toBe(false);
  });

  it('a leftover cookie is not an impersonation: the person\'s own session, a dead one, or no platform admin\'s', async () => {
    // An admin's lapsed impersonation, then signed in as themselves.
    expect((await get().set('Cookie', 'gs_impersonator=own-token')).body.impersonated).toBe(false);
    expect((await get().set('Cookie', 'gs_impersonator=expired-token')).body.impersonated).toBe(false);
    state.admins.clear();
    expect((await get().set('Cookie', IMPERSONATING)).body.impersonated).toBe(false);
  });

  it('a session lookup that fails counts as an impersonation: no run by itself', async () => {
    state.sessionsDown = true;
    expect((await get().set('Cookie', IMPERSONATING)).body.impersonated).toBe(true);
    // Without the cookie nothing is looked up.
    expect((await get()).body.impersonated).toBe(false);
  });

  it("a platform-admin lookup that fails counts as an impersonation too, never as \"not an admin\"", async () => {
    state.adminsDown = true;
    expect((await get().set('Cookie', IMPERSONATING)).body.impersonated).toBe(true);
    expect((await get()).body.impersonated).toBe(false);
  });

  it("a failed read of the brand's switch or of the person's seat is a 500, never \"off\" or \"no seat\"", async () => {
    seed('u-owner', { tour_outcome: 'completed' });
    state.failing.add('feature_flags');
    expect((await get()).status).toBe(500);
    state.failing.delete('feature_flags');
    state.failing.add('workspace_members');
    expect((await get()).status).toBe(500);
    state.failing.delete('workspace_members');
    expect((await get()).status).toBe(200);
  });
});

describe('PUT /api/onboarding', () => {
  it('before 309: 409 migration_required (a Super Admin signed in as the person is answered, never saved)', async () => {
    state.missing.add('user_onboarding');
    const res = await put({ action: 'tour', outcome: 'completed' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('migration_required');
    const looking = await put({ action: 'tour', outcome: 'completed' }).set('Cookie', IMPERSONATING);
    expect(looking.status).toBe(200);
    expect(looking.body).toEqual({ ok: true, saved: false });
  });

  it('records how the tour ended, with the goals, on the caller\'s own row', async () => {
    const res = await put({ action: 'tour', outcome: 'completed', goals: ['calls', 'chat'] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, saved: true });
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
    seed('u-owner', { tour_outcome: 'preexisting' });
    await put({ action: 'tour', outcome: 'skipped' });
    expect(stored()?.tour_outcome).toBe('skipped');
  });

  it('a skip never undoes a finished tour (a stale tab, a replay put off): its goals stay, new tips are kept', async () => {
    seed('u-owner', { tour_outcome: 'completed', tour_finished_at: '2026-12-01T00:00:00Z', goals: ['chat'] });
    let res = await put({ action: 'tour', outcome: 'skipped', goals: ['calls'] });
    expect(res.body).toEqual({ ok: true, saved: true });
    expect(updates()).toBe(0);
    res = await put({ action: 'tour', outcome: 'skipped', tips: ['ai_unlocked'] });
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ tour_outcome: 'completed', tour_finished_at: '2026-12-01T00:00:00Z', goals: ['chat'], tips_seen: ['ai_unlocked'] });
    // A replay finished again is still recorded.
    await put({ action: 'tour', outcome: 'completed', goals: ['ai'] });
    expect(stored()).toMatchObject({ tour_outcome: 'completed', goals: ['ai'] });
  });

  it('validates: known outcomes, goals and tips only', async () => {
    expect((await put({ action: 'tour', outcome: 'preexisting' })).status).toBe(400);
    expect((await put({ action: 'goals', goals: ['chat', 'crypto'] })).status).toBe(400);
    expect((await put({ action: 'tip', tip: 'anything' })).status).toBe(400);
    expect((await put({ action: 'nope' })).status).toBe(400);
    expect(state.tables.user_onboarding).toHaveLength(0);
  });

  it('goals replace the earlier ones; a tip is kept once, and a save with nothing new writes nothing', async () => {
    await put({ action: 'goals', goals: ['ai'] });
    await put({ action: 'goals', goals: ['channels', 'chat', 'chat'] });
    expect(stored()?.goals).toEqual(['chat', 'channels']);
    // The same goals again (the welcome's quiet save, then the tour's end): nothing written.
    const unchanged = updates();
    expect((await put({ action: 'goals', goals: ['channels', 'chat'] })).body).toEqual({ ok: true, saved: true });
    expect(updates()).toBe(unchanged);
    await put({ action: 'tip', tip: 'ai_unlocked' });
    const before = updates();
    const again = await put({ action: 'tip', tip: 'ai_unlocked' });
    expect(again.body).toEqual({ ok: true, saved: true });
    expect(updates()).toBe(before);
    expect(stored()?.tips_seen).toEqual(['ai_unlocked']);
    expect(stored()?.tour_outcome).toBeNull();
  });

  it('every save writes only its own columns, and moves the guard', async () => {
    const row = seed('u-owner', { tour_outcome: 'completed', goals: ['chat'], checklist_hidden: [OTHER_WS] });
    const guard = row.updated_at as string;
    await put({ action: 'tip', tip: 'ai_unlocked' });
    expect(stored()).toMatchObject({ tour_outcome: 'completed', goals: ['chat'], checklist_hidden: [OTHER_WS], tips_seen: ['ai_unlocked'] });
    expect(stored()?.updated_at).not.toBe(guard);
    expect(Date.parse(stored()?.updated_at as string)).toBeGreaterThan(Date.parse(guard));
  });

  it('a save that raced another tab\'s is read again and merged: neither undoes the other', async () => {
    seed('u-owner', { tour_outcome: 'completed' });
    let raced = false;
    state.beforeUpdate = () => {
      if (raced) return;
      raced = true;
      // Another tab closed the checklist in another workspace in between.
      Object.assign(stored()!, { checklist_hidden: [OTHER_WS], updated_at: pgStamp() });
    };
    const res = await put({ action: 'checklist', workspaceId: WS, hidden: true });
    expect(res.status).toBe(200);
    expect(updates()).toBe(2);
    expect(stored()?.checklist_hidden).toEqual([OTHER_WS, WS]);
  });

  it('a save that keeps losing the race gives up with 503, writing nothing of its own', async () => {
    seed('u-owner', { tour_outcome: 'completed' });
    state.beforeUpdate = () => { stored()!.updated_at = pgStamp(); };
    const res = await put({ action: 'goals', goals: ['ai'] });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('onboarding_busy');
    expect(updates()).toBe(4);
    expect(stored()?.goals).toEqual([]);
  });

  it('a Super Admin signed in as the person: answered, never saved', async () => {
    const tour = await put({ action: 'tour', outcome: 'completed', goals: ['chat'] }).set('Cookie', IMPERSONATING);
    expect(tour.status).toBe(200);
    expect(tour.body).toEqual({ ok: true, saved: false });
    expect((await put({ action: 'tip', tip: 'ai_unlocked' }).set('Cookie', IMPERSONATING)).body.saved).toBe(false);
    expect(state.writes).toEqual([]);
    expect(state.tables.user_onboarding).toHaveLength(0);
    // Still only a workspace the person belongs to.
    expect((await put({ action: 'checklist', workspaceId: OTHER_WS, hidden: true }).set('Cookie', IMPERSONATING)).status).toBe(403);
    // A lookup that fails saves nothing either: the session's, or the platform admin's.
    state.sessionsDown = true;
    expect((await put({ action: 'goals', goals: ['ai'] }).set('Cookie', IMPERSONATING)).body.saved).toBe(false);
    state.sessionsDown = false;
    state.adminsDown = true;
    expect((await put({ action: 'goals', goals: ['ai'] }).set('Cookie', IMPERSONATING)).body.saved).toBe(false);
    expect(state.tables.user_onboarding).toHaveLength(0);
  });

  it("a leftover cookie of the person's own session saves as usual", async () => {
    const res = await put({ action: 'goals', goals: ['ai'] }).set('Cookie', 'gs_impersonator=own-token');
    expect(res.body).toEqual({ ok: true, saved: true });
    expect(stored()?.goals).toEqual(['ai']);
  });

  it('closing the checklist is per workspace, and only in a workspace the person belongs to', async () => {
    seed('u-owner', { tour_outcome: 'completed' });
    expect((await put({ action: 'checklist', workspaceId: WS, hidden: true })).status).toBe(200);
    expect((await get()).body.checklist.hidden).toBe(true);
    expect((await put({ action: 'checklist', workspaceId: OTHER_WS, hidden: true })).status).toBe(403);
    expect(stored()?.checklist_hidden).toEqual([WS]);
    await put({ action: 'checklist', workspaceId: WS, hidden: false });
    expect((await get()).body.checklist.hidden).toBe(false);
  });
});
