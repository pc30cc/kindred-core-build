/**
 * The live visitors badge of Web Analytics counts whom the Visitors page
 * calls online (docs/VISITOR_PRESENCE_ARCHITECTURE.md): while realtime holds
 * the visitors' presence, the connected ones, however long ago they opened
 * their page; otherwise those seen in the last 5 minutes.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const MAX = 500;
const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  mode: 'realtime' as 'realtime' | 'database',
  /** The mode once realtime was asked (a failed read turns it to the database). */
  answered: 'realtime' as 'realtime' | 'database',
  authoritative: true,
  connected: new Set<string>(),
  index: { session_ids: [] as string[], authoritative: true },
  asked: [] as string[],
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/visitors/presenceSource.js', () => ({
  resolveVisitorPresenceMode: async () => state.mode,
  resolveVisitorPresenceForSessions: async (_config: unknown, _ws: string, ids: string[]) => {
    state.asked = ids;
    return {
      mode: state.answered, authoritative: state.authoritative, handoffMs: 45_000,
      online: new Set(state.answered === 'realtime' ? ids.slice(0, MAX).filter((id) => state.connected.has(id)) : []),
    };
  },
}));
vi.mock('../../../server/services/visitors/candidateIndex.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/visitors/candidateIndex')>()),
  listVisitorCandidates: async () => ({ backend: 'none', ...state.index }),
}));

const { getLiveVisitorCount } = await import('../../../server/services/webAnalytics/reportService.js');

const config = {} as never;
const WS = 'ws-1';

function session(id: string, minutesAgo: number, workspace = WS) {
  state.db.tables.visitor_sessions.push({ id, workspace_id: workspace, visitor_id: `v-${id}`, last_seen_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
}

beforeEach(() => {
  Object.assign(state, {
    db: createFakeServiceDb(), mode: 'realtime', answered: 'realtime', authoritative: true,
    connected: new Set<string>(), index: { session_ids: [], authoritative: true }, asked: [],
  });
  state.db.tables.visitor_sessions = [];
});

it('counts a visitor who reads one page for an hour, and not those who left a minute ago', async () => {
  session('reading', 60);
  session('left', 1);
  session('left too', 1);
  session('new', 1);
  state.index.session_ids = ['reading'];
  state.connected = new Set(['reading', 'new']);
  expect(await getLiveVisitorCount(config, WS)).toBe(2);
});

it('without an index, asks about the sessions of the last 6 hours, this workspace\'s only', async () => {
  session('reading', 5 * 60);
  session('yesterday', 24 * 60);
  session('elsewhere', 1, 'ws-2');
  state.index.authoritative = false;
  state.connected = new Set(['reading', 'yesterday', 'elsewhere']);
  expect(await getLiveVisitorCount(config, WS)).toBe(1);
  expect(state.asked).toEqual(['reading']);
});

it('nobody there: 0, and realtime is not asked', async () => {
  state.asked = ['untouched'];
  expect(await getLiveVisitorCount(config, WS)).toBe(0);
  expect(state.asked).toEqual(['untouched']);
});

it.each(['mode', 'answered'] as const)('without realtime (%s), those seen in the last 5 minutes', async (which) => {
  state[which] = 'database';
  session('a', 1);
  session('b', 4);
  session('c', 6);
  expect(await getLiveVisitorCount(config, WS)).toBe(2);
});

it('when not every candidate was answered for, never fewer than were seen lately', async () => {
  state.authoritative = false;
  session('a', 1);
  session('b', 2);
  state.connected = new Set(['a']);
  expect(await getLiveVisitorCount(config, WS)).toBe(2);
});

it('with more candidates than realtime is asked about at once, the same', async () => {
  for (let i = 0; i < MAX + 20; i += 1) session(`s${i}`, 1);
  state.connected = new Set(['s0', 's1']);
  expect(await getLiveVisitorCount(config, WS)).toBe(MAX + 20);
});
