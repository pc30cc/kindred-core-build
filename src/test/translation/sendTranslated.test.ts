// @vitest-environment node
/**
 * Sending a translated reply, POST /api/conversations/send-message with
 * `translation`, and the operators' thread read that shows both texts: the
 * REAL conversationsRouter over an in-memory database. The message the visitor
 * gets is the stored translation and nothing else says it is one; a send
 * without the field is the ordinary send, call for call. The races and the
 * counts on a real database: src/test/integration/sendTranslated.pg.test.ts.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';
import { ALI, SARA, WS, addConversation, addMessage, seedWorld } from './translationWorld';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  user: '' as string,
  published: [] as unknown[],
  learned: 0,
  aiCalls: 0,
  plan: { allowed: true } as { allowed: boolean; plan?: string },
}));
vi.mock('../../../server/middleware/featureGating.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/middleware/featureGating.js')>()),
  checkModuleAccess: async () => ({ allowed: true }),
  checkEntitlementFromDB: async () => state.plan,
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: state.user, isAdmin: false, role: 'agent' }),
}));
vi.mock('../../../server/services/contactChatLocks.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/contactChatLocks.js')>()),
  conversationLockedNow: async () => ({ locked: false, state: { retentionDays: 30 } }),
}));
vi.mock('../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => rows.map((r) => ({ ...r, avatar_url: null })),
}));
vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async (...args: unknown[]) => { state.published.push(args.slice(1)); return { ok: true }; },
  publishOperatorEvent: async (_c: unknown, payload: unknown) => { state.published.push(payload); },
}));
vi.mock('../../../server/services/ai-agent/learning/candidates.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai-agent/learning/candidates.js')>()),
  maybeCreateLearningCandidateFromOperatorReply: async () => { state.learned += 1; },
}));
vi.mock('../../../server/services/ai/runtimeClient.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai/runtimeClient.js')>()),
  runtimeComplete: async () => { state.aiCalls += 1; throw new Error('a send never asks the AI'); },
}));

let app: express.Express;
let chat: string;
beforeAll(async () => {
  const { conversationsRouter } = await import('../../../server/routes/conversations.js');
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k' } }); next(); });
  app.use('/api/conversations', conversationsRouter);
}, 60_000);
beforeEach(() => {
  state.db = createFakeServiceDb();
  seedWorld(state.db);
  chat = addConversation(state.db);
  state.db.tables.conversation_translation_settings = [{ conversation_id: chat, workspace_id: WS, enabled: true, visitor_language: 'de', detected_visitor_language: null }];
  Object.assign(state, { user: SARA, learned: 0, aiCalls: 0, plan: { allowed: true } });
  state.published.length = 0;
});

const translation = (over: Row = {}): Row & { id: string } => {
  const row = {
    id: randomUUID(), workspace_id: WS, conversation_id: chat, direction: 'outbound', message_id: null, draft_id: randomUUID(), operation_key: randomUUID(),
    source_text: 'Siparişiniz yolda.', source_language: 'tr', target_language: 'de', status: 'ready', attempt: 1, translated_text: 'Ihre Bestellung ist unterwegs.',
    corrected_text: null, skip_reason: null, error_code: null, send_key: null, send_key_at: null, created_by: SARA, updated_at: new Date().toISOString(), ...over,
  };
  (state.db.tables.message_translations ||= []).push(row);
  return row;
};
const send = (body: Row) => request(app).post('/api/conversations/send-message').send({ workspace_id: WS, conversation_id: chat, ...body });
const sendIt = (row: { id: string }, over: Row = {}) =>
  send({ body: 'Ihre Bestellung ist unterwegs.', client_message_id: randomUUID(), translation: { id: row.id }, ...over });
const thread = async () => (await request(app).get(`/api/conversations/${chat}/messages`).expect(200)).body.messages as Row[];
const messages = () => state.db.tables.conversation_messages ?? [];
const stored = (row: { id: string }) => state.db.tables.message_translations.find((r) => r.id === row.id)!;

describe('a translated reply', () => {
  it('is one ordinary message with the translation as its body; the original stays with the operators', async () => {
    const row = translation();
    const res = await sendIt(row).expect(200);
    expect(messages()).toHaveLength(1);
    const [message] = messages();
    expect(message).toMatchObject({ body: 'Ihre Bestellung ist unterwegs.', sender_type: 'agent', sender_id: SARA });
    expect(stored(row)).toMatchObject({ message_id: message.id, send_key: (message.metadata as Row).client_message_id });
    expect(res.body.message).toMatchObject({ id: message.id, translation: { status: 'ready', original: 'Siparişiniz yolda.', text: 'Ihre Bestellung ist unterwegs.' } });
    expect(JSON.stringify([message, state.published])).not.toMatch(/Siparişiniz|translation/i);
    expect(state.published.length).toBeGreaterThan(0);
    expect(state.aiCalls).toBe(0);
    // Two languages are no question and answer to learn from.
    expect(state.learned).toBe(0);
    expect((await thread())[0]).toMatchObject({ body: 'Ihre Bestellung ist unterwegs.', translation: { original: 'Siparişiniz yolda.', corrected: false } });
  });

  it('a correction is what goes out, and the model\'s own words do not any more', async () => {
    const row = translation({ corrected_text: 'Ihr Paket ist unterwegs!' });
    const old = await sendIt(row);
    expect([old.status, old.body.code]).toEqual([409, 'translation_changed']);
    expect(messages()).toHaveLength(0);
    await sendIt(row, { body: 'Ihr Paket ist unterwegs!' }).expect(200);
    expect(messages()).toMatchObject([{ body: 'Ihr Paket ist unterwegs!' }]);
    expect((await thread())[0]).toMatchObject({ translation: { corrected: true, text: 'Ihr Paket ist unterwegs!' } });
  });

  it('a replay answers with the same message, and ties it when the first request had no time to', async () => {
    const row = translation();
    const key = randomUUID();
    await sendIt(row, { client_message_id: key }).expect(200);
    stored(row).message_id = null;
    // Untied, the thread still finds it by the send's key, and ties it.
    expect((await thread())[0]).toMatchObject({ translation: { original: 'Siparişiniz yolda.' } });
    await vi.waitFor(() => expect(stored(row).message_id).toBe(messages()[0].id));
    stored(row).message_id = null;
    const again = await sendIt(row, { client_message_id: key }).expect(200);
    expect(again.body).toMatchObject({ duplicate: true, message: { id: messages()[0].id } });
    expect(messages()).toHaveLength(1);
    expect(stored(row).message_id).toBe(messages()[0].id);
  });

  it('a translation made before the plan lost it does not go out; what went out already is still answered for', async () => {
    const [went, key] = [translation(), randomUUID()];
    await sendIt(went, { client_message_id: key }).expect(200);
    const kept = translation();
    for (const [plan, status, code] of [[{ allowed: false }, 403, 'feature_not_available'], [{ allowed: false, plan: 'error' }, 503, 'translation_unavailable']] as const) {
      state.plan = plan;
      const refused = await sendIt(kept);
      expect([refused.status, refused.body.code]).toEqual([status, code]);
      expect((await sendIt(went, { client_message_id: key }).expect(200)).body.duplicate).toBe(true);
    }
    expect(messages()).toHaveLength(1);
    expect(stored(kept).send_key).toBeNull();
    // The operator's own words are an ordinary message, whatever the plan.
    await send({ body: 'Merhaba', client_message_id: randomUUID() }).expect(200);
  });

  it('a key that is on a message with other words is no replay: it is told that one went out, and nothing changes', async () => {
    const key = randomUUID();
    await sendIt(translation(), { client_message_id: key }).expect(200);
    const changed = translation({ corrected_text: 'Ihr Paket ist unterwegs!' });
    const published = state.published.length;
    const again = await sendIt(changed, { client_message_id: key, body: 'Ihr Paket ist unterwegs!' });
    expect([again.status, again.body.code]).toEqual([409, 'translation_already_sent']);
    expect(messages()).toMatchObject([{ body: 'Ihre Bestellung ist unterwegs.' }]);
    expect(stored(changed)).toMatchObject({ message_id: null, send_key: null });
    expect(state.published).toHaveLength(published);
    // As a message of its own it goes.
    await sendIt(changed, { body: 'Ihr Paket ist unterwegs!' }).expect(200);
    expect(messages()).toHaveLength(2);
  });

  it('a tie that could not be written fails nothing', async () => {
    const row = translation();
    state.db.beforeUpdate = (table, _row, patch) => {
      if (table === 'message_translations' && patch.message_id) state.db.failing.add('message_translations');
    };
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await sendIt(row).expect(200);
    state.db.failing.clear();
    spy.mockRestore();
    expect(messages()).toHaveLength(1);
  });

  it('gives the translation back when the message could not be written', async () => {
    const row = translation();
    state.db.failInserts = { conversation_messages: { code: 'XX000', message: 'down' } };
    await sendIt(row).expect(500);
    expect(stored(row)).toMatchObject({ send_key: null, message_id: null });
    state.db.failInserts = {};
    await sendIt(row).expect(200);
    expect(messages()).toHaveLength(1);
  });
});

describe('a message whose own answer was lost', () => {
  it('is there: it is this send\'s own, tied, told and answered as any other', async () => {
    const row = translation();
    state.db.loseInserts = { conversation_messages: { message: 'TypeError: fetch failed' } };
    const res = await sendIt(row).expect(200);
    expect(messages()).toHaveLength(1);
    expect(res.body).toMatchObject({ duplicate: false, message: { id: messages()[0].id, translation: { original: 'Siparişiniz yolda.' } } });
    expect(stored(row).message_id).toBe(messages()[0].id);
    expect(state.published.length).toBeGreaterThan(0);
  });

  it('nobody knows: the translation keeps its key, and only this send\'s retry gets it', async () => {
    const row = translation();
    const key = randomUUID();
    state.db.failInserts = { conversation_messages: { code: '', message: 'TypeError: fetch failed' } };
    await sendIt(row, { client_message_id: key }).expect(500);
    expect(stored(row)).toMatchObject({ send_key: key, message_id: null });
    state.db.failInserts = {};
    expect((await sendIt(row)).body.code).toBe('translation_already_sent');
    await sendIt(row, { client_message_id: key }).expect(200);
    expect(messages()).toHaveLength(1);
    expect(stored(row).message_id).toBe(messages()[0].id);
  });

  it('a replay ties a translation whose reservation was given up; never a correction that was not sent', async () => {
    const key = randomUUID();
    const row = translation();
    await sendIt(row, { client_message_id: key }).expect(200);
    Object.assign(stored(row), { message_id: null, send_key: null, send_key_at: null });
    await sendIt(row, { client_message_id: key }).expect(200);
    expect(stored(row)).toMatchObject({ message_id: messages()[0].id, send_key: key });
    expect((await thread())[0]).toMatchObject({ translation: { original: 'Siparişiniz yolda.' } });
    // Changed since: the first message is not what it says.
    Object.assign(stored(row), { message_id: null, send_key: null, corrected_text: 'Etwas anderes' });
    await sendIt(row, { client_message_id: key });
    expect(stored(row)).toMatchObject({ message_id: null, send_key: null });
  });
});

describe('refused before anything is written', () => {
  const code = async (res: request.Test) => { const r = await res; return [r.status, r.body.code]; };

  it('not ready, changed, not theirs, not here', async () => {
    for (const status of ['pending', 'failed', 'skipped']) expect(await code(sendIt(translation({ status }))), status).toEqual([409, 'translation_not_ready']);
    expect(await code(sendIt(translation(), { body: 'Ihre Bestellung ist unterwegs' }))).toEqual([409, 'translation_changed']);
    for (const over of [{ created_by: ALI }, { conversation_id: addConversation(state.db) }, { workspace_id: randomUUID() }, { direction: 'inbound' }]) {
      expect(await code(sendIt(translation(over))), JSON.stringify(over)).toEqual([404, 'translation_not_found']);
    }
    expect(await code(sendIt({ id: randomUUID() }))).toEqual([404, 'translation_not_found']);
    expect(messages()).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it('sent already, or on its way with another send', async () => {
    const row = translation();
    await sendIt(row).expect(200);
    expect(await code(sendIt(row))).toEqual([409, 'translation_already_sent']);
    const held = translation({ send_key: 'another-send', send_key_at: new Date().toISOString() });
    expect(await code(sendIt(held))).toEqual([409, 'translation_already_sent']);
    // A send that gave up a while ago holds nothing, unless its message is there.
    const past = new Date(Date.now() - 61_000).toISOString();
    Object.assign(stored(held), { send_key_at: past });
    await sendIt(held).expect(200);
    const sentBefore = translation({ send_key: 'long-ago-send', send_key_at: past });
    const message = addMessage(state.db, chat, 'agent', 'Ihre Bestellung ist unterwegs.', { metadata: { client_message_id: 'long-ago-send' } });
    expect(await code(sendIt(sentBefore))).toEqual([409, 'translation_already_sent']);
    expect(stored(sentBefore).message_id).toBe(message);
  });

  it('needs the send\'s key, and a website conversation', async () => {
    const res = await send({ body: 'Ihre Bestellung ist unterwegs.', translation: { id: translation().id } });
    expect(res.status).toBe(400);
    state.db.tables.conversations[0].metadata = { channel: 'telegram' };
    expect(await code(sendIt(translation()))).toEqual([409, 'translation_channel_unsupported']);
    expect(messages()).toHaveLength(0);
  });
});

describe('without the field', () => {
  it('a send touches no translation and is the same message, with or without the tables of 449b', async () => {
    const seen: unknown[] = [];
    for (const missing of [false, true]) {
      state.db = createFakeServiceDb();
      seedWorld(state.db);
      chat = addConversation(state.db);
      if (missing) state.db.missing.add('message_translations').add('conversation_translation_settings');
      state.published.length = 0;
      const res = await send({ body: 'Merhaba', client_message_id: 'ordinary-send-1' }).expect(200);
      expect(Object.keys(res.body.message)).not.toContain('translation');
      expect(state.db.reads).not.toContain('message_translations');
      expect(state.db.reads).not.toContain('conversation_translation_settings');
      const { id: _id, created_at: _at, conversation_id: _c, ...message } = messages()[0];
      seen.push({ message, reads: state.db.reads, keys: Object.keys(res.body) });
    }
    expect(seen[0]).toEqual(seen[1]);
    expect(state.learned).toBe(2);
  });

  it('a thread nobody turned it on for is one more read and no new field, and a failing read hides nothing', async () => {
    state.db.tables.conversation_translation_settings = [];
    addMessage(state.db, chat, 'contact', 'Hallo');
    addMessage(state.db, chat, 'agent', 'Merhaba');
    for (const row of await thread()) expect(row).not.toHaveProperty('translation');
    expect(state.db.reads.filter((t) => t === 'conversation_translation_settings')).toHaveLength(1);
    expect(state.db.reads).not.toContain('message_translations');
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    state.db.failing.add('conversation_translation_settings');
    expect(await thread()).toHaveLength(2);
    spy.mockRestore();
  });
});

describe('whether the thread is translated', () => {
  const answer = async () => (await request(app).get(`/api/conversations/${chat}/messages`).expect(200)).body as Row;
  it('is said where it is on, before anything was translated; nowhere else is there a new field', async () => {
    expect(await answer()).toMatchObject({ messages: [], translation_on: true });
    addMessage(state.db, chat, 'contact', 'Hallo');
    expect(await answer()).toMatchObject({ translation_on: true });
    state.db.tables.conversation_translation_settings[0].enabled = false;
    expect(await answer()).not.toHaveProperty('translation_on');
    state.db.tables.conversation_translation_settings = [];
    expect(await answer()).not.toHaveProperty('translation_on');
    state.db.missing.add('conversation_translation_settings').add('message_translations');
    expect(await answer()).not.toHaveProperty('translation_on');
  });

  it('is null when it could not be read, so that a reply waits for an answer', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    addMessage(state.db, chat, 'contact', 'Hallo');
    state.db.failing.add('conversation_translation_settings');
    expect(await answer()).toMatchObject({ translation_on: null });
    spy.mockRestore();
  });
});

describe('the thread\'s own translations', () => {
  const inbound = (messageId: string, over: Row = {}) => translation({
    direction: 'inbound', message_id: messageId, draft_id: null, source_text: null, source_language: 'de', target_language: 'en', translated_text: 'Where is my parcel?', ...over,
  });

  it('a visitor\'s message carries the reader\'s language, the newest answer, never one still running', async () => {
    const id = addMessage(state.db, chat, 'contact', 'Wo ist mein Paket?');
    inbound(id, { target_language: 'tr', translated_text: 'Paketim nerede?' });
    expect((await thread())[0]).not.toHaveProperty('translation');
    inbound(id, { updated_at: '2026-12-01T00:00:00Z', translated_text: 'old' });
    inbound(id);
    inbound(id, { status: 'pending', updated_at: '2027-01-01T00:00:00Z' });
    expect((await thread())[0]).toMatchObject({ body: 'Wo ist mein Paket?', translation: { text: 'Where is my parcel?', original: null } });
    state.db.tables.profiles.find((p) => p.id === ALI)!.chat_reading_language = 'tr';
    state.user = ALI;
    expect((await thread())[0]).toMatchObject({ translation: { text: 'Paketim nerede?' } });
  });

  it('stays when it was turned off', async () => {
    const id = addMessage(state.db, chat, 'contact', 'Wo ist mein Paket?');
    inbound(id);
    state.db.tables.conversation_translation_settings[0].enabled = false;
    expect((await thread())[0]).toMatchObject({ translation: { text: 'Where is my parcel?' } });
  });
});
