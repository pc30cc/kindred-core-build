/**
 * The hourly deletion job of locked data looks at every workspace: those with
 * an open clock never take the whole run, so a workspace that goes over its
 * limits later is still observed (server/services/billing/locks/retention.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let onTheClock: string[] = [];
let active: string[] = [];
let observed: string[] = [];

/** The two lists the job pages through, in id order. */
function query(table: string) {
  const column = table === 'billing_lock_clocks' ? 'workspace_id' : 'id';
  let after = '';
  let max = 0;
  const q: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown) => {
      const ids = [...(table === 'billing_lock_clocks' ? onTheClock : active)].sort().filter((v) => v > after).slice(0, max);
      return Promise.resolve({ data: ids.map((v): Row => ({ [column]: v })), error: null }).then(ok);
    },
  };
  for (const step of ['select', 'is', 'eq', 'order']) q[step] = () => q;
  q.limit = (n: number) => { max = n; return q; };
  q.gt = (_column: string, value: string) => { after = value; return q; };
  return q;
}
const rpc = vi.fn(async (fn: string, args: { p_workspace_id: string }) => {
  if (fn === 'billing_locks_enabled') return { data: true, error: null };
  if (fn === 'billing_lock_clock_observe') observed.push(args.p_workspace_id);
  return { data: [], error: null };
});
vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => ({ from: query, rpc }) }));

const { resetRetentionCursor, runLockRetention } = await import('../../../../server/services/billing/locks/retention.js');
const config = {} as Parameters<typeof runLockRetention>[0];

beforeEach(() => {
  resetRetentionCursor();
  observed = [];
});

describe('runLockRetention walks both lists', () => {
  it('more workspaces on the clock than one run handles: the others are still seen', async () => {
    onTheClock = Array.from({ length: 30 }, (_, n) => id(n));
    active = Array.from({ length: 40 }, (_, n) => id(n));
    const seen = new Set<string>();
    for (let hour = 0; hour < 20; hour += 1) {
      observed = [];
      await runLockRetention(config, new Date(), 20);
      expect(observed.length).toBeLessThanOrEqual(20);
      expect(new Set(observed).size).toBe(observed.length);
      // The clocks come first: they have notices and deletions to run on time.
      expect(observed.slice(0, 15).every((ws) => onTheClock.includes(ws))).toBe(true);
      for (const ws of observed) seen.add(ws);
    }
    expect([...seen].sort()).toEqual(active);
  });

  it('few on the clock: the rest of the run goes to the active workspaces', async () => {
    onTheClock = [id(7)];
    active = Array.from({ length: 40 }, (_, n) => id(n));
    await runLockRetention(config, new Date(), 20);
    expect(observed).toHaveLength(20);
    expect(observed[0]).toBe(id(7));
    // A run of one workspace still takes a clock first.
    observed = [];
    await runLockRetention(config, new Date(), 1);
    expect(observed).toEqual([id(7)]);
  });
});
