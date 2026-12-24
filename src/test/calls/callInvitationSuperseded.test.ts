/**
 * One waiting call invitation in a chat: a newer one cancels the earlier,
 * and its card, the visitor's page and the operator who waits on it are told,
 * as for every other end of an invitation. The conversation's own end takes
 * it along, and inviting continues a conversation that has ended, unless the
 * plan locks it. A read of it that fails is not taken for an invitation that
 * is gone.
 *
 * The real service over ../callWidget/fakeDb.ts; realtime is recorded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';

type Row = Record<string, unknown>;
const reads = vi.hoisted(() => ({ fail: null as null | { message: string; code?: string } }));
const told = vi.hoisted(() => [] as Array<{ to: 'visitor' | 'operators'; invitation: unknown; status: unknown }>);

const failingRead = { from: () => failingRead, select: () => failingRead, eq: () => failingRead, maybeSingle: async () => ({ data: null, error: reads.fail }) };
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => (reads.fail ? failingRead : fakeClient) }));
const plan = vi.hoisted(() => ({ lockedBefore: null as string | null }));
vi.mock('../../../server/services/contactChatLocks.js', async (original) => ({
  ...(await original<object>()),
  conversationLockedNow: async (_c: unknown, _ws: string, row: { updated_at?: string | null }) => ({
    locked: !!plan.lockedBefore && String(row.updated_at) < plan.lockedBefore,
    state: { enabled: true, conversation: { limit: 30 } },
  }),
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({
  buildMessageEnvelope: (m: unknown) => m,
  publishConversationEvent: async (_c: unknown, _ws: string, _conv: string, m: { metadata: Row }) => {
    told.push({ to: 'visitor', invitation: m.metadata.invitation_id, status: m.metadata.status });
  },
  publishOperatorEvent: async (_c: unknown, e: Row) => {
    if (e.kind === 'call_invitation_changed') told.push({ to: 'operators', invitation: e.invitation_id, status: e.status });
  },
}));

const { createInvitation, getInvitationById, validateInvitationForJoin, withdrawInvitationsOfConversations } =
  await import('../../../server/services/calls/invitations.js');
const { markSpam } = await import('../../../server/services/spam/state.js');

const invite = async (operatorUserId: string, conversationId = 'conv-1') => {
  const r = await createInvitation({} as never, { workspaceId: 'ws-1', conversationId, operatorUserId, channel: 'audio' });
  if (!r.ok) throw new Error('not created');
  return r.invitation;
};
const cardOf = (invitationId: string) => db.conversation_messages
  .map((m) => m.metadata as Row).find((m) => m.invitation_id === invitationId)!;

beforeEach(() => {
  reads.fail = null;
  plan.lockedBefore = null;
  told.length = 0;
  db.conversations = ['conv-1', 'conv-2'].map((id) => ({ id, workspace_id: 'ws-1', contact_id: null, visitor_session_id: null }));
  db.profiles = [];
  db.call_invitations = [];
  db.conversation_messages = [];
  db.conversation_events = [];
});

describe('a second invitation while one waits', () => {
  it('the earlier card is cancelled, and both sides are told before the new card comes', async () => {
    const first = await invite('op-1');
    const elsewhere = await invite('op-1', 'conv-2');
    told.length = 0;
    const second = await invite('op-2');

    expect(cardOf(first.id)).toMatchObject({ kind: 'call_invitation', status: 'cancelled', wait_minutes: 5 });
    expect(cardOf(second.id)).toMatchObject({ status: 'pending' });
    // Another chat's invitation is not this chat's business.
    expect(cardOf(elsewhere.id)).toMatchObject({ status: 'pending' });
    expect(told).toEqual([
      { to: 'visitor', invitation: first.id, status: 'cancelled' },
      { to: 'operators', invitation: first.id, status: 'cancelled' },
      { to: 'visitor', invitation: second.id, status: 'pending' },
      { to: 'operators', invitation: second.id, status: 'pending' },
    ]);
    await vi.waitFor(() => expect(db.conversation_events.filter((e) => e.event_type === 'call_invitation_cancelled')).toMatchObject([
      { actor_id: 'op-2', payload: { invitation_id: first.id, reason: 'superseded' } },
    ]));
  });

  it('a chat of another messenger takes none, and what waits elsewhere is left alone', async () => {
    db.conversations[0].metadata = { channel: 'telegram' };
    const refused = await createInvitation({} as never, { workspaceId: 'ws-1', conversationId: 'conv-1', operatorUserId: 'op-1', channel: 'audio' });
    expect(refused).toEqual({ ok: false, reason: 'channel_has_no_calls' });
    expect(db.call_invitations).toEqual([]);
    expect(told).toEqual([]);

    // The website's own chats and platform support keep it.
    db.conversations[0].metadata = { channel: 'platform_support' };
    expect(await invite('op-1')).toMatchObject({ status: 'pending' });
    db.conversations[1].metadata = { channel: 'widget' };
    expect(await invite('op-1', 'conv-2')).toMatchObject({ status: 'pending' });
  });

  it('an invitation that has ended already is left as it ended', async () => {
    const first = await invite('op-1');
    db.call_invitations[0].status = 'declined';
    cardOf(first.id).status = 'declined';
    told.length = 0;
    await invite('op-2');
    expect(cardOf(first.id).status).toBe('declined');
    expect(told.map((t) => t.status)).toEqual(['pending', 'pending']);
  });
});

describe('the end of a conversation', () => {
  const config = {} as never;
  const cancelled = (id: string) => vi.waitFor(() => expect(cardOf(id).status).toBe('cancelled'));

  it('withdraws its open invitation and tells both sides; a joined one and another chat\'s stay', async () => {
    const open = await invite('op-1');
    const elsewhere = await invite('op-1', 'conv-2');
    db.call_invitations.push({ ...open, id: 'joined', status: 'joined', call_session_id: 'call-1' });
    told.length = 0;
    await withdrawInvitationsOfConversations(config, 'ws-1', ['conv-1']);
    expect(await getInvitationById(config, open.id)).toMatchObject({ status: 'cancelled', cancel_reason: 'conversation_ended' });
    expect(cardOf(open.id).status).toBe('cancelled');
    expect(told).toEqual([
      { to: 'visitor', invitation: open.id, status: 'cancelled' },
      { to: 'operators', invitation: open.id, status: 'cancelled' },
    ]);
    expect(await getInvitationById(config, 'joined')).toMatchObject({ status: 'joined' });
    expect(cardOf(elsewhere.id).status).toBe('pending');
    // Another workspace's id reaches nothing here.
    await withdrawInvitationsOfConversations(config, 'ws-2', ['conv-2']);
    expect(cardOf(elsewhere.id).status).toBe('pending');
  });

  it('never fails on a withdrawal that could not be made', async () => {
    await invite('op-1');
    reads.fail = { message: 'timeout' };
    await expect(withdrawInvitationsOfConversations(config, 'ws-1', ['conv-1'])).resolves.toBeUndefined();
  });

  it('spam ends it too, in every conversation of that contact', async () => {
    db.contacts = [{ id: 'k-1', workspace_id: 'ws-1' }];
    for (const c of db.conversations) c.contact_id = 'k-1';
    const [first, second] = [await invite('op-1'), await invite('op-1', 'conv-2')];
    await markSpam(config, { workspaceId: 'ws-1', conversationId: 'conv-1', operatorId: 'op-1' } as never);
    await cancelled(first.id);
    await cancelled(second.id);
  });

  it('an invitation that outlived it cannot be joined, as one that was cancelled', async () => {
    for (const end of [{ status: 'closed' }, { status: 'resolved' }, { status: 'open', is_spam: true }]) {
      Object.assign(db.conversations[0], { status: 'open', is_spam: false });
      const { id } = await invite('op-1');
      expect(await validateInvitationForJoin(config, id)).toMatchObject({ ok: true });
      Object.assign(db.conversations[0], end);
      expect(await validateInvitationForJoin(config, id)).toEqual({ ok: false, reason: 'cancelled' });
      expect(cardOf(id).status).toBe('cancelled');
      // Open again later: what was withdrawn stays so.
      Object.assign(db.conversations[0], { status: 'open', is_spam: false });
      expect(await validateInvitationForJoin(config, id)).toEqual({ ok: false, reason: 'cancelled' });
    }
  });

  it('one the plan locks takes no invitation and stays as it is', async () => {
    plan.lockedBefore = '2026-06-01';
    Object.assign(db.conversations[0], { status: 'closed', updated_at: '2026-01-01T00:00:00.000Z' });
    expect(await createInvitation(config, { workspaceId: 'ws-1', conversationId: 'conv-1', operatorUserId: 'op-1', channel: 'audio' }))
      .toMatchObject({ ok: false, reason: 'conversation_locked', locked: { error: 'conversation_locked', retention_days: 30 } });
    expect(db.conversations[0]).toMatchObject({ status: 'closed', updated_at: '2026-01-01T00:00:00.000Z' });
    expect(db.call_invitations).toEqual([]);
  });

  it('inviting the visitor continues a resolved or closed one; a spam one takes none', async () => {
    for (const status of ['resolved', 'closed']) {
      db.conversations[0].status = status;
      const { id } = await invite('op-1');
      expect(db.conversations[0].status).toBe('open');
      expect(await validateInvitationForJoin(config, id)).toMatchObject({ ok: true });
    }
    Object.assign(db.conversations[0], { is_spam: true });
    expect(await createInvitation(config, { workspaceId: 'ws-1', conversationId: 'conv-1', operatorUserId: 'op-1', channel: 'audio' }))
      .toEqual({ ok: false, reason: 'conversation_ended' });
  });
});

it('an invitation that cannot be read is an error, one that is gone is null', async () => {
  const { id } = await invite('op-1');
  expect(await getInvitationById({} as never, id)).toMatchObject({ id, status: 'pending' });
  expect(await getInvitationById({} as never, 'gone')).toBeNull();
  reads.fail = { message: 'timeout' };
  await expect(getInvitationById({} as never, id)).rejects.toThrow('timeout');
  // An id the database cannot take for one names no invitation.
  reads.fail = { code: '22P02', message: 'invalid input syntax for type uuid: "abc"' };
  expect(await getInvitationById({} as never, 'abc')).toBeNull();
});
