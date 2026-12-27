// @vitest-environment node
/**
 * `ticket` of the Inbox's rows (server/services/widget/tickets/inbox.ts): one
 * read for a whole page and for a conversation by its id, none for a chat the
 * plan has locked, the erased subject in the reader's language, and a list
 * that is there whatever becomes of that read. The REAL router over
 * fakeServiceDb.ts, which hands the ticket followed up (`previous`) over as
 * the row has it; the join itself is visitorTicketRoutes.pg.test.ts'.
 */
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';
import type { LockState } from '../../../server/services/billing/locks/state.js';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, lockedBefore: null as string | null, asked: [] as unknown[][] }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => {
    const client = fakeServiceClient(state.db);
    return {
      ...client,
      from(table: string) {
        const builder = client.from(table) as { in(column: string, ids: unknown[]): unknown };
        if (table !== 'visitor_tickets') return builder;
        const narrowed = builder.in;
        builder.in = (column, ids) => { state.asked.push(ids); return narrowed(column, ids); };
        return builder;
      },
    };
  },
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'sara', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/contactChatLocks.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/contactChatLocks.js')>();
  const locks = (): LockState => (state.lockedBefore
    ? { ...real.unlockedState(), enabled: true, conversation: { limit: 7, total: 1, locked: 1, cut: { ts: state.lockedBefore, id: null } as never } } : real.unlockedState());
  return { ...real, resolveContactChatLocks: async () => locks(), conversationLockedNow: async () => ({ locked: false, state: locks() }) };
});
vi.mock('../../../server/middleware/featureGating.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/middleware/featureGating.js')>()), enforceModule: async () => true,
}));
vi.mock('../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => rows.map((r) => ({ ...r, avatar_url: null })), hydrateContactAvatars: async () => undefined,
}));

const { conversationsRouter } = await import('../../../server/routes/conversations.js');
const { __resetOperatorLocaleCache } = await import('../../../server/services/operatorLocale.js');
const { __resetPlatformRegionCache } = await import('../../../server/services/platformRegion.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/conversations', conversationsRouter);

const WS = '11111111-1111-4111-8111-111111111111';
const list = async (query = '') => (await request(app).get(`/api/conversations?workspace_id=${WS}&queue=main&scope=all${query}`).expect(200)).body.conversations as Row[];
const ticketsListed = async () => Object.fromEntries((await list()).map((c) => [c.id, c.ticket]));
let seq = 0;
function conversation(over: Row = {}): string {
  const id = randomUUID();
  const at = new Date(Date.parse('2026-12-20T08:00:00Z') + seq++ * 1000).toISOString();
  (state.db.tables.conversations ||= []).push({
    id, workspace_id: WS, contact_id: null, status: 'open', is_spam: false, ai_state: null, assigned_to: null, subject: 'Hello', metadata: { channel: 'widget' }, created_at: at, updated_at: at, ...over,
  });
  return id;
}
/** A ticket of a conversation, and what the Inbox shows of it. */
function ticket(conversationId: string, reference: string, over: Row = {}, previous: Row | null = null): Row {
  const shown = { reference, subject: 'Broken parcel', source: 'chat', created_at: '2026-12-20T08:00:00.000Z', ...over };
  (state.db.tables.visitor_tickets ||= []).push({ conversation_id: conversationId, ...shown, previous });
  return { ...shown, follow_up_of: previous };
}
const readsOfTickets = () => state.db.reads.filter((table) => table === 'visitor_tickets').length;
const preferred = (locale: string) => { state.db.tables.profiles = [{ id: 'sara', full_name: 'Sara', email: 'sara@x.test', preferred_locale: locale }]; __resetOperatorLocaleCache(); };

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.platform_settings = [{ id: 1, region_mode: 'multi', active_locales: ['en', 'fa', 'tr'], default_locale: 'en' }];
  Object.assign(state, { lockedBefore: null, asked: [] });
  __resetPlatformRegionCache();
  preferred('en');
});

describe('the tickets of the Inbox', () => {
  it('are read once for a whole page, whatever is on it, and never for an empty one', async () => {
    expect(await list()).toEqual([]);
    expect(readsOfTickets()).toBe(0);
    const [plain, first, second] = [conversation(), conversation({ status: 'pending' }), conversation()];
    const shown = {
      [plain]: undefined,
      [first]: ticket(first, 'ABCD-EFGH-JKMN'),
      [second]: ticket(second, 'PQRS-TVWX-YZ23', { source: 'list' }, { reference: 'ABCD-EFGH-JKMN', conversation_id: first }),
    };
    expect(await ticketsListed()).toEqual(shown);
    expect(readsOfTickets()).toBe(1);
    expect(state.asked).toEqual([[second, first, plain]]);
    // One without a ticket says nothing of any.
    expect(await list(`&ids=${plain}`)).toEqual([expect.not.objectContaining({ ticket: expect.anything() })]);
    const byId = await request(app).get(`/api/conversations/${second}?workspace_id=${WS}`).expect(200);
    expect(byId.body.conversation.ticket).toEqual(shown[second]);
  });

  it('stay on the server for a chat the plan has locked: it is not asked for', async () => {
    const [old, recent] = [conversation({ created_at: '2026-10-01T08:00:00.000Z', updated_at: '2026-10-01T08:00:00.000Z' }), conversation()];
    const shown = ticket(recent, 'PQRS-TVWX-YZ23');
    ticket(old, 'ABCD-EFGH-JKMN');
    state.lockedBefore = '2026-12-01T00:00:00.000Z';
    const rows = await list();
    expect(rows.map((c) => [c.id, c.locked_by_retention, c.ticket])).toEqual([[recent, false, shown], [old, true, undefined]]);
    expect(state.asked).toEqual([[recent]]);
    expect(JSON.stringify(rows)).not.toContain('ABCD-EFGH-JKMN');
  });

  it('say of an erased subject that it was erased, as the message beside it does', async () => {
    const id = conversation();
    ticket(id, 'ABCD-EFGH-JKMN', { subject: '[deleted by user request]' });
    const subjects = [];
    for (const locale of ['fa', 'en']) { preferred(locale); subjects.push(((await ticketsListed())[id] as Row).subject); }
    expect(subjects).toEqual(['این پیام به درخواست بازدیدکننده پاک شده است', 'Deleted at the visitor\'s request']);
  });

  it('cost nobody the list: before migration 452, and while they cannot be read', async () => {
    const id = conversation();
    ticket(id, 'ABCD-EFGH-JKMN');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    state.db.missing.add('visitor_tickets');
    expect(await ticketsListed()).toEqual({ [id]: undefined });
    expect(warn).not.toHaveBeenCalled();
    state.db.missing.clear();
    state.db.failing.add('visitor_tickets');
    expect(await ticketsListed()).toEqual({ [id]: undefined });
    expect(warn.mock.calls).toEqual([['[conversations] tickets not read:', 'visitor_tickets unavailable']]);
    warn.mockRestore();
  });
});
