// @vitest-environment node
/**
 * GET/PUT /api/ai-agent/answer-languages
 * (server/routes/ai-agent/answerLanguages.ts; docs/visitor-widget/P2E.md §9):
 * who reads and who writes, what is refused, that nothing is saved when
 * something cannot be read, and that no other route shows or takes the two
 * columns. Real router, rule and settings store over a database in memory.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages';

type Row = Record<string, unknown>;
const WS = '11111111-1111-4111-8111-111111111111';
const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  published: [] as string[],
  platform: [] as string[],
  workspaceLocale: 'en',
  plan: { allowed: true, plan: 'pro', reason: 'ok' } as { allowed: boolean; plan: string; reason: string },
  member: { userId: 'u-owner', role: 'owner' as string | null, isAdmin: false } as { userId: string; role: string | null; isAdmin: boolean } | null,
  broken: null as string | null,
  writes: [] as Record<string, unknown>[],
  audit: [] as Record<string, unknown>[],
  dropped: [] as string[][],
}));

const failure = { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
vi.mock('../../../server/supabase.js', () => ({
  getSupabaseClient: () => null,
  getServiceClient: () => ({
    from(table: string) {
      let patch: Row | null = null;
      const run = async () => {
        if (state.broken === table || (patch && state.broken === 'write')) return failure;
        if (table === 'workspaces') return { data: { default_locale: state.workspaceLocale }, error: null };
        if (table === 'widget_edition_settings') return { data: { visitor_languages: { enabled: state.published, fallback: state.published[0] } }, error: null };
        if (table !== 'ai_agent_settings') throw new Error(`unexpected table ${table}`);
        if (patch) {
          state.writes.push(patch);
          Object.assign(state.settings, patch);
        }
        return { data: structuredClone(state.settings), error: null };
      };
      const b: Row = { select: () => b, eq: () => b, update: (p: Row) => { patch = p; return b; }, maybeSingle: run, single: run };
      return b;
    },
  }),
}));
vi.mock('../../../server/services/auditLog.js', async (original) => ({
  ...(await original<object>()), insertAuditLogRows: async (_c: unknown, _sb: unknown, row: Row) => { state.audit.push(row); return { error: null }; },
}));
vi.mock('../../../server/middleware/featureGating.js', async (original) => ({
  ...(await original<object>()),
  requireModule: (module: string) => (_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => { res.setHeader('x-module', module); next(); },
  checkEntitlementFromDB: async (_u: string, _k: string, _ws: string, key: string) => (key === 'ai_multilingual_answers' ? state.plan : { allowed: false, plan: 'pro', reason: 'feature_not_in_plan' }),
}));
vi.mock('../../../server/routes/ai-agent/shared.js', async (original) => ({
  ...(await original<object>()),
  authorizeMember: async (_req: unknown, res: { status(n: number): { json(b: unknown): void } }) => {
    if (!state.member) res.status(403).json({ error: 'not_a_member' });
    return state.member;
  },
}));
vi.mock('../../../server/services/platformRegion.js', async (original) => ({
  ...(await original<object>()), getPlatformAllowedLocales: async () => state.platform, getPlatformEdition: async () => 'international',
}));
vi.mock('../../../server/lib/cacheBus.js', async (original) => ({ ...(await original<object>()), publishCacheInvalidation: (scopes: string[]) => { state.dropped.push([...scopes]); } }));

const { answerLanguagesRouter } = await import('../../../server/routes/ai-agent/answerLanguages');
const { assistantRouter } = await import('../../../server/routes/ai-agent/assistant');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'x', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/ai-agent', answerLanguagesRouter);
app.use('/api/ai-agent', assistantRouter);

const path = '/api/ai-agent/answer-languages';
const get = () => request(app).get(path).query({ workspaceId: WS });
const put = (body: Row) => request(app).put(path).send({ workspaceId: WS, ...body });
const said = (res: { status: number; body: Row }) => [res.status, res.body.error];

beforeEach(() => {
  Object.assign(state, {
    settings: { workspace_id: WS, agent_name: 'Sara', allowed_locales: [], instructions: {}, multilingual_answers: false, answer_languages: null },
    published: ['en', 'tr', 'de', 'ar', 'fa'], platform: ['en', 'tr'], workspaceLocale: 'en', plan: { allowed: true, plan: 'pro', reason: 'ok' },
    member: { userId: 'u-owner', role: 'owner', isAdmin: false }, broken: null, writes: [], audit: [], dropped: [],
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('reading', () => {
  it('any member is told what can be chosen, what is always on and what is answered in now', async () => {
    state.member = { userId: 'u-2', role: 'agent', isAdmin: false };
    const res = await get().expect(200);
    expect(res.headers['x-module']).toBe('ai_assistant');
    expect(res.body).toEqual({
      ready: true, available: true, offered: true, enabled: false, chosen: null, always: ['en', 'tr'], effective: ['en', 'tr'], pinned: null,
      published: [
        { id: 'en', name: 'English', english: 'English', dir: 'ltr' }, { id: 'tr', name: 'Türkçe', english: 'Turkish', dir: 'ltr' },
        { id: 'de', name: 'Deutsch', english: 'German', dir: 'ltr' }, { id: 'ar', name: 'العربية', english: 'Arabic', dir: 'rtl' },
        { id: 'fa', name: 'فارسی', english: 'Persian', dir: 'rtl' },
      ],
    });
    expect(state.writes).toEqual([]);
  });

  it('no stranger is told anything', async () => {
    state.member = null;
    await get().expect(403);
    await request(app).get(path).expect(400);
  });

  it('on, it answers in all of them, or in the chosen ones; one that is no longer published is kept and not used', async () => {
    Object.assign(state.settings, { multilingual_answers: true });
    expect((await get()).body.effective).toEqual(['en', 'fa', 'tr', 'ar', 'de']);
    Object.assign(state.settings, { answer_languages: ['de', 'ja'] });
    expect((await get()).body).toMatchObject({ enabled: true, chosen: ['de', 'ja'], effective: ['en', 'tr', 'de'] });
  });

  it('without the plan key it names no language, and says whether there would be one', async () => {
    state.plan = { allowed: false, plan: 'free', reason: 'feature_not_in_plan' };
    Object.assign(state.settings, { multilingual_answers: true, answer_languages: ['de'] });
    const locked = (await get().expect(200)).body;
    expect(locked).toMatchObject({ available: false, offered: true, enabled: true, chosen: null, published: [], effective: [] });
    expect(JSON.stringify(locked)).not.toMatch(/"(de|ar)"|Deutsch/);
    state.published = ['en', 'tr'];
    expect((await get()).body).toMatchObject({ available: false, offered: false });
  });

  it('a workspace that answers in its own language is told so', async () => {
    Object.assign(state.settings, { instructions: { reply_language: 'workspace_default' } });
    state.workspaceLocale = 'tr';
    expect((await get()).body.pinned).toBe('tr');
    // Not one of the allowed languages: the rule does not hold, as in a turn.
    state.workspaceLocale = 'fa';
    expect((await get()).body.pinned).toBeNull();
    // With answers in more languages on it is one of them, and holds.
    state.settings.multilingual_answers = true;
    expect((await get()).body.pinned).toBe('fa');
  });

  it('before migration 461e nothing can be saved, and everything reads as off', async () => {
    delete state.settings.multilingual_answers;
    delete state.settings.answer_languages;
    expect((await get()).body).toMatchObject({ ready: false, available: true, enabled: false, chosen: null, effective: ['en', 'tr'] });
    expect(said(await put({ enabled: true, languages: null }))).toEqual([409, 'ai_languages_migration_required']);
    expect(state.writes).toEqual([]);
  });
});

describe('saving', () => {
  it('turns it on for all, narrows it, keeps the list when it is left out; each change is audited once and reaches the turn', async () => {
    expect((await put({ enabled: true, languages: null }).expect(200)).body).toMatchObject({ enabled: true, chosen: null, effective: ['en', 'fa', 'tr', 'ar', 'de'] });
    expect((await put({ enabled: true, languages: ['ar', 'de'] }).expect(200)).body).toMatchObject({ chosen: ['ar', 'de'], effective: ['en', 'tr', 'ar', 'de'] });
    expect((await put({ enabled: false }).expect(200)).body).toMatchObject({ enabled: false, chosen: ['ar', 'de'], effective: ['en', 'tr'] });
    expect(state.settings).toMatchObject({ multilingual_answers: false, answer_languages: ['ar', 'de'], agent_name: 'Sara' });
    expect(state.audit.map(({ action, user_id, workspace_id, old_value, new_value }) => ({ action, user_id, workspace_id, old_value, new_value }))).toEqual([
      { action: 'ai_answer_languages_updated', user_id: 'u-owner', workspace_id: WS, old_value: { enabled: false, languages: null }, new_value: { enabled: true, languages: null } },
      { action: 'ai_answer_languages_updated', user_id: 'u-owner', workspace_id: WS, old_value: { enabled: true, languages: null }, new_value: { enabled: true, languages: ['ar', 'de'] } },
      { action: 'ai_answer_languages_updated', user_id: 'u-owner', workspace_id: WS, old_value: { enabled: true, languages: ['ar', 'de'] }, new_value: { enabled: false, languages: ['ar', 'de'] } },
    ]);
    expect(state.dropped).toEqual([[`widget:${WS}`], [`widget:${WS}`], [`widget:${WS}`]]);
    // The same again changes nothing.
    await put({ enabled: false, languages: ['ar', 'de'] }).expect(200);
    expect(state.writes).toHaveLength(3);
    expect(state.audit).toHaveLength(3);
  });

  it('is for the owner, admins and the Super Admin', async () => {
    for (const role of ['agent', 'viewer', null]) {
      state.member = { userId: 'u-2', role, isAdmin: false };
      expect(said(await put({ enabled: true, languages: null })), String(role)).toEqual([403, 'owner_or_admin_required']);
    }
    expect(state.writes).toEqual([]);
    state.member = { userId: 'u-3', role: 'admin', isAdmin: false };
    await put({ enabled: true, languages: null }).expect(200);
    state.member = { userId: 'u-4', role: null, isAdmin: true };
    await put({ enabled: false }).expect(200);
  });

  it('without the plan key it can only be turned off', async () => {
    state.plan = { allowed: false, plan: 'free', reason: 'feature_not_in_plan' };
    Object.assign(state.settings, { multilingual_answers: true, answer_languages: ['de'] });
    expect(said(await put({ enabled: true, languages: null }))).toEqual([403, 'feature_not_available']);
    const off = await put({ enabled: false }).expect(200);
    expect(off.body).toMatchObject({ available: false, enabled: false });
    expect(state.settings).toMatchObject({ multilingual_answers: false, answer_languages: ['de'] });
  });

  it('takes published languages only; what is saved already never blocks another save', async () => {
    const refused = await put({ enabled: true, languages: ['de', 'ja'] });
    expect([...said(refused), refused.body.language]).toEqual([400, 'answer_language_not_published', 'ja']);
    Object.assign(state.settings, { multilingual_answers: true, answer_languages: ['de', 'ja'] });
    await put({ enabled: true, languages: ['ar', 'de', 'ja'] }).expect(200);
    await put({ enabled: true, languages: ['ar'] }).expect(200);
    expect(said(await put({ enabled: true, languages: ['ar', 'ja'] }))).toEqual([400, 'answer_language_not_published']);
  });

  it.each([
    [{ enabled: true, languages: [] }], [{ enabled: true, languages: ['de', 'de'] }], [{ enabled: true, languages: ['de-AT'] }], [{ enabled: true, languages: 'de' }],
    [{ enabled: 'yes', languages: null }], [{ languages: null }], [{ enabled: true, languages: null, plan: 'x' }], [{ enabled: true, languages: [...VISITOR_LANGUAGE_IDS, 'de'] }],
    [{ enabled: true, languages: null, workspaceId: 'x' }],
  ])('refuses %j', async (body) => {
    expect(said(await put(body as Row))).toEqual([400, 'invalid_params']);
    expect(state.writes).toEqual([]);
  });

  it.each(['plan', 'widget_edition_settings', 'ai_agent_settings', 'write'])('nothing is saved or claimed while it cannot be read or written: %s', async (what) => {
    if (what === 'plan') state.plan = { allowed: false, plan: 'error', reason: 'rpc_error' };
    else state.broken = what;
    for (const body of [{ enabled: true, languages: null }, { enabled: true, languages: ['de'] }]) expect(said(await put(body))).toEqual([503, 'answer_languages_unavailable']);
    if (what !== 'write') expect(said(await get())).toEqual([503, 'answer_languages_unavailable']);
    expect([state.writes, state.audit, state.dropped]).toEqual([[], [], []]);
  });
});

it('the settings route neither shows the columns nor takes them', async () => {
  Object.assign(state.settings, { multilingual_answers: true, answer_languages: ['de'], instructions: {} });
  const shown = await request(app).get('/api/ai-agent/settings').query({ workspaceId: WS }).expect(200);
  expect(JSON.stringify(shown.body)).not.toMatch(/multilingual_answers|answer_languages/);
  for (const body of [{ multilingual_answers: true }, { answer_languages: ['de'] }]) {
    expect(said(await request(app).put('/api/ai-agent/settings').send({ workspaceId: WS, ...body }))).toEqual([400, 'invalid_params']);
  }
  expect(state.writes).toEqual([]);
});
