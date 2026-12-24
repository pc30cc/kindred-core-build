/**
 * Cancelling a privacy request: only a pending one, and only one that was
 * really cancelled is answered and recorded as cancelled. A job that starts
 * between the read and the update goes on, and the answer says so (409).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const state = vi.hoisted(() => ({
  job: { id: 'j1', subject_type: 'user', actor_user_id: 'u1', workspace_id: null, status: 'pending' } as Record<string, unknown>,
  /** The worker takes the job right after it was read. */
  startsMeanwhile: false,
}));
const audit = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      let patch: Record<string, unknown> | null = null;
      const filters: Array<[string, unknown]> = [];
      const query = {
        select: () => query,
        update: (values: Record<string, unknown>) => { patch = values; return query; },
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
        maybeSingle: async () => {
          const row = filters.every(([column, value]) => state.job[column] === value) ? { ...state.job, ...patch } : null;
          if (patch && row) state.job = row;
          if (!patch && state.startsMeanwhile) state.job = { ...state.job, status: 'running' };
          return { data: row, error: null };
        },
      };
      return query;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requireUser: async () => 'u1',
  authorizeWorkspaceAccessFor: async () => ({ userId: 'u1' }),
}));
vi.mock('../../../server/services/auth/identity.js', () => ({ findIdentityById: async () => ({ id: 'u1', email: null }) }));
vi.mock('../../../server/services/privacy/audit.js', () => ({ writePrivacyAudit: audit }));

const { privacyRouter } = await import('../../../server/routes/privacy');

let server: http.Server;
let base: string;
beforeAll(async () => {
  server = http.createServer(express().use('/api/privacy', privacyRouter));
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((resolve) => { server.close(resolve); }));
beforeEach(() => { state.job.status = 'pending'; state.startsMeanwhile = false; audit.mockClear(); });

const cancel = () => fetch(`${base}/api/privacy/jobs/j1/cancel`, { method: 'POST' });

describe('POST /api/privacy/jobs/:id/cancel', () => {
  it('cancels a pending job and records it', async () => {
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { job: { status: string } }).job.status).toBe('cancelled');
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it('a job that started meanwhile is not said, or recorded, as cancelled', async () => {
    state.startsMeanwhile = true;
    expect((await cancel()).status).toBe(409);
    expect(state.job.status).toBe('running');
    expect(audit).not.toHaveBeenCalled();
  });
});
