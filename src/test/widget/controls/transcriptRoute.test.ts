// @vitest-environment node
/**
 * The transcript mail's "yes" (docs/visitor-widget/P6.md §9.1): GET …/csat
 * shows where the transcript would go, masked, and gives the visitor's "yes"
 * to it; POST …/transcript mails nothing without one that is still true.
 *
 *   - while the platform mails no visitors, as it ships: no offer, and the
 *     route answers before it reads anything;
 *   - a "yes" is good for one conversation, one contact, one address and a
 *     quarter of an hour, and says nothing of the address; any other one is
 *     asked again (409 with the address now), at no cost;
 *   - after the claim and before the send everything is looked at once more:
 *     what changed meanwhile stops the mail, and the claim is given back;
 *   - no answer and no log line holds the address.
 *
 * What the mail holds and the limits: src/test/conversations/
 * afterChatRoutes.test.ts. On a real database, with the queue's own
 * provider door: src/test/integration/visitorTranscriptMail.pg.test.ts.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../../conversations/fakeServiceDb';
import { transcriptClaim } from './transcriptClaim';

type Next = () => void;
const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  platform: true,
  plan: 'on' as 'on' | 'off' | 'unread',
  provider: true,
  suppressed: new Set<string>(),
  sent: [] as Array<Record<string, unknown>>,
  answer: { success: true, provider: 'resend' } as { success: boolean; provider: string; error?: string },
  events: [] as unknown[],
  /** Runs once between the claim and the second look. */
  meanwhile: null as null | (() => void),
}));

vi.mock('../../../../shared/visitorEmail.js', () => ({
  get VISITOR_EMAIL_FEATURES_ENABLED() { return state.platform; },
  VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'],
}));
vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/entitlements.js')>()),
  resolveWidgetCapability: async (_c: unknown, _ws: string, key: string, unreadable?: () => void) => {
    if (state.plan === 'unread') unreadable?.();
    return key === 'widget_transcript_email' && state.plan === 'on';
  },
}));
vi.mock('../../../../server/services/email/suppressions.js', () => ({ isEmailSuppressed: async (_c: unknown, address: string) => state.suppressed.has(address.toLowerCase()) }));
vi.mock('../../../../server/services/widget/visitorIdentity.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/visitorIdentity.js')>()),
  readVisitorCookie: () => ({ v: VISITOR }),
}));
vi.mock('../../../../server/services/widget/security.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/security.js')>()),
  enforceWidgetToken: (_req: unknown, _res: unknown, next: Next) => next(),
  enforceOrigin: (_req: unknown, _res: unknown, next: Next) => next(),
}));
vi.mock('../../../../server/services/widget/configSnapshot.js', async (orig) => {
  const { chatWidgetTemplate } = await import('../../../../shared/widgetTemplates.js');
  const { chatTemplateOptionDefaults } = await import('../../../../shared/chatTemplateCatalog.js');
  return {
    ...(await orig<typeof import('../../../../server/services/widget/configSnapshot.js')>()),
    workspaceChatTemplate: async () => ({ id: 't2', descriptor: chatWidgetTemplate('t2'), options: chatTemplateOptionDefaults('t2') }),
    getWorkspaceWidgetSnapshot: async () => ({ settings: { brand_name: 'Acme' }, workspace: { id: 'ws', name: 'Acme' }, availabilityPrefs: { memberIds: [], prefsByUser: new Map() } }),
  };
});
vi.mock('../../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => rows,
}));
vi.mock('../../../../server/services/email/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/email/index.js')>()),
  isEmailProviderConfigured: async () => state.provider,
  resolveEmailScope: async () => ({ edition: 'international', locales: ['en'] }),
  sendEmail: async (_c: unknown, mail: Record<string, unknown>) => { state.sent.push(mail); return state.answer; },
}));
vi.mock('../../../../server/services/conversationEvents.js', () => ({
  recordConversationEvent: async (_c: unknown, input: unknown) => { state.events.push(input); return { ok: true }; },
  recordAuditAndEvent: async () => undefined,
}));

const VISITOR = '55555555-5555-4555-8555-555555555555';
const WS = '33333333-3333-4333-8333-333333333333';
const SARA = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-12-27T10:00:00Z');
const NO_EMAIL = [409, { error: 'no_email' }];
const DISABLED = [403, { error: 'transcript_disabled', code: 'TRANSCRIPT_DISABLED' }];
const AWAY = [503, { error: 'email_unavailable' }];

const { widgetRouter } = await import('../../../../server/routes/widget.js');
const { __resetWidgetRateLimitsForTests } = await import('../../../../server/services/widget/security.js');
const { visitorAddressHash } = await import('../../../../server/services/visitorReplyEmail.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/widget', widgetRouter);

