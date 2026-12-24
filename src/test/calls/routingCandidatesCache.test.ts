/**
 * Routing candidates (server/services/calls/departments.ts) with billing
 * locks off: a routing call that the 30 s caches answer reads nothing more
 * (no uncached workspace_members query per handoff), suspended members are
 * still never candidates, and a suspension is seen at once once the cache
 * is dropped (invalidateDepartmentCache, called on every seat change). A read
 * that fails is not cached, and the last answer stands meanwhile.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  reads: [] as string[],
  members: [] as Array<{ user_id: string; suspended_at: string | null; role?: string }>,
  rows: {} as Record<string, unknown[]>,
  /** Tables whose reads fail. */
  broken: new Set<string>(),
  written: [] as unknown[],
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      h.reads.push(table);
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'in', 'is']) b[m] = () => b;
      const rows = () => {
        if (table === 'workspace_members') return h.members;
        return h.rows[table] ?? [];
      };
      const answer = <T>(data: T) => (h.broken.has(table) ? { data: null, error: { message: 'connection terminated' } } : { data, error: null });
      b.then = (resolve: (v: unknown) => unknown) => resolve(answer(rows()));
      b.maybeSingle = async () => answer(rows()[0] ?? null);
      b.upsert = async (row: unknown) => { h.written.push(row); return { error: null }; };
      return b;
    },
  }),
}));
vi.mock('../../../server/services/billing/locks/state.js', () => ({
  resolveLockState: async () => ({ enabled: false, kb: null, contact: null, member: null, conversation: null }),
}));

const {
  resolveRoutingCandidates, resolveDepartments, resolveChatRoutingPool, loadFallbackPolicy, saveFallbackPolicy, invalidateDepartmentCache,
} = await import('../../../server/services/calls/departments');

const config = { supabaseUrl: 'http://db', supabaseServiceRoleKey: 'k' } as never;

describe('resolveRoutingCandidates (billing locks off)', () => {
  beforeEach(() => {
    h.reads.length = 0;
    h.members = [
      { user_id: 'owner', suspended_at: null },
      { user_id: 'a', suspended_at: null },
      { user_id: 's', suspended_at: '2026-10-01T00:00:00Z' },
    ];
  });

  it('a call the caches answer reads no table; suspended members are not candidates', async () => {
    const ws = 'ws-cache-1';
    const first = await resolveRoutingCandidates(config, ws, 'chat');
    expect(first).toEqual({ user_ids: ['owner', 'a'], source: 'general' });
    const readsAfterFirst = h.reads.length;
    const second = await resolveRoutingCandidates(config, ws, 'chat');
    expect(second).toEqual(first);
    expect(h.reads.slice(readsAfterFirst)).toEqual([]);
    // One workspace_members read served both.
    expect(h.reads.filter((t) => t === 'workspace_members')).toHaveLength(1);
  });

  it('a suspension counts at once once the cache is dropped', async () => {
    const ws = 'ws-cache-2';
    expect((await resolveRoutingCandidates(config, ws, 'chat')).user_ids).toEqual(['owner', 'a']);
    h.members[1].suspended_at = '2026-10-11T00:00:00Z';
    invalidateDepartmentCache(ws);
    expect((await resolveRoutingCandidates(config, ws, 'chat')).user_ids).toEqual(['owner']);
  });
});

describe('a lookup that fails', () => {
  const SALES = { id: 'd-sales', workspace_id: 'ws', name: 'Sales', enabled: true, chat_enabled: true, audio_enabled: true, video_enabled: true, sort_order: 1 };
  /** The 30 s of the caches pass. */
  const later = () => vi.setSystemTime(Date.now() + 31_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    h.broken.clear();
    h.written.length = 0;
    h.members = [
      { user_id: 'owner', suspended_at: null, role: 'owner' },
      { user_id: 'a', suspended_at: null, role: 'agent' },
      { user_id: 'b', suspended_at: null, role: 'agent' },
    ];
    h.rows = { workspace_departments: [SALES], workspace_department_members: [{ user_id: 'a' }], workspace_provider_settings: [] };
  });
  afterEach(() => { vi.useRealTimers(); h.rows = {}; h.broken.clear(); });

  it.each(['workspace_departments', 'workspace_department_members'])('%s: the last answer stands, and the next read counts again', async (table) => {
    const ws = `ws-broken-${table}`;
    const id = `d-${table}`;
    h.rows.workspace_departments = [{ ...SALES, id }];
    const sales = { user_ids: ['a'], source: 'department' };
    expect(await resolveRoutingCandidates(config, ws, 'chat', id)).toEqual(sales);
    h.broken.add(table);
    later();
    expect(await resolveRoutingCandidates(config, ws, 'chat', id)).toEqual(sales);
    expect(await resolveChatRoutingPool(config, ws, id)).toMatchObject({ department: ['a'] });
    // Readable again: what it says now counts at once.
    h.broken.clear();
    const reads = h.reads.length;
    await resolveRoutingCandidates(config, ws, 'chat', id);
    expect(h.reads.slice(reads)).toContain(table);
  });

  it('with no earlier answer it reads as none, once', async () => {
    h.broken.add('workspace_departments');
    expect(await resolveDepartments(config, 'ws-broken-first')).toEqual([]);
    h.broken.clear();
    expect(await resolveDepartments(config, 'ws-broken-first')).toEqual([SALES]);
  });

  it('the general pool is not remembered as empty when the members could not be read', async () => {
    const ws = 'ws-broken-members';
    h.broken.add('workspace_members');
    expect((await resolveRoutingCandidates(config, ws, 'chat')).user_ids).toEqual([]);
    h.broken.clear();
    expect(await resolveRoutingCandidates(config, ws, 'chat')).toEqual({ user_ids: ['owner', 'b'], source: 'general' });
  });

  it('the fallback policy: the last one stands, and a change is refused rather than laid over a guess', async () => {
    const ws = 'ws-broken-policy';
    h.rows.workspace_provider_settings = [{ config: { general_pool_enabled: false } }];
    expect((await loadFallbackPolicy(config, ws)).general_pool_enabled).toBe(false);
    h.broken.add('workspace_provider_settings');
    later();
    expect((await loadFallbackPolicy(config, ws)).general_pool_enabled).toBe(false);
    await expect(saveFallbackPolicy(config, ws, { owner_fallback_enabled: false })).rejects.toThrow('connection terminated');
    expect(h.written).toEqual([]);
    h.broken.clear();
    expect(await saveFallbackPolicy(config, ws, { owner_fallback_enabled: false })).toMatchObject({ general_pool_enabled: false, owner_fallback_enabled: false });
  });
});
