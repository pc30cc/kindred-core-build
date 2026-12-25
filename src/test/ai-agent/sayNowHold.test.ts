/**
 * Say Now (sayNow.ts) and who holds the chat: it speaks only in a chat the AI
 * still has. One handed to the team, taken over, assigned to a person or
 * closed is answered 409 `not_ai_managed` and the visitor reads nothing, also
 * when that happened while the model was writing. A request sent twice (the
 * same client_message_id) is one message and one charge.
 *
 * The database is in memory; only the model, the billing Run, the realtime
 * publisher and the settings / platform reads are stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';
import { makeSettings } from './helpers/engineFixtures.js';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  modelCalls: 0,
  whileWriting: null as null | (() => void | Promise<void>),
  settled: 0,
  failed: [] as string[],
  runError: null as Error | null,
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(h.db) }));
vi.mock('../../../server/services/ai/index.js', () => ({
  resolveAIConfig: async () => ({ provider: 'openai', model: 'gpt-6-luna' }),
  executeAICompletion: async () => {
    h.modelCalls++;
    await h.whileWriting?.();
    return { text: `Your order ships tomorrow. (${h.modelCalls})`, provider: 'openai', model: 'gpt-6-luna' };
  },
}));
vi.mock('../../../server/services/ai-billing/runContext.js', () => ({
  beginAiRunGuarded: async () => { if (h.runError) throw h.runError; return { runId: 'r-1', stepSeq: 1 }; },
  settleAiRun: async () => { h.settled++; },
  failAiRun: async (_c: unknown, _r: unknown, why: string) => { h.failed.push(why); },
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({
  publishOperatorEvent: async () => undefined,
  publishConversationEvent: async () => undefined,
  buildMessageEnvelope: (m: unknown) => m,
}));
vi.mock('../../../server/services/chatRouting.js', () => ({ routeConversationToOperator: async () => ({ outcome: 'queued' }) }));
vi.mock('../../../server/services/channels/outbound.js', () => ({ ensureOutboundIntent: async () => undefined, channelOutboundStop: async () => null }));
vi.mock('../../../server/services/channels/telegram/offlineDelivery.js', () => ({ maybeQueueTelegramOfflineScreen: async () => false }));
vi.mock('../../../server/services/ai-agent/settings.js', () => ({
  getOrCreateSettings: async () => makeSettings(),
  resolveWorkspaceAgentLogoUrl: async () => null,
}));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['en'],
}));

const { AiBillingError } = await import('../../../server/services/ai-billing/errors.js');
const { operatorSayNow } = await import('../../../server/services/ai-agent/sayNow.js');

const WS = 'ws-1';
let conv: Row;
const aiLines = () => (h.db.tables.conversation_messages || []).filter((m) => m.sender_type === 'ai');
const say = (clientMessageId?: string, conversationId = 'conv-1') =>
  operatorSayNow({} as never, { workspaceId: WS, conversationId, operatorId: 'u-1', body: 'it ships tomorrow', clientMessageId });

const TAKEN: Array<[string, () => void]> = [
  ['handed to the team', () => { conv.metadata = { ai_state: 'needs_human', managed_by_ai: false, ai_handoff_requested: true }; }],
  ['taken over', () => { conv.metadata = { ai_state: 'human_active', human_takeover_at: '2026-01-01T10:00:00.000Z' }; conv.assigned_to = 'u-2'; }],
  ['assigned to a person', () => { conv.assigned_to = 'u-2'; }],
  ['closed', () => { conv.status = 'closed'; }],
  ['ended, its AI state reset', () => { conv.status = 'resolved'; conv.metadata = { ai_state: null, managed_by_ai: false }; }],
];

beforeEach(() => {
  h.db = createFakeServiceDb();
  Object.assign(h, { modelCalls: 0, whileWriting: null, settled: 0, failed: [], runError: null });
  conv = { id: 'conv-1', workspace_id: WS, status: 'open', assigned_to: null, metadata: { ai_state: 'ai_managed', managed_by_ai: true } };
  h.db.tables.conversations = [conv];
  h.db.tables.conversation_messages = [
    { id: 'm-1', conversation_id: 'conv-1', sender_type: 'contact', body: 'Where is my order?', metadata: {}, created_at: '2026-01-01T09:00:00.000Z' },
  ];
  h.db.rpc = (fn, args) => {
    if (fn !== 'patch_conversation_metadata') return { data: null, error: null };
    for (const [key, want] of Object.entries((args.p_expected as Row | undefined) ?? {})) {
      const now = key === 'assigned_to' || key === 'status' ? conv[key] : (conv.metadata as Row)[key];
      if (String(now ?? '') !== String(want ?? '')) return { data: null, error: null };
    }
    conv.metadata = { ...(conv.metadata as Row), ...(args.p_patch as Row) };
    return { data: conv.metadata, error: null };
  };
});

describe('Say Now speaks only in a chat the AI has', () => {
  it('an AI-held chat: delivered, charged, and still the AI\'s', async () => {
    expect(await say()).toMatchObject({ ok: true, text: 'Your order ships tomorrow. (1)' });
    expect(aiLines()).toHaveLength(1);
    expect(h.settled).toBe(1);
    expect((conv.metadata as Row).ai_state).toBe('ai_managed');
  });

  it.each(TAKEN)('%s before it: 409, nothing sent, no model call', async (_name, take) => {
    take();
    const before = structuredClone(conv);
    expect(await say()).toMatchObject({ ok: false, reason: 'not_ai_managed', httpStatus: 409 });
    expect(aiLines()).toEqual([]);
    expect(h.modelCalls).toBe(0);
    expect(conv).toEqual(before);
  });

  it.each(TAKEN)('%s while the model writes: 409, nothing sent, and the chat stays theirs', async (_name, take) => {
    let after: Row = {};
    h.whileWriting = () => { take(); after = structuredClone(conv); };
    expect(await say()).toMatchObject({ ok: false, reason: 'not_ai_managed', httpStatus: 409 });
    expect(aiLines()).toEqual([]);
    expect(conv).toEqual(after);
    expect(h.settled + h.failed.length).toBe(1);
    expect((h.db.tables.ai_agent_runs || []).map((r) => r.status)).toEqual(['skipped']);
  });
});

describe('the AI credit is used up', () => {
  const REFUSED = { ok: false, reason: 'ai_allowance_exhausted', httpStatus: 403 };

  it('before the message or while it is written: the code says so, nothing is sent', async () => {
    h.runError = new AiBillingError('ai_allowance_exhausted', 'refused', 403);
    expect(await say()).toEqual(REFUSED);
    h.runError = null;
    h.whileWriting = () => { throw new AiBillingError('ai_allowance_exhausted', 'refused', 403); };
    expect(await say()).toEqual(REFUSED);
    expect(aiLines()).toEqual([]);
  });

  it('another refusal keeps its own', async () => {
    h.runError = new AiBillingError('billing_rate_not_configured', 'refused', 503);
    expect(await say()).toMatchObject({ ok: false, reason: 'llm_failed', httpStatus: 503 });
  });
});

describe('a request sent twice', () => {
  const ID = 'c1b9e1b0-0000-4000-8000-000000000001';

  it('answers with the message already delivered, without the model or a charge, even after the chat was taken', async () => {
    const first = await say(ID);
    expect(aiLines()[0].metadata).toMatchObject({ client_message_id: ID });
    TAKEN[1][1]();
    expect(await say(ID)).toEqual(first);
    expect(aiLines()).toHaveLength(1);
    expect([h.modelCalls, h.settled]).toEqual([1, 1]);
  });

  it('waits for the first one while it is still being written', async () => {
    const [a, b] = await Promise.all([say(ID), say(ID)]);
    expect(b).toEqual(a);
    expect(aiLines()).toHaveLength(1);
    expect([h.modelCalls, h.settled]).toEqual([1, 1]);
  });

  it('the first one was delivered by another process meanwhile: its message is the answer, and this one is not charged', async () => {
    h.whileWriting = () => {
      h.db.tables.conversation_messages!.push({ id: 'm-other', conversation_id: 'conv-1', sender_type: 'ai', body: 'It ships tomorrow.', metadata: { client_message_id: ID, run_id: 'run-other' }, created_at: '2026-01-01T09:01:00.000Z' });
    };
    expect(await say(ID)).toEqual({ ok: true, messageId: 'm-other', text: 'It ships tomorrow.', runId: 'run-other' });
    expect(aiLines()).toHaveLength(1);
    expect(h.settled).toBe(0);
    expect(h.failed).toHaveLength(1);
  });

  it('two different requests are two messages', async () => {
    await say(ID);
    await say('c1b9e1b0-0000-4000-8000-000000000002');
    expect(aiLines()).toHaveLength(2);
  });
});