interface Chat { conversation: Row; contact: Row; reply: Row }
/** A chat of this visitor's that a person answered; `of`: another one of the same contact. */
function answered(of?: Chat): Chat {
  const contact: Row = of?.contact ?? { id: randomUUID(), workspace_id: WS, email: 'ali.r@mail.io', metadata: { visitor_id: VISITOR } };
  const conversation: Row = {
    id: randomUUID(), workspace_id: WS, status: 'open', assigned_to: SARA, contact_id: contact.id, visitor_session_id: null, metadata: { visitor_id: VISITOR }, updated_at: '2026-12-27T09:30:00Z',
  };
  const [said, reply] = (['contact', 'agent'] as const).map((sender_type, i): Row => ({
    id: randomUUID(), conversation_id: conversation.id, sender_type, sender_id: i ? SARA : null, body: 'hi', metadata: {}, created_at: `2026-12-27T09:2${i}:00Z`,
  }));
  if (!of) state.db.tables.contacts.push(contact);
  state.db.tables.conversations.push(conversation);
  state.db.tables.conversation_messages.push(said, reply);
  return { conversation, contact, reply };
}
const card = (chat: Chat) => request(app).get(`/api/widget/conversations/${chat.conversation.id}/csat`).query({ workspace_id: WS });
const yes = async (chat: Chat): Promise<string> => (await card(chat)).body.transcript.confirm;
const send = async (chat: Chat, confirm?: unknown) => {
  __resetWidgetRateLimitsForTests();
  const res = await request(app).post(`/api/widget/conversations/${chat.conversation.id}/transcript`).send({ workspace_id: WS, confirm });
  return [res.status, res.body] as [number, Record<string, string>];
};
const ledger = () => (state.db.tables.conversation_transcript_emails || []).map((r) => r.status);

