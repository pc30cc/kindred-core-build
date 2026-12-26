// @vitest-environment node
/**
 * The translation routes (server/routes/ai-agent/translation.ts), the real
 * router over an in-memory database and a fake AI Runtime: who may use them
 * and in which order they refuse, the switch and its consent, each member's
 * reading language, a batch's limits and a reply's preview and correction.
 * Whatever is refused reaches neither the model nor a billing run.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { startFakeAiRuntime, type FakeAiRuntime } from '../../../e2e/harness/fakeAiRuntime';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';
import { TRANSLATION_LIMITS, type InboundTranslationResult } from '../../../shared/messageTranslation';
import { ERASED_MESSAGE_BODY } from '../../../shared/systemMessages';
import { ALI, SARA, WS, addConversation, addMessage, seedWorld } from './translationWorld';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  user: '' as string,
  role: 'agent' as string,
  locked: false,
  plan: { allowed: true } as { allowed: boolean; reason?: string; plan?: string },
  module: { allowed: true } as { allowed: boolean; reason?: string; plan?: string },
  panel: {} as Record<string, string>,
  events: [] as Array<Record<string, unknown>>,
  runs: 0,
  refuse: null as string | null,
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (_req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
    if (!state.user) { res.status(401).json({ error: 'Unauthorized' }); return null; }
    return { userId: state.user, isAdmin: false, role: state.role };
  },
}));
vi.mock('../../../server/services/contactChatLocks.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/contactChatLocks.js')>()),
  conversationLockedNow: async () => ({ locked: state.locked, state: { retentionDays: 30 } }),
}));
vi.mock('../../../server/middleware/featureGating.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/middleware/featureGating.js')>()),
  checkModuleAccess: async () => state.module,
  checkEntitlementFromDB: async (_u: string, _k: string, _w: string, key: string) => (key === 'ai_message_translation' ? state.plan : { allowed: false }),
}));
vi.mock('../../../server/services/operatorLocale.js', () => ({ operatorLocale: async (_c: unknown, user: string) => state.panel[user] ?? 'en' }));
vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishOperatorEvent: async (_c: unknown, payload: Record<string, unknown>) => { state.events.push(payload); },
}));
vi.mock('../../../server/services/ai-billing/runContext.js', async () => {
  const { AiBillingError } = await import('../../../server/services/ai-billing/errors.js');
  return {
    beginAiRunGuarded: async () => {
      if (state.refuse) throw new AiBillingError(state.refuse as never, 'refused');
      state.runs += 1;
      return { runId: 'r', stepSeq: 0, mode: 'METER_ONLY' };
    },
    recordStepUsage: async (_c: unknown, run: { stepSeq: number }) => { run.stepSeq += 1; },
    settleAiRun: async () => undefined, failAiRun: async () => undefined, allocateStepSeq: () => 1,
    recordFailedAttempt: async () => undefined, isModelPricedForRun: async () => true, ensureBudgetForAttempt: async () => undefined,
  };
});

const { translationRouter } = await import('../../../server/routes/ai-agent/translation.js');
const { __resetTranslationLimits } = await import('../../../server/services/translation/translate.js');
const { resetAiHealth } = await import('../../../server/services/ai/index.js');

let ai: FakeAiRuntime;
let app: express.Express;
let chat: string;
const BASE = '/api/ai-agent/translation';

beforeAll(async () => {
  ai = await startFakeAiRuntime();
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k', aiRuntimeBaseUrl: ai.url, aiRuntimeInternalSecret: ai.secret } });
    next();
  });
  app.use('/api/ai-agent', translationRouter);
});
afterAll(() => ai.close());
beforeEach(() => {
  state.db = createFakeServiceDb();
  seedWorld(state.db);
  chat = addConversation(state.db);
  Object.assign(state, { user: SARA, role: 'agent', locked: false, plan: { allowed: true }, module: { allowed: true }, panel: { [SARA]: 'tr', [ALI]: 'fa' }, runs: 0, refuse: null });
  state.events.length = 0;
  ai.reset();
  __resetTranslationLimits();
  resetAiHealth();
});

const ids = (over: Row = {}) => ({ workspace_id: WS, conversation_id: chat, ...over });
const settings = () => request(app).get(`${BASE}/settings`).query(ids());
const save = (body: Row) => request(app).put(`${BASE}/settings`).send(ids(body));
const reading = (language: string | null) => request(app).put(`${BASE}/reading-language`).send({ workspace_id: WS, language });
const translate = (messageIds: string[], over: Row = {}) => request(app).post(`${BASE}/messages`).send(ids({ message_ids: messageIds, ...over }));
const preview = (text: string, over: Row = {}) => request(app).post(`${BASE}/preview`).send(ids({ draft_id: randomUUID(), text, ...over }));
const correct = (id: string, text: string) => request(app).patch(`${BASE}/${id}`).send({ workspace_id: WS, text });
const turnOn = () => save({ enabled: true, accept_consumption: true }).expect(200);
const views = (body: { results: InboundTranslationResult[] }) => body.results.map((r) => r.translation);
const says = (text: string, over: Row = {}) => addMessage(state.db, chat, 'contact', text, over);

describe('the conversation\'s switch', () => {
  it('is off until somebody turns it on after reading that it uses credit', async () => {
    says('Hallo, wo ist mein Paket?', { metadata: { ui_language: 'de' } });
    expect((await settings()).body).toEqual({
      ready: true, enabled: false, visitor_language: 'de', visitor_language_source: 'widget', reading_language: 'tr', reading_language_chosen: false,
    });
    const refused = await save({ enabled: true });
    expect([refused.status, refused.body]).toEqual([400, { error: 'consumption_not_accepted', code: 'consumption_not_accepted' }]);
    expect(state.db.tables.conversation_translation_settings ?? []).toEqual([]);
    expect((await turnOn()).body).toMatchObject({ enabled: true });
    // On already: nothing to accept again.
    expect((await save({ enabled: true })).status).toBe(200);
    expect(state.db.tables.conversation_translation_settings).toEqual([expect.objectContaining({ conversation_id: chat, workspace_id: WS, created_by: SARA, enabled: true })]);
    expect(ai.calls).toHaveLength(0);
  });

  it('a change tells the inboxes which conversation, and nothing of it', async () => {
    await turnOn();
    await save({ visitor_language: 'pt-BR' }).expect(200);
    expect(state.events).toHaveLength(2);
    for (const event of state.events) {
      expect(event).toEqual({ kind: 'translation_settings_changed', conversation_id: chat, workspace_id: WS, actor_id: SARA });
    }
  });

  it('the visitor\'s language: chosen by hand, back to automatic, never a language we do not have', async () => {
    await turnOn();
    expect((await save({ visitor_language: 'de' })).body).toMatchObject({ visitor_language: 'de', visitor_language_source: 'operator' });
    for (const language of ['xx', 'klingon']) expect((await save({ visitor_language: language })).body.code).toBe('invalid_language');
    expect((await save({ visitor_language: null })).body).toMatchObject({ visitor_language: null, visitor_language_source: 'none', enabled: true });
  });

  it('can be turned off when the plan no longer has it, and by nothing else', async () => {
    await turnOn();
    state.plan = { allowed: false };
    expect((await save({ enabled: false, visitor_language: 'de' })).body.code).toBe('feature_not_available');
    expect((await save({ enabled: false })).body).toMatchObject({ enabled: false });
    expect((await save({ enabled: true, accept_consumption: true })).body.code).toBe('feature_not_available');
  });
});

describe('refusals, before anything billable', () => {
  const each = (): Array<[string, () => request.Test]> => [
    ['messages', () => translate([says('Hallo, wer kann mir helfen?')])],
    ['preview', () => preview('Merhaba')],
  ];

  it('in order: who, the conversation, its lock, its channel, the plan, the switch', async () => {
    const other = addConversation(state.db, { workspace: randomUUID() });
    const telegram = addConversation(state.db, { metadata: { channel: 'telegram' } });
    for (const [name, go] of each()) {
      // Everything is wrong at once; each step repairs what was named.
      Object.assign(state, { role: 'staff', locked: true, plan: { allowed: false } });
      const website = chat;
      chat = other;
      const step = async (status: number, code: string) => {
        const res = await go();
        expect([res.status, res.body.code ?? res.body.error], name).toEqual([status, code]);
      };
      await step(403, 'operator_permission_required');
      state.role = 'agent';
      await step(404, 'conversation_not_found');
      chat = telegram;
      const locked = await go();
      expect(locked.status, name).toBe(403);
      state.locked = false;
      await step(409, 'translation_channel_unsupported');
      chat = website;
      await step(403, 'feature_not_available');
      state.plan = { allowed: true };
      state.module = { allowed: false };
      await step(403, 'feature_not_available');
      state.module = { allowed: true };
      await step(409, 'translation_off');
    }
    expect(ai.calls).toHaveLength(0);
    expect(state.runs).toBe(0);
    expect(state.db.tables.message_translations ?? []).toEqual([]);
  });

  it('a plan that could not be read is an outage to try again, not an upgrade', async () => {
    state.plan = { allowed: false, plan: 'error' };
    for (const [, go] of each()) {
      const res = await go();
      expect([res.status, res.body]).toEqual([503, expect.objectContaining({ code: 'translation_unavailable', retryable: true })]);
    }
  });

  it('before migration 449b: everything off, and said so', async () => {
    state.db.missing.add('conversation_translation_settings').add('message_translations');
    state.db.missingColumns = { profiles: ['chat_reading_language'] };
    expect((await settings()).body).toMatchObject({ ready: false, enabled: false, reading_language: 'tr' });
    for (const [, go] of each()) expect((await go()).body.code).toBe('translation_migration_required');
    expect((await save({ enabled: true, accept_consumption: true })).body.code).toBe('translation_migration_required');
    expect((await reading('de')).body.code).toBe('translation_migration_required');
  });

  it('a request that is not one', async () => {
    await turnOn();
    const many = Array.from({ length: TRANSLATION_LIMITS.batch + 1 }, () => randomUUID());
    expect((await translate(many)).status).toBe(400);
    expect((await translate([])).status).toBe(400);
    expect((await translate(['x'])).status).toBe(400);
    expect((await translate([says('Hallo')], { source_language: 'xx' })).body.code).toBe('invalid_language');
    expect((await preview('a\u0000b')).status).toBe(400);
  });
});

describe('visitors\' messages', () => {
  beforeEach(() => turnOn());

  it('each member reads their own language, and a colleague who reads the same one costs nothing', async () => {
    const id = says('Hallo, wo bleibt eigentlich mein Paket?');
    expect(views((await translate([id])).body)).toMatchObject([{ target_language: 'tr', status: 'ready' }]);
    state.user = ALI;
    expect(views((await translate([id])).body)).toMatchObject([{ target_language: 'fa' }]);
    expect((await reading('tr')).body).toEqual({ reading_language: 'tr', reading_language_chosen: true });
    expect(views((await translate([id])).body)).toMatchObject([{ target_language: 'tr' }]);
    expect(ai.calls).toHaveLength(2);
    // Sara's own choice was never touched, and "as my panel" is there again.
    expect(state.db.tables.profiles.find((p) => p.id === SARA)?.chat_reading_language).toBeNull();
    expect((await reading(null)).body).toEqual({ reading_language: 'fa', reading_language_chosen: false });
    expect((await reading('xx')).body.code).toBe('invalid_language');
  });

  it('only what the visitor wrote, in this conversation, with something in it', async () => {
    const elsewhere = addConversation(state.db);
    const wanted = says('Hallo, wo bleibt mein Paket?');
    const left = [
      addMessage(state.db, chat, 'agent', 'Bir bakayım'), addMessage(state.db, chat, 'ai', 'Einen Moment'), addMessage(state.db, chat, 'system', 'closed'),
      addMessage(state.db, elsewhere, 'contact', 'Hallo dort drüben'), says(''), says(ERASED_MESSAGE_BODY), says('x '.repeat(TRANSLATION_LIMITS.textChars / 2 + 1)), randomUUID(),
    ];
    const { body } = await translate([...left, wanted, wanted]);
    expect(body).toMatchObject({ limited: false, stopped: null, results: [{ message_id: wanted }] });
    expect(body.results).toHaveLength(1);
    expect(ai.calls).toHaveLength(1);
  });

  it('three at a time, and all of them answered in the order they were asked for', async () => {
    ai.answer({ kind: 'ok', delayMs: 200 });
    const list = Array.from({ length: 7 }, (_, i) => says(`Hallo, das ist die Frage Nummer ${'abcdefg'[i]}`));
    const pending = translate(list).then((r) => r.body);
    await vi.waitFor(() => expect(ai.calls).toHaveLength(3));
    const body = await pending;
    expect(body.results.map((r: InboundTranslationResult) => r.message_id)).toEqual(list);
    expect(ai.calls).toHaveLength(7);
  });

  it('no credit stops the batch: what is stored is still answered, nothing more is tried', async () => {
    const stored = says('Guten Tag, ist jemand da?');
    await translate([stored]);
    state.refuse = 'ai_allowance_exhausted';
    const list = Array.from({ length: 8 }, (_, i) => says(`Noch eine Frage, und zwar ${'abcdefgh'[i]}`));
    const { body } = await translate([...list, stored]);
    expect(body.stopped).toBe('ai_allowance_exhausted');
    expect(body.results.length).toBeLessThanOrEqual(1 + TRANSLATION_LIMITS.concurrency);
    expect(body.results.at(-1)).toMatchObject({ message_id: stored, translation: { status: 'ready' } });
    expect(ai.calls).toHaveLength(1);
  });

  it('a failure stays until a person asks again', async () => {
    ai.answer({ kind: 'raw', answer: 'no' });
    const id = says('Hallo, wo bleibt mein Paket?');
    expect(views((await translate([id])).body)).toMatchObject([{ status: 'failed', error: 'invalid_answer' }]);
    ai.answer({ kind: 'ok' });
    expect(views((await translate([id])).body)).toMatchObject([{ status: 'failed' }]);
    expect(ai.calls).toHaveLength(1);
    expect(views((await translate([id], { retry: true })).body)).toMatchObject([{ status: 'ready', attempt: 2 }]);
  });

  it('teaches what the visitor writes in: the newest message that is long enough to say so', async () => {
    const old = says('Bonjour, je cherche ma commande depuis hier');
    const recent = says('Hallo, wo bleibt eigentlich mein Paket?');
    const short = says('ok');
    const detected = () => state.db.tables.conversation_translation_settings[0].detected_visitor_language;
    ai.answer({ kind: 'ok', source_language: 'en' });
    await translate([short]);
    expect(detected() ?? null).toBeNull();
    ai.answer({ kind: 'ok', source_language: 'de' });
    await translate([recent]);
    expect(detected()).toBe('de');
    // An older message asked for by hand does not take it back.
    ai.answer({ kind: 'ok', source_language: 'fr' });
    await translate([old]);
    expect(detected()).toBe('de');
    // Nor does the operator's word for one message.
    await translate([says('Dobrý den, kde je moje objednávka')], { source_language: 'cs' });
    expect(detected()).toBe('de');
    expect((await settings()).body).toMatchObject({ visitor_language: 'de', visitor_language_source: 'detected' });
    // The operator's choice wins and stays.
    await save({ visitor_language: 'nl' });
    await translate([says('Vielen Dank für die schnelle Hilfe')]);
    expect((await settings()).body).toMatchObject({ visitor_language: 'nl', visitor_language_source: 'operator' });
  });
});

describe('a reply before it is sent', () => {
  beforeEach(async () => {
    await turnOn();
    await save({ visitor_language: 'de' }).expect(200);
  });

  it('is translated into the visitor\'s language once per text and draft, line breaks kept', async () => {
    const draft = randomUUID();
    const text = '  Merhaba,\n\nsiparişiniz yolda.  ';
    const { body } = await preview(text, { draft_id: draft });
    expect(body.translation).toMatchObject({ direction: 'outbound', status: 'ready', target_language: 'de', original: text, text: `[de] ${text}`, corrected: false });
    expect((await preview(text, { draft_id: draft })).body.translation.id).toBe(body.translation.id);
    expect(ai.calls).toHaveLength(1);
    // Another draft is another reply.
    expect((await preview(text)).body.translation.id).not.toBe(body.translation.id);
    expect(state.db.tables.conversation_messages ?? []).toEqual([]);
  });

  it('refuses an empty or too long text, and a language nobody knows', async () => {
    expect((await preview(' \n ')).body.code).toBe('translation_empty');
    const long = await preview('a '.repeat(TRANSLATION_LIMITS.textChars));
    expect([long.status, long.body.code]).toEqual([413, 'translation_text_too_long']);
    await save({ visitor_language: null });
    const unknown = await preview('Merhaba');
    expect([unknown.status, unknown.body.code]).toEqual([409, 'visitor_language_unknown']);
    expect(ai.calls).toHaveLength(0);
  });

  it('a correction is the operator\'s own, free, and says which amounts and links it lost', async () => {
    const { id } = (await preview('Tutar 1.299,00 € https://shop.example/a')).body.translation;
    const saved = await correct(id, 'Der Betrag: https://shop.example/a');
    expect(saved.body.missing).toEqual(['1.299,00 €']);
    expect(saved.body.translation).toMatchObject({ corrected: true, text: 'Der Betrag: https://shop.example/a', original: 'Tutar 1.299,00 € https://shop.example/a' });
    // Back to the model's own words is not a correction.
    expect((await correct(id, '[de] Tutar 1.299,00 € https://shop.example/a')).body).toMatchObject({ missing: [], translation: { corrected: false } });
    expect((await correct(id, '  ')).body.code).toBe('translation_empty');
    expect(ai.calls).toHaveLength(1);
    state.user = ALI;
    const other = await correct(id, 'x');
    expect([other.status, other.body.code]).toEqual([404, 'translation_not_found']);
    expect((await correct('nonsense', 'x')).status).toBe(404);
  });

  it('a plan without the translation, or one that cannot be read, takes no correction', async () => {
    const { id } = (await preview('Merhaba, hoş geldiniz')).body.translation;
    const stored = () => state.db.tables.message_translations.find((r) => r.id === id)!.corrected_text;
    state.plan = { allowed: false };
    const off = await correct(id, 'Hallo!');
    expect([off.status, off.body.code]).toEqual([403, 'feature_not_available']);
    state.plan = { allowed: false, plan: 'error' };
    const unread = await correct(id, 'Hallo!');
    expect([unread.status, unread.body.code]).toEqual([503, 'translation_unavailable']);
    expect(stored() ?? null).toBeNull();
    state.plan = { allowed: true };
    expect((await correct(id, 'Hallo!')).status).toBe(200);
  });

  it('a visitor\'s message or a reply that was sent cannot be corrected', async () => {
    const inbound = views((await translate([says('Hallo, wo bleibt mein Paket?')])).body)[0].id;
    expect((await correct(inbound, 'x')).status).toBe(404);
    const { id } = (await preview('Merhaba, hoş geldiniz')).body.translation;
    Object.assign(state.db.tables.message_translations.find((r) => r.id === id)!, { message_id: randomUUID(), send_key: 'sent-already-1' });
    expect((await correct(id, 'x')).body.code).toBe('translation_already_sent');
  });

  it('the limit of tries and of a member', async () => {
    const draft = randomUUID();
    ai.answer({ kind: 'raw', answer: '-' });
    for (let i = 0; i < TRANSLATION_LIMITS.attempts; i++) await preview('Merhaba, hoş geldiniz', { draft_id: draft, retry: true }).expect(200);
    const spent = await preview('Merhaba, hoş geldiniz', { draft_id: draft, retry: true });
    expect([spent.status, spent.body.code]).toEqual([409, 'translation_attempts_used']);
    for (let i = TRANSLATION_LIMITS.attempts; i < TRANSLATION_LIMITS.memberTranslations; i++) await preview(`${i}. paket kargoya verildi`).expect(200);
    const limited = await preview('Bir dakika lütfen');
    expect([limited.status, limited.body.code]).toEqual([429, 'rate_limited']);
  });
});
