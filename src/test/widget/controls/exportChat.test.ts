// @vitest-environment node
/**
 * GET /api/widget/conversations/:id/export (docs/visitor-widget/P6.md §5.2):
 * what may leave of a stored row is written out, so whatever else a row
 * holds, today or one day, stays:
 *
 *   - every kind of row with a marked value in every other field of it, at
 *     any depth: only what the thread says of it comes out;
 *   - long texts and names are cut between two characters, a file is its
 *     name alone, a name that is an address or nobody's is none;
 *   - when it ended is what the visitor's list says, and only of a closed one;
 *   - what cannot be read is "not now" (503): never a part of the
 *     conversation as if it were all of it. The log says why, not who.
 *
 * The real widget router and services run on an in-memory data layer. On a
 * real database, beside GET /history: src/test/integration/
 * chatControlsRoutes.pg.test.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../../conversations/fakeServiceDb';

type Next = () => void;
const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, plan: 'on' as 'on' | 'off' | 'unread' }));

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/entitlements.js')>()),
  resolveWidgetCapability: async (_c: unknown, _ws: string, key: string, unreadable?: () => void) => {
    if (state.plan === 'unread') unreadable?.();
    return key === 'widget_chat_export' && state.plan === 'on';
  },
}));
vi.mock('../../../../server/services/widget/visitorIdentity.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/visitorIdentity.js')>()),
  readVisitorCookie: () => ({ v: VISITOR }),
}));
vi.mock('../../../../server/services/widget/security.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/security.js')>()),
  enforceWidgetToken: (_req: unknown, _res: unknown, next: Next) => next(),
  enforceOrigin: (_req: unknown, _res: unknown, next: Next) => next(),
}));
vi.mock('../../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => { for (const r of rows) r.avatar_url = MARK; return rows; },
}));
vi.mock('../../../../server/services/ai-agent/settings.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/ai-agent/settings.js')>()),
  resolveAgentLogoUrl: async () => MARK,
}));

/** In every field nobody may see. */
const MARK = 'MARKED-7f3a';
const VISITOR = '55555555-5555-4555-8555-555555555555';
const WS = '33333333-3333-4333-8333-333333333333';
const SARA = '22222222-2222-4222-8222-222222222222';
const UNAVAILABLE = [503, { error: 'export_unavailable', code: 'EXPORT_UNAVAILABLE' }];

const { widgetRouter } = await import('../../../../server/routes/widget.js');
const { __resetWidgetRateLimitsForTests } = await import('../../../../server/services/widget/security.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/widget', widgetRouter);

let chat = '';
let second = 0;
const conversation = () => state.db.tables.conversations[0];
function says(sender_type: string, body: string | null, metadata: Row | null = {}, over: Row = {}): string {
  const id = randomUUID();
  second += 1;
  state.db.tables.conversation_messages.push({
    id, conversation_id: chat, sender_type, sender_id: sender_type === 'agent' ? SARA : null, body, metadata,
    created_at: new Date(Date.parse('2026-12-27T09:00:00Z') + second * 1000).toISOString(), ...over,
  });
  return id;
}
const file = (message_id: string, file_name: unknown, over: Row = {}) => state.db.tables.conversation_attachments.push({
  id: randomUUID(), workspace_id: WS, conversation_id: chat, message_id, file_name, mime_type: 'application/pdf', size_bytes: 10, status: 'attached', storage_path: MARK, ...over,
});
async function print() {
  __resetWidgetRateLimitsForTests();
  const res = await request(app).get(`/api/widget/conversations/${chat}/export`).query({ workspace_id: WS });
  return { status: res.status, body: res.body as { started_at: string; ended_at: string | null; truncated: boolean; rows: Row[] }, kept: res.headers['cache-control'], page: res.text };
}
const rows = async () => (await print()).body.rows.map(({ at: _at, ...row }) => row);

