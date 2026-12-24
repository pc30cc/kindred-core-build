/**
 * One waiting call invitation in a chat: a newer one cancels the earlier,
 * and its card, the visitor's page and the operator who waits on it are told,
 * as for every other end of an invitation.
 *
 * The real service over ../callWidget/fakeDb.ts; realtime is recorded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';

type Row = Record<string, unknown>;
const told = vi.hoisted(() => [] as Array<{ to: 'visitor' | 'operators'; invitation: unknown; status: unknown }>);

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
vi.mock('../../../server/services/realtime/publish.js', () => ({
  buildMessageEnvelope: (m: unknown) => m,
  publishConversationEvent: async (_c: unknown, _ws: string, _conv: string, m: { metadata: Row }) => {
    told.push({ to: 'visitor', invitation: m.metadata.invitation_id, status: m.metadata.status });
  },
  publishOperatorEvent: async (_c: unknown, e: Row) => {
    if (e.kind === 'call_invitation_changed') told.push({ to: 'operators', invitation: e.invitation_id, status: e.status });
  },
}));

const { createInvitation } = await import('../../../server/services/calls/invitations.js');

const invite = async (operatorUserId: string, conversationId = 'conv-1') => {
  const r = await createInvitation({} as never, { workspaceId: 'ws-1', conversationId, operatorUserId, channel: 'audio' });
  if (!r.ok) throw new Error('not created');
  return r.invitation;
};
const cardOf = (invitationId: string) => db.conversation_messages
  .map((m) => m.metadata as Row).find((m) => m.invitation_id === invitationId)!;

beforeEach(() => {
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
