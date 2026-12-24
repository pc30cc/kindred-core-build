// @vitest-environment node
/**
 * When a messenger contact's photo is asked for: once a week at most, whether
 * or not they have one, and never on a provider that gives no photos. A
 * message must not cost a lookup each time.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ contact: null as Row | null, reads: 0, requested: [] as Row[] }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const api: Record<string, unknown> = {
        select: () => api,
        eq: () => api,
        maybeSingle: async () => { state.reads += 1; return { data: state.contact, error: null }; },
      };
      return api;
    },
  }),
}));
vi.mock('../../../server/services/channels/operations.js', () => ({
  requestProviderOperation: async (_config: unknown, input: Row) => { state.requested.push(input); return { id: 'op-1' }; },
  isContactBeingFetched: async () => false,
}));

const { syncTelegramContactAvatar } = await import('../../../server/services/channels/telegram/avatarSync.js');

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const asked = async (contact: Row, provider = 'telegram') => {
  state.contact = { id: 'c-1', avatar_url: null, avatar_storage_key: null, metadata: {}, ...contact };
  await syncTelegramContactAvatar({} as never, { provider, workspaceId: 'ws-1', integrationId: 'int-1', contactId: 'c-1', telegramUserId: '42' });
  return state.requested.length > 0;
};

beforeEach(() => {
  state.contact = null;
  state.reads = 0;
  state.requested = [];
});

describe('a messenger contact\'s photo', () => {
  it('is asked for on their first message, and again after a week', async () => {
    expect(await asked({})).toBe(true);
    expect(state.requested[0]).toMatchObject({ operation: 'avatar_fetch', workspaceId: 'ws-1', request: { contact_id: 'c-1' } });
    state.requested = [];
    expect(await asked({ avatar_storage_key: 'workspace/ws-1/avatars/telegram/42.jpg', metadata: { avatar_synced_at: ago(8) } })).toBe(true);
    state.requested = [];
    expect(await asked({ metadata: { avatar_synced_at: ago(8) } })).toBe(true);
  });

  it('is not asked for again within the week, also when they had none', async () => {
    expect(await asked({ metadata: { avatar_synced_at: ago(1) } })).toBe(false);
    expect(await asked({ avatar_storage_key: 'workspace/ws-1/avatars/telegram/42.jpg', metadata: { avatar_synced_at: ago(1) } })).toBe(false);
  });

  it('is asked for when nothing says it was, whatever picture the contact came with', async () => {
    expect(await asked({ avatar_url: 'https://crm.example.test/p.jpg' })).toBe(true);
    state.requested = [];
    expect(await asked({ metadata: { avatar_synced_at: 'yesterday' } })).toBe(true);
  });

  it('is never asked for on WhatsApp, which gives none', async () => {
    expect(await asked({}, 'whatsapp')).toBe(false);
    expect(state.reads).toBe(0);
    for (const provider of ['bale', 'instagram', 'x']) {
      state.requested = [];
      expect(await asked({}, provider)).toBe(true);
    }
  });
});
