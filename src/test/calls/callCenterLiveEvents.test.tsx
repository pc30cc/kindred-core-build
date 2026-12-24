/**
 * What changes in the call center reaches the desk at once: the server's
 * event goes to a channel every open panel has joined, names ids only, and
 * the panel re-reads the lists it otherwise re-reads on a timer.
 *
 * The real publisher function and the real hook, joined by a socket that
 * hands an envelope to whoever subscribed to its channel.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { RealtimeHandlers } from '@/realtime/types';
import { db, fakeClient } from '../callWidget/fakeDb';

type Envelope = { type: string; payload: Record<string, unknown> };
const wire = vi.hoisted(() => ({
  sent: [] as Array<{ channel: string; envelope: { type: string; payload: Record<string, unknown> } }>,
  joined: new Map<string, unknown>(),
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
vi.mock('../../../server/services/push/index.js', () => ({ notifyCallbackRequest: async () => {} }));
vi.mock('../../../server/services/realtime/resolvePublisher.js', () => ({
  resolvePublisher: async () => ({
    publish: async (channel: string, envelope: Envelope) => {
      wire.sent.push({ channel, envelope });
      const panel = wire.joined.get(channel) as RealtimeHandlers | undefined;
      if (envelope.type === 'event') panel?.onEvent?.(envelope.payload as never);
      return { ok: true };
    },
  }),
}));
vi.mock('@/realtime', () => ({
  resolveClientRealtimeProvider: async () => ({
    vendor: 'centrifugo',
    subscribe: async (channel: string, handlers: RealtimeHandlers) => {
      wire.joined.set(channel, handlers);
      return { unsubscribe: () => { wire.joined.delete(channel); } };
    },
  }),
}));

const { publishQueueEvent } = await import('../../../server/services/callCenter/realtime.js');
const { createCallbackRequest, updateCallbackStatus } = await import('../../../server/services/calls/callbacks.js');
const { useOperatorPresenceChannel } = await import('@/hooks/useOperatorPresenceChannel');

const WS = '22222222-2222-4222-8222-222222222222';
const LISTS = ['overview', 'queue', 'call', 'callbacks', 'presence', 'agent-status', 'calls', 'settings'];
const reads: Record<string, number> = {};

/** The panel, with every list of the desk on screen. */
async function openPanel(): Promise<void> {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  renderHook(() => {
    useOperatorPresenceChannel(WS);
    for (const list of LISTS) {
      // eslint-disable-next-line react-hooks/rules-of-hooks -- a fixed list
      useQuery({ queryKey: ['call-center', list, WS], queryFn: async () => { reads[list] = (reads[list] ?? 0) + 1; return list; } });
    }
  }, { wrapper });
  await waitFor(() => {
    expect(wire.joined.size).toBe(1);
    expect(Object.keys(reads).sort()).toEqual([...LISTS].sort());
  });
}
const readAgain = () => LISTS.filter((list) => reads[list] > 1).sort();

beforeEach(() => {
  wire.sent.length = 0;
  wire.joined.clear();
  for (const list of Object.keys(reads)) delete reads[list];
  db.callback_requests = [];
});
afterEach(cleanup);

describe('the call center\'s events', () => {
  it('a new call is on the desk without waiting for the next poll', async () => {
    await openPanel();
    await publishQueueEvent({} as never, WS, 'call_requested', { call_id: 'call-1' });
    await waitFor(() => expect(readAgain()).toEqual(['call', 'overview', 'queue']));
  });

  it('a callback that came, or that a colleague handled, is read again', async () => {
    await openPanel();
    const row = await createCallbackRequest({} as never, { workspaceId: WS, channel: 'audio', visitorSessionId: 'vs-1' });
    await waitFor(() => expect(readAgain()).toEqual(['callbacks', 'overview']));
    await updateCallbackStatus({} as never, WS, row.id, 'completed', 'u-1');
    expect(wire.sent.map((s) => s.envelope.payload)).toEqual(
      ['callback_requested', 'callback_changed'].map((event) => ({ kind: 'call_center', event, workspace_id: WS, callback_id: row.id })),
    );
  });

  it('an operator\'s status moves the operators\' lists only', async () => {
    await openPanel();
    await publishQueueEvent({} as never, WS, 'agent_status_changed', {});
    await waitFor(() => expect(readAgain()).toEqual(['agent-status', 'presence']));
  });

  it('names ids only: members of any role are on the channel, and two of them may be hidden from each other', async () => {
    await publishQueueEvent({} as never, WS, 'call_transferred', {
      call_id: 'call-1', agent_id: 'u-2', department_id: 'd-1', visitor_name: 'Ali',
    });
    expect(wire.sent).toEqual([{
      channel: `ws:${WS}:operators`,
      envelope: { type: 'event', payload: { kind: 'call_center', event: 'call_transferred', workspace_id: WS, call_id: 'call-1' } },
    }]);
  });
});
