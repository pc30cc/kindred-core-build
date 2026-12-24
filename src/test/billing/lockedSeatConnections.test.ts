/**
 * A paused seat's realtime connections are closed once per pause: the hourly
 * job and every seat change run the release again, and a person may also be a
 * member of another workspace.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const s = vi.hoisted(() => ({ locked: [] as string[], closed: [] as string[], answers: true }));
vi.mock('../../../server/services/billing/locks/predicates.js', () => ({ memberLockedUserIds: async () => new Set(s.locked) }));
vi.mock('../../../server/services/realtime/memberConnections.js', () => ({
  disconnectMember: async (_c: unknown, id: string) => { s.closed.push(id); return s.answers; },
}));
vi.mock('../../../server/services/chatRouting.js', () => ({ announceRelease: () => {}, routeConversationToOperator: async () => ({}) }));
vi.mock('../../../server/supabase.js', () => {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'order']) q[m] = () => q;
  q.range = async () => ({ data: [], error: null });
  return { getServiceClient: () => ({ from: () => q, rpc: async () => ({ data: [], error: null }) }) };
});

const { releaseLockedAgentChats } = await import('../../../server/services/billing/locks/release.js');
const run = async () => { await releaseLockedAgentChats({} as never, 'w1'); };

beforeEach(() => { s.closed = []; s.answers = true; });

describe('the connections of a paused seat', () => {
  it('are closed once per pause, and again when one could not be closed', async () => {
    s.locked = ['a'];
    await run();
    await run();
    expect(s.closed).toEqual(['a']);
    s.locked = ['a', 'b'];
    s.answers = false;
    await run();
    s.answers = true;
    await run();
    await run();
    expect(s.closed).toEqual(['a', 'b', 'b']);
    s.locked = [];
    await run();
    s.locked = ['a'];
    await run();
    expect(s.closed).toEqual(['a', 'b', 'b', 'a']);
  });
});
