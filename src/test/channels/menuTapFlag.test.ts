// @vitest-environment node
/**
 * A tap on a bot's menu is stored as a tap from its first moment
 * (services/channels/inboundProcessing.ts, with the bot's own flow of
 * channels/telegram/runtime.ts): whoever reads the thread while the menu's
 * screen is being made (an AI answer on its way to an earlier question, the
 * inbox) never takes it for something the customer wrote. Only the text the AI
 * answers instead of the menu, because the screen could not be sent, is stored
 * as their words.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  installation: null as { id: string; settings: Record<string, unknown> } | null,
  /** Reads of the installation that fail before one goes through. */
  failReads: 0,
  aiFirst: true,
  /** The AI agent's own mode answers customers. */
  aiFacing: true,
  /** Whether the menu's screen can be queued. */
  queues: true,
  /** The stored message, as it stood when the screen was queued. */
  whileSending: [] as Row[],
  aiRuns: [] as Row[],
  routed: [] as Row[],
  pushed: [] as Row[],
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/plugins/state.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/plugins/state.js')>()),
  getInstallation: async () => {
    if (state.failReads > 0) { state.failReads--; throw new Error('installation read failed'); }
    return state.installation;
  },
}));
vi.mock('../../../server/services/plugins/secrets.js', () => ({ hasPluginSecret: async () => true }));
vi.mock('../../../server/services/channels/integrations.js', () => ({
  getIntegrationForInstallation: async () => ({ id: 'int-1', workspace_id: 'ws-1' }),
  updateIntegration: async () => undefined,
}));
vi.mock('../../../server/services/channels/providerActions.js', () => ({
  enqueueProviderActions: async () => { state.whileSending.push(structuredClone(stored())); return state.queues; },
}));
vi.mock('../../../server/services/channels/telegram/settings.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/channels/telegram/settings.js')>()),
  resolveTelegramHandlingMode: async () => ({ mode: state.aiFirst ? 'ai_first' : 'human_only', aiAvailable: state.aiFirst }),
}));
vi.mock('../../../server/services/channels/telegram/offlineDelivery.js', () => ({ maybeQueueTelegramOfflineScreen: async () => false, isWorkspaceUnreachable: async () => false }));
vi.mock('../../../server/services/channels/telegram/departmentPicker.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/channels/telegram/departmentPicker.js')>()),
  resolveDepartmentPickerScreen: async () => null,
}));
vi.mock('../../../server/services/channels/telegram/avatarSync.js', () => ({ syncTelegramContactAvatar: async () => undefined }));
vi.mock('../../../server/services/channels/telegram/mediaIngest.js', () => ({
  requestTelegramMediaFetch: async (_c: unknown, a: { attachments: Row[] }) => ({ outcomes: a.attachments.map((file) => ({ ...file, status: 'pending' })) }),
}));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['en'],
}));
vi.mock('../../../server/services/ai-agent/effectiveMode.js', () => ({ resolveEffectiveAiMode: async () => ({ visitorFacing: state.aiFacing }) }));
vi.mock('../../../server/services/conversationEvents.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/conversationEvents.js')>()),
  recordConversationEvent: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/conversationLifecycle.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/conversationLifecycle.js')>()),
  applyInboundConversationLifecycle: async () => ({ transition: 'none', reason: 'test' }),
}));
vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/push/index.js', () => ({ notifyInboundMessage: async (_c: unknown, a: Row) => { state.pushed.push(a); } }));
vi.mock('../../../server/services/ai-agent/engine.js', () => ({
  maybeRunAiAssistantAfterVisitorMessage: async (_c: unknown, a: Row) => { state.aiRuns.push(a); return { action: 'skipped' }; },
}));
vi.mock('../../../server/services/chatRouting.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/chatRouting.js')>()),
  routeHumanBoundConversation: async (_c: unknown, a: Row) => { state.routed.push(a); return null; },
}));

const { processInboundMessage } = await import('../../../server/services/channels/inboundProcessing.js');
type Inbound = Parameters<typeof processInboundMessage>[1];

const stored = () => state.db.tables.conversation_messages!.at(-1)!;
/** The flag as the readers of a thread see it, and whether the message counts as seen. */
const flagOf = (row: Row) => {
  const meta = row.metadata as Row;
  return { event: meta.channel_menu_event ?? null, command: meta.channel_menu_command ?? null, seen: Boolean(row.seen_at) };
};
const TAP = (command: string) => ({ event: 'true', command, seen: true });
const WORDS = { event: null, command: null, seen: false };

