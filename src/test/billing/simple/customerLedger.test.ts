/**
 * What of a ledger row the workspace reads (listLedger and getReceipt,
 * services/billing/account/index.ts), and what only the Super Admin does
 * (listAdminLedger, services/billing/account/adminReports.ts):
 *
 *   - the reason and category of a manual credit or debit are for admins
 *     (the form says so), and so are the ids of who acted: the workspace's
 *     answer has none of them;
 *   - what the history and the receipt draw stays: the amounts, the plan,
 *     the gateway's name, the AI pack's label and credit;
 *   - the idempotency key is sent to nobody.
 *
 * The AI credit's history (routes/aiBilling.ts) keeps the same rule: an
 * admin's reason for a credit or a refund is not in it, and only who manages
 * the workspace's billing reads it.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

const WS = '11111111-1111-4111-8111-111111111111';
const ADMIN = '99999999-9999-4999-8999-999999999999';
const BUYER = '88888888-8888-4888-8888-888888888888';
const PRO = '77777777-7777-4777-8777-777777777777';
const NOTE = 'Goodwill after a long call';

const base = { workspace_id: WS, currency: 'USD', plan_id: null, balance_after: '500', created_at: '2026-10-01T00:00:00Z', receipt_number: null };
const ROWS: Array<Record<string, unknown>> = [
  { ...base, id: 'credit', kind: 'admin_credit', amount_minor: '500', actor_id: ADMIN, idempotency_key: 'admin:k1', description: { reason: NOTE, category: 'goodwill' } },
  { ...base, id: 'debit', kind: 'admin_debit', amount_minor: '-100', actor_id: ADMIN, idempotency_key: 'admin:k2', description: { reason: NOTE, category: 'correction' } },
  {
    ...base, id: 'topup', kind: 'topup', amount_minor: '1000', net_minor: '1000', tax_minor: '100', tax_percent: '10', receipt_number: 'R-1',
    actor_id: BUYER, idempotency_key: 'payment:p1',
    description: { purpose: 'topup', provider: 'manual', provider_name: { en: 'Card transfer' }, card_transfer_id: 't1', bank_reference: '123', approved_by: ADMIN },
  },
  {
    ...base, id: 'plan', kind: 'topup', amount_minor: '1900', net_minor: '1900', receipt_number: 'R-2', actor_id: BUYER, idempotency_key: 'payment:p2',
    description: { purpose: 'plan', provider: 'stripe', plan_id: PRO, billing_interval: 'monthly' },
  },
  {
    ...base, id: 'pack', kind: 'ai_pack', amount_minor: '-300', actor_id: BUYER, idempotency_key: 'ai_pack:k3',
    description: { pack_id: 'small', label: { en: 'Small' }, credit_minor: 300, credit_currency: 'USD' },
  },
];

const AI_ROW: Record<string, unknown> = {
  id: 'ai', workspace_id: WS, entry_type: 'ADJUSTMENT', amount: '50000', billing_cycle_id: null, reason: NOTE, run_id: null, created_at: base.created_at,
};

const h = vi.hoisted(() => ({ role: 'owner', fails: false }));

vi.mock('../../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (_req: unknown, res: express.Response, _ws: string, opts: { manage?: boolean } = {}) => {
    if (!opts.manage || h.role === 'owner' || h.role === 'admin') return { userId: BUYER, isAdmin: false, role: h.role };
    res.status(403).json({ error: 'forbidden' });
    return null;
  },
}));
vi.mock('../../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      let columns = '*';
      const rows = () => (table === 'billing_account_ledger'
        ? ROWS.filter((r) => Object.entries(filters).every(([k, v]) => r[k] === v))
        : table === 'workspace_ai_ledger' ? [Object.fromEntries(columns.split(', ').map((c) => [c, AI_ROW[c]]))]
          : table === 'billing_plans' ? [{ id: PRO, name: 'Pro', localized: { tr: { name: 'Profesyonel' } } }]
            : table === 'profiles' ? [{ id: ADMIN, email: 'admin@example.org' }] : []);
      const b: Record<string, unknown> = {
        select: (c: string) => { columns = c; return b; },
        eq: (k: string, v: unknown) => { filters[k] = v; return b; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve(h.fails
          ? { data: null, error: { message: 'connection terminated' }, count: null }
          : { data: rows(), error: null, count: rows().length }),
      };
      for (const m of ['order', 'range', 'in']) b[m] = () => b;
      return b;
    },
  }),
}));

const { getReceipt, listLedger } = await import('../../../../server/services/billing/account/index.js');
const { getAdminReceipt, listAdminLedger } = await import('../../../../server/services/billing/account/adminReports.js');
const { aiBillingRouter } = await import('../../../../server/routes/aiBilling.js');
const CONFIG = {} as never;

const server = http.createServer(express().use('/api/ai-billing', aiBillingRouter)).listen(0);
afterAll(() => { server.close(); });

describe('the ledger the workspace reads', () => {
  it('a manual credit or debit has its amount, not the note or who booked it', async () => {
    const { items, total } = await listLedger(CONFIG, WS, { page: 1, pageSize: 20 });
    expect(total).toBe(5);
    expect(items.slice(0, 2)).toEqual([
      expect.objectContaining({ id: 'credit', kind: 'admin_credit', amount_minor: 500, balance_after: 500, description: {} }),
      expect.objectContaining({ id: 'debit', kind: 'admin_debit', amount_minor: -100, description: {} }),
    ]);
    const sent = JSON.stringify(items);
    expect(sent).not.toContain(NOTE);
    expect(sent).not.toContain('goodwill');
    expect(sent).not.toContain(ADMIN);
    for (const item of items) {
      expect(item).not.toHaveProperty('actor_id');
      expect(item).not.toHaveProperty('idempotency_key');
    }
  });

  it('what the history and the receipt draw stays', async () => {
    const { items } = await listLedger(CONFIG, WS, { page: 1, pageSize: 20 });
    expect(items.find((i) => i.id === 'pack')?.description)
      .toEqual({ pack_id: 'small', label: { en: 'Small' }, credit_minor: 300, credit_currency: 'USD' });

    const receipt = await getReceipt(CONFIG, WS, 'topup');
    expect(receipt).toMatchObject({
      receipt_number: 'R-1', net_minor: 1000, tax_minor: 100, tax_percent: 10,
      description: { purpose: 'topup', provider: 'manual', provider_name: { en: 'Card transfer' }, bank_reference: '123' },
    });
    expect(JSON.stringify(receipt)).not.toContain(ADMIN);
    expect(receipt).not.toHaveProperty('actor_id');
    expect(receipt).not.toHaveProperty('idempotency_key');
  });

  it('the receipt of a payment made for a plan names the plan, in every language it has', async () => {
    const receipt = await getReceipt(CONFIG, WS, 'plan');
    expect(receipt).toMatchObject({ receipt_number: 'R-2', plan_name: 'Pro', plan_localized: { tr: { name: 'Profesyonel' } } });
    expect((await getReceipt(CONFIG, WS, 'topup'))?.plan_name ?? null).toBeNull();
  });

  it('a row with no receipt number is no receipt', async () => {
    expect(await getReceipt(CONFIG, WS, 'pack')).toBeNull();
    expect(await getAdminReceipt(CONFIG, WS, 'pack')).toBeNull();
  });
});

describe('the AI credit history the workspace reads', () => {
  const history = () => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai-billing/workspaces/${WS}/history`);
  afterEach(() => { h.role = 'owner'; h.fails = false; });

  it('is for who manages billing', async () => {
    h.role = 'agent';
    expect((await history()).status).toBe(403);
    h.role = 'admin';
    expect((await history()).status).toBe(200);
  });

  it('that cannot be read is an error, not an empty history', async () => {
    h.fails = true;
    const res = await history();
    expect([res.status, await res.json()]).toEqual([500, { error: 'history_unavailable' }]);
  });

  it('has the amount and kind of every entry, not the reason an admin gave', async () => {
    const res = await history();
    const body = await res.json() as { entries: Array<Record<string, unknown>>; total: number };
    expect(body).toMatchObject({ total: 1, entries: [{ id: 'ai', entry_type: 'ADJUSTMENT', amount: '50000' }] });
    expect(JSON.stringify(body)).not.toContain(NOTE);
  });
});

describe('the ledger the Super Admin reads', () => {
  it('has the reason, the category and who booked it; never the idempotency key', async () => {
    const { items } = await listAdminLedger(CONFIG, WS, {});
    expect(items[0]).toMatchObject({
      id: 'credit', description: { reason: NOTE, category: 'goodwill' }, actor_id: ADMIN, actor_email: 'admin@example.org',
    });
    for (const item of items) expect(item).not.toHaveProperty('idempotency_key');
  });

  it('a receipt keeps who approved the transfer; never the idempotency key', async () => {
    const receipt = await getAdminReceipt(CONFIG, WS, 'topup');
    expect(receipt).toMatchObject({ actor_id: BUYER, description: { approved_by: ADMIN } });
    expect(receipt).not.toHaveProperty('idempotency_key');
  });
});
