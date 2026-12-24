// @vitest-environment node
/**
 * Super Admin → Reliability (server/routes/adminReliability.ts):
 *
 *   · unanswered and stale conversations are what a workspace has open now,
 *     so an hourly row says it once per workspace, the newest one, whatever
 *     the range; what happened in an hour is added up over the hours;
 *   · "Run rollup now" fails when one of the two rollups did, and the panel's
 *     client says why.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], failing: new Set<string>() }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const rows = [...state.rows].sort((a, b) => String(b.bucket_hour).localeCompare(String(a.bucket_hour)));
      const query = {
        select: () => query, gte: () => query, order: () => query,
        range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }),
      };
      return query;
    },
    rpc: async (fn: string) => (state.failing.has(fn)
      ? { data: null, error: { message: 'statement timeout' } }
      : { data: { rolled: 1 }, error: null }),
  }),
}));

const { adminReliabilityRouter } = await import('../../../server/routes/adminReliability.js');
let server: http.Server;
let base = '';

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => { (req as unknown as Row).serverConfig = {}; next(); });
  app.use('/api/admin/reliability', adminReliabilityRouter);
  server = app.listen(0);
  await new Promise((ready) => server.once('listening', ready));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((done) => { server.close(done); }));
beforeEach(() => {
  state.rows = [];
  state.failing.clear();
});

describe('the business figures', () => {
  it('count an open conversation once, however many hours it stayed open', async () => {
    const hour = (n: number, workspace: string, row: Row): Row => ({
      bucket_hour: new Date(Date.UTC(2026, 0, 1, n)).toISOString(), workspace_id: workspace, new_conversations: 1, ...row,
    });
    state.rows = [
      ...Array.from({ length: 24 }, (_, n) => hour(n, 'a', { unanswered_conversations: n === 23 ? 2 : 5, stale_open_conversations: 1 })),
      hour(3, 'b', { unanswered_conversations: 4, stale_open_conversations: 3 }),
    ];
    const { summary } = await (await fetch(`${base}/api/admin/reliability/business?range=24h`)).json();
    expect(summary).toMatchObject({ unanswered_conversations: 6, stale_open_conversations: 4, new_conversations: 25 });
  });
});

describe('"Run rollup now"', () => {
  const run = () => fetch(`${base}/api/admin/reliability/rollup`, { method: 'POST' });

  it('answers with both reports', async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, sla: { rolled: 1 }, business: { rolled: 1 } });
  });

  it('fails when one of the two did, with its reason', async () => {
    state.failing.add('business_metrics_rollup_and_prune');
    const res = await run();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toContain('statement timeout');

    vi.stubEnv('VITE_API_BASE_URL', base);
    const answered = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 500 }));
    const { triggerReliabilityRollup } = await import('../../lib/admin-reliability-api');
    await expect(triggerReliabilityRollup()).rejects.toThrow('statement timeout');
    answered.mockRestore();
    vi.unstubAllEnvs();
  });
});