let seq = 0;
const receive = (text: string, over: Partial<Inbound> = {}) => processInboundMessage({} as never, {
  provider: 'telegram', workspaceId: 'ws-1', integrationId: 'int-1', providerEventId: `ev-${++seq}`,
  externalChatId: 'chat-1', externalUserId: 'u-1', senderName: 'Visitor', senderUsername: null, senderLanguage: 'en',
  text, sentAt: null, ...over,
});

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.conversations = [{ id: 'conv-1', workspace_id: 'ws-1', status: 'open', metadata: {}, updated_at: '2026-01-01T10:00:00.000Z' }];
  state.db.rpc = (fn) => ({ data: fn === 'ensure_active_conversation' ? [{ id: 'conv-1', created: false }] : null, error: null });
  Object.assign(state, { installation: { id: 'inst-1', settings: {} }, failReads: 0, aiFirst: true, aiFacing: true, queues: true, whileSending: [], aiRuns: [], routed: [], pushed: [] });
});

describe('a tap on a bot\'s menu', () => {
  it.each(['telegram', 'bale', 'whatsapp', 'instagram'])('%s: is a tap from the moment it is stored, and has no AI turn, notice or routing', async (provider) => {
    await receive('/faq', { provider });
    const inserted = state.db.inserts.filter((i) => i.table === 'conversation_messages').map((i) => (i.row.metadata as Row).channel_menu_event);
    expect(inserted).toEqual(['true']);
    expect(state.whileSending.map(flagOf)).toEqual([TAP('faq')]);
    expect(flagOf(stored())).toEqual(TAP('faq'));
    expect([state.aiRuns, state.routed, state.pushed]).toEqual([[], [], []]);
  });

  it('is one by its button\'s label too', async () => {
    const { resolveCommandLabel, parseTelegramSettings } = await import('../../../server/services/channels/telegram/settings.js');
    await receive(resolveCommandLabel(parseTelegramSettings({}), 'fa', 'new', 'fa'));
    expect(state.whileSending.map(flagOf)).toEqual([TAP('new')]);
  });

  it('/start, which the AI greets, stays a tap, and its turn says so', async () => {
    await receive('/start');
    expect(flagOf(stored())).toEqual(TAP('start'));
    expect(state.aiRuns).toMatchObject([{ question: 'Hello', menuTap: true }]);
  });

  it('whose screen could not be sent goes to the AI as the visitor\'s words', async () => {
    state.queues = false;
    await receive('/faq', { attachments: [{ fileId: 'f-1', kind: 'photo' }] });
    expect(state.whileSending.map(flagOf)).toEqual([TAP('faq')]);
    expect(flagOf(stored())).toEqual({ ...WORDS, seen: true });
    expect((stored().metadata as Row).attachments).toEqual([{ fileId: 'f-1', kind: 'photo', status: 'pending' }]);
    expect(state.aiRuns).toMatchObject([{ question: '/faq' }]);
    expect(state.aiRuns[0].menuTap).toBeFalsy();
    expect([state.routed, state.pushed]).toEqual([[], []]);
  });

  it.each([['in a bot people answer', { aiFirst: false }], ['where the AI writes to no customer', { aiFacing: false }]])('whose screen could not be sent, %s, stays a tap', async (_name, bot) => {
    Object.assign(state, { queues: false, ...bot });
    await receive('/faq');
    expect(flagOf(stored())).toEqual(TAP('faq'));
    expect([state.routed, state.pushed]).toEqual([[], []]);
  });

  it('that could not be read as one before it was stored is marked once it is', async () => {
    state.failReads = 1;
    await receive('/faq');
    expect(flagOf(stored())).toEqual(TAP('faq'));
    expect(state.aiRuns).toEqual([]);
  });

  it('that the bot\'s flow could not handle is a message for the team, unread', async () => {
    state.db.beforeInsert = (table) => { if (table === 'conversation_messages') state.failReads = 1; };
    await receive('/faq');
    expect(flagOf(stored())).toEqual(WORDS);
    expect(state.pushed).toHaveLength(1);
    expect(state.routed).toHaveLength(1);
  });
});

it.each([['telegram', 'Where is my order?'], ['x', '/start']])('on %s, "%s" is the visitor\'s words', async (provider, text) => {
  await receive(text, { provider });
  expect(flagOf(stored())).toEqual(WORDS);
  expect(state.aiRuns).toMatchObject([{ question: text }]);
});
