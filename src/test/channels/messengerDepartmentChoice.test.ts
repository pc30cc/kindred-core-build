// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the provider payloads and test doubles are intentionally untyped. */
/**
 * The department a customer picks in a bot channel's menu is saved on their
 * own conversation, on every such channel: the thread is named by the channel
 * that carries it. Taps run through Core's real callback handler; the
 * database, the plugin and the outbound queue are fakes. A channel that shows
 * no buttons (X) asks for no choice.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;
const SALES = '7a0e7f1e-0000-4000-8000-000000000001';
const SUPPORT = '7a0e7f1e-0000-4000-8000-000000000002';
const state = vi.hoisted(() => ({
  conversations: [] as Row[],
  queued: [] as Row[],
  departments: [] as Array<{ id: string; name: string }>,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (name: string, args: Row) => {
      const row = state.conversations.find((c) => c.id === args.p_conversation_id);
      if (name !== 'patch_conversation_metadata' || !row) return { data: null, error: { message: `no ${name}` } };
      row.metadata = { ...row.metadata, ...args.p_patch };
      return { data: row.metadata, error: null };
    },
    from: () => {
      let rows = state.conversations;
      const api: Row = {
        select: () => api, order: () => api, limit: () => api,
        eq: (column: string, value: unknown) => { rows = rows.filter((row) => row[column] === value); return api; },
        in: (column: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[column])); return api; },
        contains: (_column: string, part: Row) => {
          rows = rows.filter((row) => Object.entries(part).every(([key, value]) => row.metadata[key] === value));
          return api;
        },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      };
      return api;
    },
  }),
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['en'],
}));
vi.mock('../../../server/services/plugins/state.js', () => ({
  getInstallation: async () => ({ id: 'inst-1', settings: {} }),
  getPlatformState: async () => ({ policy: {} }),
}));
vi.mock('../../../server/services/plugins/secrets.js', () => ({ hasPluginSecret: async () => true }));
vi.mock('../../../server/services/channels/integrations.js', () => ({ getIntegrationForInstallation: async () => ({ id: 'int-1' }) }));
vi.mock('../../../server/services/channels/providerActions.js', () => ({
  enqueueProviderActions: async (_config: unknown, job: { actions: Row[] }) => { state.queued.push(...job.actions); return true; },
}));
vi.mock('../../../server/services/conversationEvents.js', () => ({ recordConversationEvent: async () => undefined }));
vi.mock('../../../server/services/calls/departments.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/departments.js')>()),
  resolveWidgetVisibleDepartments: async () => state.departments,
}));

const { handleTelegramCallbackQuery, handleTelegramInboundFlow, isTelegramMenuInput } = await import('../../../server/services/channels/telegram/runtime.js');

const tap = (provider: string, data: string) => handleTelegramCallbackQuery({} as never, {
  workspaceId: 'ws-1',
  provider,
  update: { callback_query: { id: 'cb-1', data, from: { language_code: 'en' }, message: { message_id: 5, chat: { id: '4242' } } } },
});
const conversation = (id: string, provider: string, fields: Row = {}): Row => ({
  id, workspace_id: 'ws-1', status: 'open',
  metadata: { channel: provider, channel_thread_key: `${provider}:int-1:4242`, department_pending: 'true' }, ...fields,
});
const screen = () => state.queued.find((action) => action.kind === 'edit_message') as Row;

beforeEach(() => {
  state.conversations = [];
  state.queued = [];
  state.departments = [{ id: SALES, name: 'Sales' }, { id: SUPPORT, name: 'Support' }];
});

describe('the department a customer picks', () => {
  it.each(['telegram', 'bale', 'whatsapp', 'instagram'])('is saved on their %s conversation', async (provider) => {
    state.conversations = [
      // Another channel's thread, and another workspace's.
      conversation('other-channel', provider === 'telegram' ? 'bale' : 'telegram'),
      conversation('other-workspace', provider, { workspace_id: 'ws-2' }),
      conversation('theirs', provider),
    ];
    await tap(provider, `tg:dept:${SUPPORT}`);
    const saved = Object.fromEntries(state.conversations.map((row) => [row.id, row.metadata.department_id]));
    expect(saved).toEqual({ 'other-channel': undefined, 'other-workspace': undefined, theirs: SUPPORT });
    expect(state.conversations[2].metadata).toMatchObject({ department_name: 'Support', department_pending: 'false' });
    expect(screen().text).toContain('Support');
  });

  it('is saved on a resolved one, which their next message continues', async () => {
    state.conversations = [conversation('theirs', 'telegram', { status: 'resolved' })];
    await tap('telegram', `tg:dept:${SALES}`);
    expect(state.conversations[0].metadata.department_id).toBe(SALES);
  });
});

describe('the first message of a customer', () => {
  const message = (provider: string, text: string) => ({
    provider, workspaceId: 'ws-1', integrationId: 'int-1', externalChatId: '4242', externalUserId: '42', text, senderLanguage: 'en',
  }) as never;
  const write = async (provider: string, text: string) => {
    state.conversations = [conversation('theirs', provider, { metadata: { channel: provider } })];
    return handleTelegramInboundFlow({} as never, message(provider, text), 'theirs');
  };
  const asked = () => state.queued.filter((action) => action.kind === 'send_message' && action.replyMarkup);

  it.each(['telegram', 'whatsapp', 'instagram'])('is answered on %s with the departments to choose from', async (provider) => {
    await write(provider, 'My order is late');
    expect(asked()).toHaveLength(1);
    expect(state.conversations[0].metadata.department_pending).toBe('true');
  });

  it('asks for no choice on X, which could not show one', async () => {
    await write('x', 'My order is late');
    expect(asked()).toEqual([]);
    expect(state.conversations[0].metadata.department_pending).toBeUndefined();
  });

  it('goes to the only department on X too', async () => {
    state.departments = [{ id: SALES, name: 'Sales' }];
    await write('x', 'My order is late');
    expect(state.conversations[0].metadata.department_id).toBe(SALES);
  });

  it.each(['/start', 'Frequently asked questions'])('"%s" opens the menu where there is one, and is a message on X', async (text) => {
    expect(await write('telegram', text)).toMatchObject({ handled: true });
    expect(await isTelegramMenuInput({} as never, message('telegram', text))).toBe(true);
    state.queued = [];
    expect(await write('x', text)).toMatchObject({ handled: false, command: null });
    expect(asked()).toEqual([]);
    expect(await isTelegramMenuInput({} as never, message('x', text))).toBe(false);
  });
});