const logged: string[] = [];
const spies = (['error', 'warn'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
afterAll(() => { for (const spy of spies) spy.mockRestore(); });

beforeEach(() => {
  state.plan = 'on';
  state.db = createFakeServiceDb();
  chat = randomUUID();
  second = 0;
  logged.length = 0;
  Object.assign(state.db.tables, {
    widget_settings: [{ workspace_id: WS, chat_enabled: true, chat_export_enabled: true }],
    conversations: [{
      id: chat, workspace_id: WS, status: 'open', assigned_to: SARA, contact_id: null, visitor_session_id: null, created_at: '2026-12-27T08:59:59.5+00:00',
      updated_at: '2026-12-27T12:00:00Z', metadata: { visitor_id: VISITOR, ai_memory: { summary: MARK }, page: MARK },
    }],
    conversation_messages: [],
    conversation_attachments: [],
    ai_agent_settings: [{ workspace_id: WS, agent_name: 'راهنما', agent_logo_url: MARK, metadata: { logo: MARK } }],
    profiles: [{ id: SARA, full_name: 'سارا', avatar_storage_key: MARK, email: `${MARK}@mail.io` }],
  });
});

describe('what leaves of a row', () => {
  /** Metadata with a mark in every place anything of ours, or of a later version, may put something. */
  const marked = (over: Row = {}): Row => ({
    attachment_id: MARK, agent_id: MARK, actor_id: MARK, from_name: MARK, department_name: MARK, page_url: `https://${MARK}/`, ip: MARK, reply_to_message_id: MARK,
    translation: { original: MARK, target: MARK }, card: { url: MARK, items: [{ title: MARK }] }, reactions: [MARK], form: { answers: [{ value: MARK }] }, [MARK]: MARK, ...over,
  });

  it('only what the thread says of it, whatever else it holds', async () => {
    says('contact', 'سلام', marked());
    says('agent', 'Hello', marked({ name: MARK, email: MARK }));
    says('ai', 'One moment', marked({ source: 'ai_agent', prompt: MARK }));
    says('bot', 'We are open', marked());
    says('system', MARK, marked({ kind: 'routing_agent_joined', agent_name: 'سارا', to_name: MARK }));
    says('system', MARK, marked({ kind: 'conversation_transferred', agent_name: 'Reza', to_name: MARK }));
    says('system', MARK, marked({ kind: 'conversation_transferred', to_name: 'Mina' }));
    says('system', MARK, marked({ kind: 'call_ended', duration_seconds: 61.9, end_reason: MARK, ended_by: MARK, agent_name: MARK }));
    says('system', MARK, marked({ kind: 'call_ended', duration_seconds: 'NaN', end_reason: 'failed', ended_by: 'visitor' }));
    says('system', MARK, marked({ kind: 'call_ended', duration_seconds: -4 }));
    says('system', MARK, marked({ kind: 'conversation_closed', by: 'agent', agent_name: 'Ali', to_name: MARK, operator_name: MARK }));
    says('system', MARK, marked({ kind: 'conversation_closed', by: 'visitor', agent_name: null }));

    const out = await print();
    expect([out.status, out.kept]).toEqual([200, 'no-store']);
    expect(out.body.rows.map(({ at, ...row }) => { expect(at).toMatch(/^2026-12-27T09:00:\d\d\.000Z$/); return row; })).toEqual([
      { who: 'visitor', name: null, text: 'سلام', file: null },
      { who: 'team', name: 'سارا', text: 'Hello', file: null },
      { who: 'ai', name: 'راهنما', text: 'One moment', file: null },
      { who: 'team', name: null, text: 'We are open', file: null },
      { who: 'system', kind: 'routing_agent_joined', meta: { agent_name: 'سارا' } },
      { who: 'system', kind: 'conversation_transferred', meta: { agent_name: 'Reza' } },
      { who: 'system', kind: 'conversation_transferred', meta: { agent_name: 'Mina' } },
      { who: 'system', kind: 'call_ended', meta: { duration_seconds: 61 } },
      { who: 'system', kind: 'call_ended', meta: { end_reason: 'failed', ended_by: 'visitor' } },
      { who: 'system', kind: 'call_ended', meta: {} },
      { who: 'system', kind: 'conversation_closed', meta: { agent_name: 'Ali' } },
      { who: 'system', kind: 'conversation_closed', meta: {} },
    ]);
    expect(Object.keys(out.body).sort()).toEqual(['ended_at', 'rows', 'started_at', 'truncated']);
    for (const never of [MARK, chat, VISITOR, WS, SARA, 'https:']) expect(out.page).not.toContain(never);
  });

  it('no note of the team, no system row the thread does not say, nothing of an empty one', async () => {
    says('agent', MARK, { internal: true });
    says('system', MARK, { internal: true, kind: 'conversation_closed' });
    for (const kind of ['conversation_unassigned', 'tag_added', 'constructor', '', undefined, 7]) says('system', MARK, { kind } as Row);
    says('system', MARK, null);
    says('contact', '  \n ');
    says('agent', null);
    says('contact', 'one', {}, { created_at: 'not a time' });
    expect(await print()).toMatchObject({ status: 200, body: { rows: [], truncated: false } });
  });

  it('a file by its name alone: no folder, nothing that turns the name round, and only of this conversation', async () => {
    file(says('agent', ''), `C:\\Users\\${MARK}\\\u202Efdp.گزارش ۱.pdf`);
    file(says('contact', 'see this'), `../${MARK}/plan.pdf`);
    file(says('contact', ''), '');
    file(says('contact', ''), `${'ن'.repeat(300)}.pdf`);
    // Bound to another conversation, or not there any more: a message that names it shows nothing of it.
    file(says('contact', 'mine?'), `${MARK}.pdf`, { conversation_id: randomUUID() });
    file(says('contact', ''), `${MARK}.pdf`, { status: 'deleted' });
    const out = await rows();
    expect(out.map((r) => r.file)).toEqual(['fdp.گزارش ۱.pdf', 'plan.pdf', 'file', `${'ن'.repeat(159)}…`, null]);
    expect(JSON.stringify(out)).not.toContain(MARK);
  });

  it('long ones are cut between two characters', async () => {
    says('contact', `${'a'.repeat(7998)}😀😀`);
    state.db.tables.profiles[0].full_name = `${'b'.repeat(118)}😀c`;
    says('agent', 'c'.repeat(8000));
    const [first, last] = await rows();
    expect(first.text).toBe(`${'a'.repeat(7998)}…`);
    expect([last.text, last.name]).toEqual(['c'.repeat(8000), `${'b'.repeat(118)}…`]);
  });

  it('a name that is an address, a placeholder or the assistant\'s built-in one is none', async () => {
    state.db.tables.profiles[0].full_name = 'sara@mail.io';
    state.db.tables.ai_agent_settings[0].agent_name = 'AI Assistant';
    says('agent', 'x');
    says('ai', 'y', { agent_name: 'AI Assistant' });
    says('system', 'z', { kind: 'routing_agent_joined', agent_name: 'sara@mail.io' });
    expect((await rows()).map((r) => (r.who === 'system' ? r.meta : r.name))).toEqual([null, null, {}]);
  });
});

describe('the whole of it', () => {
  it('is the newest five hundred as they are stored, oldest first, and says that there are older ones', async () => {
    says('contact', 'the first');
    for (let i = 0; i < 499; i += 1) says('contact', `m${i}`);
    const whole = (await print()).body;
    expect([whole.rows.length, whole.truncated, whole.rows[0].text]).toEqual([500, false, 'the first']);
    // One the visitor does not see counts too: something was there that is not in it.
    says('agent', MARK, { internal: true });
    const cut = (await print()).body;
    expect([cut.rows.length, cut.truncated, cut.rows[0].text, cut.rows[498].text]).toEqual([499, true, 'm0', 'm498']);
  });

  it('began and ended when the visitor\'s list says it did', async () => {
    const ended = async (status: string, metadata: Row) => {
      Object.assign(conversation(), { status, metadata: { visitor_id: VISITOR, ...metadata } });
      return (await print()).body.ended_at;
    };
    expect((await print()).body.started_at).toBe('2026-12-27T08:59:59.500Z');
    const stamps = { routing_thread_ended_at: '2026-12-27T10:00:00Z', ai_thread_reset_at: '2026-12-27T11:00:00Z' };
    expect(await ended('closed', stamps)).toBe('2026-12-27T10:00:00.000Z');
    expect(await ended('closed', { ai_thread_reset_at: '2026-12-27T11:00:00Z' })).toBe('2026-12-27T11:00:00.000Z');
    expect(await ended('closed', { routing_thread_ended_at: 'soon' })).toBe('2026-12-27T12:00:00.000Z');
    for (const live of ['open', 'pending', 'resolved']) expect([live, await ended(live, stamps)]).toEqual([live, null]);
  });
});

describe('"not now", never a part of it', () => {
  it.each([
    ['the settings', () => state.db.failing.add('widget_settings')],
    ['the plan', () => { state.plan = 'unread'; }],
    ['the conversation', () => state.db.failing.add('conversations')],
    ['its messages', () => state.db.failing.add('conversation_messages')],
    ['its files', () => state.db.failing.add('conversation_attachments')],
    ['when it began', () => { conversation().created_at = null; }],
  ] as Array<[string, () => void]>)('when %s cannot be read', async (_what, breaks) => {
    says('contact', MARK);
    breaks();
    const out = await print();
    expect([out.status, out.body, out.kept]).toEqual([...UNAVAILABLE, 'no-store']);
    for (const who of [chat, VISITOR, WS, MARK]) expect(logged.join(' ')).not.toContain(who);
  });

  it('a plain no without the plan or the switch, before the conversation is looked at', async () => {
    const off: Array<() => void> = [
      () => { state.plan = 'off'; }, () => { state.db.tables.widget_settings[0].chat_export_enabled = false; },
      () => { state.db.tables.widget_settings[0].chat_enabled = false; }, () => { delete state.db.tables.widget_settings[0].chat_export_enabled; },
    ];
    for (const change of off) {
      state.plan = 'on';
      state.db.tables.widget_settings = [{ workspace_id: WS, chat_enabled: true, chat_export_enabled: true }];
      change();
      const out = await print();
      expect([out.status, out.body]).toEqual([403, { error: 'export_disabled', code: 'EXPORT_DISABLED' }]);
    }
    expect(state.db.reads).not.toContain('conversations');
  });
});