const logged: string[] = [];
const spies = (['error', 'warn'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
afterAll(() => { for (const spy of spies) spy.mockRestore(); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubEnv('PLATFORM_SIGNING_SECRET', 'transcript-route-signing-secret-0123456789');
  __resetWidgetRateLimitsForTests();
  Object.assign(state, { platform: true, plan: 'on', provider: true, meanwhile: null, answer: { success: true, provider: 'resend' } });
  state.suppressed.clear();
  for (const list of [state.sent, state.events, logged]) list.length = 0;
  state.db = createFakeServiceDb();
  Object.assign(state.db.tables, {
    contacts: [], conversations: [], conversation_messages: [], visitor_email_optouts: [],
    widget_settings: [{ workspace_id: WS, transcript_email_enabled: true }],
    profiles: [{ id: SARA, full_name: 'Sara', avatar_storage_key: null }],
  });
  state.db.rpc = (fn, args) => {
    if (fn !== 'visitor_transcript_claim') return { data: null, error: null };
    const claim = transcriptClaim(state.db, args);
    state.meanwhile?.();
    state.meanwhile = null;
    return claim;
  };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('while the platform mails no visitors (as it ships)', () => {
  it('there is no offer, and the route answers before it reads anything', async () => {
    const chat = answered();
    const confirm = await yes(chat);
    state.platform = false;
    const res = await card(chat);
    expect([res.status, res.body.transcript, res.headers['cache-control']]).toEqual([200, { available: false, to: null }, undefined]);
    state.db.reads.length = 0;
    expect(await send(chat, confirm)).toEqual(DISABLED);
    expect([state.db.reads, state.db.rpcs, state.sent]).toEqual([[], [], []]);
  });
});

describe('the "yes"', () => {
  it('is offered with the masked address, kept by nobody, and says nothing of the address', async () => {
    const chat = answered();
    const res = await card(chat);
    expect(res.body.transcript).toEqual({ available: true, to: 'a•••@mail.io', confirm: expect.stringMatching(/^\d+\.[\w-]{43}$/) });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(await send(chat, res.body.transcript.confirm)).toEqual([200, { ok: true, to: 'a•••@mail.io' }]);
    expect(state.sent.map((m) => m.to)).toEqual(['ali.r@mail.io']);
  });

  it('is for this conversation, this contact, this address and a quarter of an hour; any other is asked again, at no cost', async () => {
    const [chat, theirs] = [answered(), answered()];
    const another = answered(chat);
    const good = await yes(chat);
    const [until, signature] = good.split('.');
    const other: unknown[] = [
      undefined, null, '', 5, true, ['x'], { $ne: '' }, 'x', until, `${until}.`, `.${signature}`, `${until}.${signature}.1`, `${Number(until) + 1}.${signature}`,
      `${until}.${signature.slice(0, -1)}`, `${until}.${signature}${'A'.repeat(200)}`, ` ${good}`, await yes(another), await yes(theirs),
    ];
    for (const confirm of other) {
      expect([confirm, ...(await send(chat, confirm))]).toEqual([confirm, 409, { error: 'recipient_changed', code: 'RECIPIENT_CHANGED', to: 'a•••@mail.io', confirm: expect.any(String) }]);
    }
    vi.setSystemTime(NOW + 14 * 60_000 + 59_000);
    const [status] = await send(chat, good);
    expect(status).toBe(200);
    vi.setSystemTime(NOW + 15 * 60_000);
    expect((await send(theirs, other[other.length - 1]))[1]).toMatchObject({ error: 'recipient_changed' });
    expect([state.sent.length, ledger()]).toEqual([1, ['sent']]);
  });

  it('is not good for the address or the contact that took their place; the new one is mailed after a new "yes"', async () => {
    const chat = answered();
    const first = await yes(chat);
    chat.contact.email = 'Zoe@mail.io';
    const [status, moved] = await send(chat, first);
    expect([status, moved.to]).toEqual([409, 'Z•••@mail.io']);
    // The same address in other letters is the same one.
    chat.contact.email = 'zoe@mail.io';
    expect(await send(chat, moved.confirm)).toEqual([200, { ok: true, to: 'z•••@mail.io' }]);

    const second = answered();
    const theirs = await yes(second);
    const someone: Row = { ...second.contact, id: randomUUID() };
    state.db.tables.contacts.push(someone);
    second.conversation.contact_id = someone.id;
    expect((await send(second, theirs))[1]).toMatchObject({ error: 'recipient_changed', to: 'a•••@mail.io' });
    expect(state.sent.map((m) => m.to)).toEqual(['zoe@mail.io']);
  });
});

describe('the last look, after the claim and before the send', () => {
  const cases: Array<[string, unknown[], (chat: Chat) => void]> = [
    ['the address is another one', [409, { error: 'recipient_changed', code: 'RECIPIENT_CHANGED', to: 'n•••@mail.io', confirm: expect.any(String) }], (chat) => { chat.contact.email = 'new@mail.io'; }],
    ['the contact is another one', [409, expect.objectContaining({ error: 'recipient_changed', to: 'b•••@mail.io' })], (chat) => {
      const someone: Row = { ...chat.contact, id: randomUUID(), email: 'b@mail.io' };
      state.db.tables.contacts.push(someone);
      chat.conversation.contact_id = someone.id;
    }],
    ['the address is only a claim now', NO_EMAIL, (chat) => { chat.contact.metadata = { visitor_id: VISITOR, unverified_email: 'x@mail.io' }; }],
    ['the address is gone', NO_EMAIL, (chat) => { chat.contact.email = null; }],
    ['its reader pressed "stop"', NO_EMAIL, () => { state.db.tables.visitor_email_optouts.push({ workspace_id: WS, address_hash: visitorAddressHash('ali.r@mail.io') }); }],
    ['it bounced', NO_EMAIL, () => { state.suppressed.add('ali.r@mail.io'); }],
    ['the conversation is gone', NO_EMAIL, () => { state.db.tables.conversations = []; }],
    ['the person\'s answer was deleted', [409, { error: 'nothing_to_send' }], (chat) => { state.db.tables.conversation_messages = state.db.tables.conversation_messages.filter((m) => m !== chat.reply); }],
    ['the workspace switched it off', DISABLED, () => { state.db.tables.widget_settings[0].transcript_email_enabled = false; }],
    ['the plan is without it', DISABLED, () => { state.plan = 'off'; }],
    ['the platform switched it off', DISABLED, () => { state.platform = false; }],
    ['the plan cannot be read', AWAY, () => { state.plan = 'unread'; }],
    ['the platform has no provider', AWAY, () => { state.provider = false; }],
    ['the contact cannot be read', [500, { error: 'Internal error' }], () => { state.db.failing.add('contacts'); }],
  ];
  it.each(cases)('when %s: no mail, and the claim is given back', async (_what, answer, change) => {
    const chat = answered();
    const confirm = await yes(chat);
    state.meanwhile = () => change(chat);
    expect(await send(chat, confirm)).toEqual(answer);
    expect([state.sent, state.events, ledger()]).toEqual([[], [], ['failed']]);
  });
});

describe('what is told of the address', () => {
  it('no answer and no log line holds it, whatever fails', async () => {
    const said: unknown[] = [];
    const chat = answered();
    said.push((await card(chat)).body, await send(chat));
    state.answer = { success: false, provider: 'resend', error: 'rejected: the provider refused the message' };
    said.push(await send(chat, await yes(chat)));
    state.db.failing.add('contacts');
    said.push((await card(chat)).body, await send(chat, 'x'));
    state.db.failing.clear();
    state.db.failUpdates = { conversation_transcript_emails: 1 };
    said.push(await send(chat, await yes(chat)));
    expect(logged.length).toBeGreaterThanOrEqual(3);
    for (const text of [JSON.stringify(said), logged.join('\n'), JSON.stringify(state.events)]) expect(text).not.toMatch(/ali\.r/i);
  });
});
