// @vitest-environment node
/**
 * Who never learns of a translation (docs/visitor-widget/P2B.md §8 and §11):
 *
 *   - the visitor: GET /api/widget/poll and /history carry the message that
 *     was sent and nothing of the operator's own words, and read neither
 *     table; the settings event goes to the operators' channel only;
 *   - the model: one text without links and addresses, nothing about people;
 *   - the logs: ids, tries and codes, in success and in every failure.
 *
 * The real widget router, publisher, translation service and AI client run;
 * the database is in memory and the AI Runtime a fake one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { startFakeAiRuntime, type FakeAiRuntime } from '../../../e2e/harness/fakeAiRuntime';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';
import { SARA, WS, addConversation, addMessage, seedWorld } from './translationWorld';

type Next = () => void;
const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  published: [] as Array<{ channel: string; envelope: { type: string; payload: Record<string, unknown> } }>,
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/realtime/resolvePublisher.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/resolvePublisher.js')>()),
  resolvePublisher: async () => ({
    publish: async (channel: string, envelope: never) => { state.published.push({ channel, envelope }); return { ok: true }; },
  }),
}));
vi.mock('../../../server/services/widget/visitorIdentity.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/visitorIdentity.js')>()),
  readVisitorCookie: () => ({ v: 'visitor-1' }),
}));
vi.mock('../../../server/services/widget/security.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/security.js')>()),
  enforceWidgetToken: (_req: unknown, _res: unknown, next: Next) => next(),
  enforceOrigin: (_req: unknown, _res: unknown, next: Next) => next(),
}));
vi.mock('../../../server/services/widget/configSnapshot.js', async (orig) => {
  const { chatWidgetTemplate } = await import('../../../shared/widgetTemplates.js');
  return {
    ...(await orig<typeof import('../../../server/services/widget/configSnapshot.js')>()),
    workspaceChatTemplate: async () => ({ id: 't2', descriptor: chatWidgetTemplate('t2'), options: {} }),
    getWorkspaceWidgetSnapshot: async () => ({
      settings: {}, workspace: { id: 'ws', name: 'Acme' }, availabilityPrefs: { memberIds: [], prefsByUser: new Map() },
    }),
  };
});
vi.mock('../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => rows,
  createStorageUrlResolver: () => ({ user: async () => null }),
}));
vi.mock('../../../server/services/ai-billing/runContext.js', () => ({
  beginAiRunGuarded: async () => null, recordStepUsage: async () => undefined, settleAiRun: async () => undefined, failAiRun: async () => undefined,
  allocateStepSeq: () => 1, recordFailedAttempt: async () => undefined, isModelPricedForRun: async () => true, ensureBudgetForAttempt: async () => undefined,
}));

const { widgetRouter } = await import('../../../server/routes/widget.js');
const { translateOne, __resetTranslationLimits } = await import('../../../server/services/translation/translate.js');
const { saveTranslationSettings } = await import('../../../server/services/translation/settings.js');
const { resetAiHealth } = await import('../../../server/services/ai/index.js');

let ai: FakeAiRuntime;
let config: never;
let app: express.Express;
let chat: string;

beforeAll(async () => {
  ai = await startFakeAiRuntime();
  config = { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k', aiRuntimeBaseUrl: ai.url, aiRuntimeInternalSecret: ai.secret } as never;
  app = express();
  app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
  app.use(express.json());
  app.use('/api/widget', widgetRouter);
});
afterAll(() => ai.close());
beforeEach(() => {
  state.db = createFakeServiceDb();
  seedWorld(state.db);
  chat = addConversation(state.db, { metadata: { visitor_id: 'visitor-1' } });
  state.published.length = 0;
  ai.reset();
  resetAiHealth();
  __resetTranslationLimits();
});

describe('the visitor', () => {
  it('reads the reply as it was sent, on every route of the widget, and nothing says it is a translation', async () => {
    const asked = addMessage(state.db, chat, 'contact', 'Wo ist mein Paket?');
    const reply = addMessage(state.db, chat, 'agent', 'Ihr Paket ist unterwegs.', { metadata: { client_message_id: 'send-1' } });
    state.db.tables.conversation_translation_settings = [{ conversation_id: chat, workspace_id: WS, enabled: true, visitor_language: 'de' }];
    const row = { workspace_id: WS, conversation_id: chat, status: 'ready', corrected_text: null, updated_at: new Date().toISOString() };
    state.db.tables.message_translations = [
      { ...row, id: randomUUID(), direction: 'inbound', message_id: asked, target_language: 'tr', translated_text: 'Paketim nerede?' },
      { ...row, id: randomUUID(), direction: 'outbound', message_id: reply, source_text: 'Paketiniz yolda.', target_language: 'de', translated_text: 'Ihr Paket ist unterwegs.', send_key: 'send-1' },
    ];
    for (const path of ['poll', 'history']) {
      const res = await request(app).get(`/api/widget/${path}`).query({ workspace_id: WS, conversation_id: chat, visitor_id: 'visitor-1' });
      expect(res.status, path).toBe(200);
      const text = JSON.stringify(res.body);
      expect(text, path).toContain('Ihr Paket ist unterwegs.');
      expect(text, path).not.toMatch(/Paketiniz|Paketim|translat/i);
    }
    expect(state.db.reads).not.toContain('message_translations');
    expect(state.db.reads).not.toContain('conversation_translation_settings');
  });

  it('is not told that translation was turned on', async () => {
    await saveTranslationSettings(config, { workspaceId: WS, conversationId: chat, actorId: SARA, current: null, patch: { enabled: true, visitor_language: 'de' } });
    await vi.waitFor(() => expect(state.published.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.published.map((p) => p.channel)).toEqual([`ws:${WS}:inbox`]);
    expect(state.published[0].envelope.payload).toEqual({
      kind: 'translation_settings_changed', conversation_id: chat, workspace_id: WS, actor_id: SARA,
    });
  });
});

describe('the model and the logs', () => {
  it('the model gets no link, address or person; the logs get no text at all', async () => {
    const logs: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : JSON.stringify(a) ?? String(a))).join(' ')); }));
    const text = 'Geheimnis: mein Konto ist kunde@mail.example, siehe https://shop.example/konto?token=abc';
    const run = () => translateOne(config, {
      workspaceId: WS, conversationId: chat, actorId: SARA, of: { messageId: addMessage(state.db, chat, 'contact', text) }, text, sourceLanguage: null, targetLanguage: 'tr',
    }, { prior: null, retry: false });
    for (const answer of [{ kind: 'ok' }, { kind: 'cut' }, { kind: 'raw', answer: text }, { kind: 'error', providerStatus: 400, errorClass: 'bad_request' }] as const) {
      ai.answer(answer);
      await run();
    }
    // A database that fails, too.
    const rpc = state.db.rpc!;
    state.db.rpc = (fn, args) => (fn === 'message_translation_finish' ? { data: null, error: { code: '22000', message: `bad value ${text}` } } : rpc(fn, args));
    ai.answer({ kind: 'ok' });
    await expect(run()).rejects.toThrow(/^\[translation\] storing a translation failed \(22000\)$/);
    spies.forEach((spy) => spy.mockRestore());

    expect(ai.calls.length).toBeGreaterThanOrEqual(5);
    for (const call of ai.calls) expect(JSON.stringify(call)).not.toMatch(/kunde@|shop\.example|token=|Sara/);
    expect(logs.some((line) => line.includes('[translation]'))).toBe(true);
    expect(logs.join('\n')).not.toMatch(/Geheimnis|kunde|shop\.example|Konto/);
  });
});
