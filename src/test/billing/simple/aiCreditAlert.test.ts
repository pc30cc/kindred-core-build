/**
 * The alerts bell tells the owner and the admins when the workspace's AI
 * credit is used up (critical) or nearly (a warning), read from the wallet
 * the billing page shows (server/services/billing/account/aiCreditLevel.ts):
 * only while AI billing is ENFORCED and the assistant would answer, and never
 * on a read that failed.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import express from 'express';

type Lot = { source_type: string; original_amount: number; remaining_amount: number; reserved_amount: number; expires_at: string | null; state: string; created_at: string };

const h = {
  ws: 0,
  role: 'owner',
  mode: 'ENFORCED',
  allowed: true,
  agent: { enabled: true, mode: 'auto_reply_always' } as { enabled: boolean; mode: string } | null,
  lots: [] as Lot[],
  lotsError: null as { message: string } | null,
};

vi.mock('../../../../server/services/billing/account/renewalNotice.js', () => ({ renewalDueNotice: async () => null }));
vi.mock('../../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', role: h.role }),
  serverConfigOf: () => ({}),
}));
vi.mock('../../../../server/middleware/featureGating.js', () => ({
  getWorkspacePlanInfo: async () => ({ plan: { name: 'Pro' }, subscription: null, limits: {} }),
}));
vi.mock('../../../../server/services/auth/identity.js', () => ({
  findIdentityById: async () => ({ emailVerifiedAt: '2026-01-01T00:00:00Z' }),
}));
vi.mock('../../../../server/services/phoneVerification/index.js', () => ({
  getPhoneVerificationState: async () => ({ verified: true }),
}));
vi.mock('../../../../server/services/ai-billing/mode.js', () => ({ getBillingMode: async () => h.mode }));
vi.mock('../../../../server/services/ai-agent/platformGuards.js', () => ({
  isAutoAnswerAllowedForWorkspace: async () => (h.allowed ? { allowed: true } : { allowed: false, reason: 'ai_assistant_plan_required' }),
}));
vi.mock('../../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      let lots = [...h.lots];
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'limit']) b[m] = () => b;
      b.in = (col: keyof Lot, values: unknown[]) => { lots = lots.filter((l) => values.includes(l[col])); return b; };
      b.gt = (col: keyof Lot, value: number) => { lots = lots.filter((l) => Number(l[col]) > value); return b; };
      b.order = (col: keyof Lot) => { lots.sort((x, y) => String(y[col]).localeCompare(String(x[col]))); return b; };
      b.maybeSingle = async () => {
        if (table === 'workspace_ai_balance_lots') return { data: lots[0] ?? null, error: h.lotsError };
        return { data: table === 'ai_agent_settings' ? h.agent : null, error: null };
      };
      b.then = (resolve: (v: unknown) => unknown) =>
        resolve(table === 'workspace_ai_balance_lots' ? { data: h.lotsError ? null : lots, error: h.lotsError } : { data: [], error: null });
      return b;
    },
  }),
}));

const { workspaceAlertsRouter } = await import('../../../../server/routes/workspaceAlerts.js');

const app = express();
app.use('/api/workspace-alerts', workspaceAlertsRouter);
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

/** Each reading is a workspace of its own: the level is kept for a short while per workspace. */
async function creditAlert(): Promise<Record<string, unknown> | undefined> {
  const port = (server.address() as import('node:net').AddressInfo).port;
  const res = await fetch(`http://127.0.0.1:${port}/api/workspace-alerts/w${++h.ws}`);
  const { alerts } = await res.json() as { alerts: Array<Record<string, unknown>> };
  return alerts.find((a) => a.id === 'ai_credit');
}

const lot = (over: Partial<Lot>): Lot => ({
  source_type: 'PLAN_ALLOWANCE', original_amount: 1_000_000, remaining_amount: 1_000_000, reserved_amount: 0,
  expires_at: new Date(Date.now() + 86_400_000).toISOString(), state: 'ACTIVE', created_at: '2026-12-01T00:00:00Z', ...over,
});

beforeEach(() => {
  h.role = 'owner';
  h.mode = 'ENFORCED';
  h.allowed = true;
  h.agent = { enabled: true, mode: 'auto_reply_always' };
  h.lots = [lot({ remaining_amount: 0, state: 'DEPLETED' })];
  h.lotsError = null;
});

describe('AI credit alert', () => {
  it('used up: critical, with the way to the billing page', async () => {
    expect(await creditAlert()).toMatchObject({
      kind: 'ai_credit_empty', severity: 'critical', action: '/billing', dismissible: false,
    });
    // Credit past its end is spent by nothing, whatever its row still says.
    h.lots = [lot({ expires_at: new Date(Date.now() - 1000).toISOString() })];
    expect(await creditAlert()).toMatchObject({ kind: 'ai_credit_empty' });
  });

  it('under a tenth of the last credit received: a warning; a tenth is not yet little', async () => {
    h.lots = [lot({ remaining_amount: 99_999 })];
    expect(await creditAlert()).toMatchObject({ kind: 'ai_credit_low', severity: 'warning', action: '/billing', dismissible: true });
    h.lots = [lot({ remaining_amount: 100_000 })];
    expect(await creditAlert()).toBeUndefined();
  });

  it('the last credit is the newest grant or pack, also a used-up one; an empty grant is none', async () => {
    h.lots = [
      lot({ remaining_amount: 90_000 }),
      lot({ source_type: 'PURCHASED', original_amount: 500_000, remaining_amount: 0, state: 'DEPLETED', expires_at: null, created_at: '2026-12-05T00:00:00Z' }),
      lot({ original_amount: 0, remaining_amount: 0, created_at: '2026-12-06T00:00:00Z' }),
    ];
    expect(await creditAlert()).toBeUndefined();
    h.lots[1].original_amount = 2_000_000;
    expect(await creditAlert()).toMatchObject({ kind: 'ai_credit_low' });
  });

  it.each<[string, () => void]>([
    ['usage is measured only', () => { h.mode = 'METER_ONLY'; }],
    ['the assistant is off', () => { h.agent = { enabled: false, mode: 'auto_reply_always' }; }],
    ['its mode is off', () => { h.agent = { enabled: true, mode: 'off' }; }],
    ['the workspace never set it up', () => { h.agent = null; }],
    ['the plan or the platform has no assistant', () => { h.allowed = false; }],
    ['the wallet could not be read', () => { h.lotsError = { message: 'timeout' }; }],
  ])('nothing when %s', async (_when, set) => {
    set();
    expect(await creditAlert()).toBeUndefined();
  });

  it.each([['admin', true], ['agent', false], ['viewer', false]])('told to who can add credit: %s', async (role, told) => {
    h.role = role;
    expect(Boolean(await creditAlert())).toBe(told);
  });
});
