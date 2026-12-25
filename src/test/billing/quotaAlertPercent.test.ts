/**
 * The alerts bell (server/routes/workspaceAlerts.ts) calls a quota reached
 * exactly when the limit refuses the next one (used >= limit). Until then it
 * is a warning whose percent rounds down, so "100%" is never read while there
 * is room.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import express from 'express';

let limits: Record<string, number> = {};
let usage: Record<string, number> = {};

vi.mock('../../../server/services/billing/account/renewalNotice.js', () => ({ renewalDueNotice: async () => null }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', role: 'owner' }),
  serverConfigOf: () => ({}),
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  getWorkspacePlanInfo: async () => ({ plan: { name: 'Pro' }, subscription: null, limits }),
}));
vi.mock('../../../server/services/auth/identity.js', () => ({
  findIdentityById: async () => ({ emailVerifiedAt: '2026-01-01T00:00:00Z' }),
}));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({
  getPhoneVerificationState: async () => ({ verified: true }),
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit']) b[m] = () => b;
      b.maybeSingle = async () => ({ data: table === 'workspace_usage_counters' ? usage : null, error: null });
      b.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
      return b;
    },
  }),
}));

const { workspaceAlertsRouter } = await import('../../../server/routes/workspaceAlerts.js');

const app = express();
app.use('/api/workspace-alerts', workspaceAlertsRouter);
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

async function quotaAlert(): Promise<Record<string, unknown> | undefined> {
  const port = (server.address() as import('node:net').AddressInfo).port;
  const res = await fetch(`http://127.0.0.1:${port}/api/workspace-alerts/w1`);
  const { alerts } = await res.json() as { alerts: Array<Record<string, unknown>> };
  return alerts.find((a) => String(a.id).startsWith('limit_'));
}

beforeEach(() => {
  limits = { max_conversations: 200 };
  usage = {};
});

describe('quota alert', () => {
  it('stays a dismissible warning below 100% while one is left', async () => {
    usage = { conversations_count: 199 };
    expect(await quotaAlert()).toMatchObject({
      kind: 'limit_near', severity: 'warning', dismissible: true, params: { limit: 'max_conversations', percent: '99' },
    });
    limits = { max_conversations: 10_000 };
    usage = { conversations_count: 9_999 };
    expect(await quotaAlert()).toMatchObject({ kind: 'limit_near', params: { percent: '99' } });
  });

  it('is reached at the limit and past it', async () => {
    usage = { conversations_count: 200 };
    expect(await quotaAlert()).toMatchObject({ kind: 'limit_reached', severity: 'critical', dismissible: false, params: { percent: '100' } });
    usage = { conversations_count: 230 };
    expect(await quotaAlert()).toMatchObject({ kind: 'limit_reached', params: { percent: '115' } });
  });

  it('starts at 80%', async () => {
    usage = { conversations_count: 159 };
    expect(await quotaAlert()).toBeUndefined();
    usage = { conversations_count: 160 };
    expect(await quotaAlert()).toMatchObject({ kind: 'limit_near', params: { percent: '80' } });
  });

  it('compares storage in its own unit', async () => {
    limits = { storage_mb: 100 };
    usage = { storage_bytes: 100 * 1024 * 1024 - 1 };
    expect(await quotaAlert()).toMatchObject({ kind: 'limit_near', params: { percent: '99' } });
    usage = { storage_bytes: 100 * 1024 * 1024 };
    expect(await quotaAlert()).toMatchObject({ kind: 'limit_reached' });
  });
});
