// @vitest-environment node
/**
 * The change trail on the Finance page names every money setting a Super
 * Admin moves: a plan created, edited, deactivated, given to a workspace or
 * taken back, a gateway's switches and credentials, the billing settings, the
 * plan a new workspace starts on, and the AI billing's mode, rate,
 * multiplier and model prices. A row holds the old and the new value of the changed fields
 * only and never a credential, a save that changed nothing leaves none, and
 * a row that cannot be written never fails the change.
 *
 * The real routers over the real data layer (the in-process PostgREST engine)
 * on a database built by the whole chain. Driven by TEST_DATABASE_URL;
 * skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('the change trail of the money settings', () => {
  let chain: FullChainDatabase;
  let app: express.Express;
  let token = '';
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const owner = randomUUID();
  const superAdmin = randomUUID();
  const ws = randomUUID();
  const send = async (method: 'post' | 'put' | 'delete', path: string, body: object = {}) => {
    const res = await request(app)[method](path).set({ Authorization: `Bearer ${token}` }).send(body);
    expect({ path, status: res.status, body: res.status === 200 ? {} : res.body }).toEqual({ path, status: 200, body: {} });
    return res.body as Row;
  };
  /** The rows written since the last look. */
  let seen = 0;
  const trail = async (): Promise<Row[]> => {
    const rows = await q(`SELECT action, workspace_id, user_id, entity_type, entity_id, old_value, new_value FROM public.audit_logs ORDER BY created_at, id`);
    const fresh = rows.slice(seen);
    seen = rows.length;
    return fresh;
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `money_trail_${Date.now()}`);
    for (const id of [owner, superAdmin]) {
      await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Person')`, [id, `p-${id.slice(0, 8)}@test.local`]);
    }
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [superAdmin]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, owner]);
    await q(`UPDATE public.platform_settings SET region_mode = 'multi'`);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    delete process.env.DATABASE_MAX_ROWS;
    const config = (await import('../../../server/config.js')).loadConfig();
    const { requirePlatformAdmin } = await import('../../../server/lib/workspaceAuth.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/plans', (await import('../../../server/routes/plans.js')).plansRouter);
    app.use('/api/ai-billing', (await import('../../../server/routes/aiBilling.js')).aiBillingRouter);
    app.use('/api/admin/billing', (await import('../../../server/routes/adminBilling.js')).adminBillingRouter);
    app.use('/api/admin/billing-locks', (await import('../../../server/routes/adminBillingLocks.js')).adminBillingLocksRouter);
    app.use('/api/admin/management', (await import('../../../server/routes/adminManagement.js')).adminManagementRouter);
    // Under adminRouter in production, whose gate names the admin.
    app.use('/api/admin/simple-billing', async (req, res, next) => {
      const id = await requirePlatformAdmin(req, res);
      if (!id) return;
      Object.assign(req, { adminUser: { id } });
      next();
    }, (await import('../../../server/routes/adminSimpleBilling.js')).adminSimpleBillingRouter);
    token = (await createSession(config as never, { userId: superAdmin, email: `p-${superAdmin.slice(0, 8)}@test.local` })).token;
    await trail();
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('a plan: created, edited, given to a workspace, taken back, deactivated', async () => {
    const slug = `trail-${Date.now()}`;
    const { plan } = await send('post', '/api/plans/admin', { name: 'Trail', slug, prices: { USD: { monthly: 1900 } }, limits: { max_contacts: 100, max_operators: 3 } }) as { plan: { id: string } };
    const [created] = await trail();
    expect(created).toMatchObject({ action: 'admin.plan.created', user_id: superAdmin, entity_type: 'billing_plan', entity_id: plan.id, old_value: null });
    expect(created.new_value).toMatchObject({ plan: slug, prices: { USD: { monthly: 1900 } } });

    // The editor sends the whole plan back: only what moved is recorded.
    await send('put', `/api/plans/admin/${plan.id}`, { name: 'Trail', is_hidden: true, prices: { USD: { monthly: 2900 } }, limits: { max_contacts: 250, max_operators: 3 } });
    const [edited] = await trail();
    expect(edited).toMatchObject({ action: 'admin.plan.updated', entity_id: plan.id });
    expect(edited.old_value).toMatchObject({ is_hidden: false, prices: { USD: { monthly: 1900 } }, limits: { max_contacts: 100 } });
    expect(edited.new_value).toMatchObject({ plan: slug, is_hidden: true, prices: { USD: { monthly: 2900 } }, limits: { max_contacts: 250 } });
    expect((edited.new_value as { limits: Row }).limits).not.toHaveProperty('max_operators');
    await send('put', `/api/plans/admin/${plan.id}`, { name: 'Trail', is_hidden: true });
    expect(await trail()).toEqual([]);

    await send('post', '/api/plans/admin/assign', { workspaceId: ws, planId: plan.id, interval: 'yearly' });
    const [assigned] = await trail();
    expect(assigned).toMatchObject({ action: 'admin.plan.assigned', workspace_id: ws, user_id: superAdmin });
    expect(assigned.new_value).toMatchObject({ plan: slug, status: 'active', billing_interval: 'yearly', current_period_end: expect.any(String) });
    await send('post', '/api/plans/admin/revoke', { workspaceId: ws });
    const [revoked] = await trail();
    expect(revoked).toMatchObject({ action: 'admin.plan.revoked', workspace_id: ws, old_value: { plan: slug, status: 'active' } });

    await send('delete', `/api/plans/admin/${plan.id}`);
    expect(await trail()).toMatchObject([{ action: 'admin.plan.deactivated', entity_id: plan.id, old_value: { is_active: true }, new_value: { plan: slug, is_active: false } }]);
  });

  it('a gateway: its switches, and that a credential changed but never the credential', async () => {
    await send('put', '/api/admin/billing/gateways', { provider_name: 'stripe', is_active: true, currencies: ['USD'] });
    const [on] = await trail();
    expect(on).toMatchObject({ action: 'admin.gateway.updated', new_value: { gateway: 'stripe', is_active: true, currencies: ['USD'] } });
    await send('put', '/api/admin/billing/gateways', { provider_name: 'stripe', is_active: false, currencies: ['USD'] });
    expect(await trail()).toMatchObject([{ old_value: { is_active: true }, new_value: { gateway: 'stripe', is_active: false } }]);

    const keys = ['sk_test_first_value_000000', 'sk_test_second_value_111111'];
    await send('put', '/api/admin/billing/providers/stripe', { config: { secret_key: keys[0], publishable_key: 'pk_test_1' } });
    await send('put', '/api/admin/billing/providers/stripe', { config: { secret_key: keys[1], publishable_key: 'pk_test_2' } });
    // The form never received the key: a save without it keeps it, and changes nothing.
    await send('put', '/api/admin/billing/providers/stripe', { config: { publishable_key: 'pk_test_2' } });
    const saves = await trail();
    expect(saves.map((r) => [r.action, r.old_value, r.new_value])).toEqual([
      ['admin.gateway_credentials.updated', null, { gateway: 'stripe', secret_key: 'changed', publishable_key: 'pk_test_1' }],
      ['admin.gateway_credentials.updated', { publishable_key: 'pk_test_1' }, { gateway: 'stripe', secret_key: 'changed', publishable_key: 'pk_test_2' }],
    ]);
    const everything = JSON.stringify(await q(`SELECT * FROM public.audit_logs`));
    for (const key of keys) expect(everything).not.toContain(key);
  });

  it('the billing settings, the locks switch and the plan of a new workspace', async () => {
    const settings = { seller: { name: 'Seller One' }, vat_percent: { USD: 5 }, receipt_prefix: 'R' };
    await send('put', '/api/admin/simple-billing/settings', settings);
    await trail();
    await send('put', '/api/admin/simple-billing/settings', { ...settings, vat_percent: { USD: 9 } });
    await send('put', '/api/admin/simple-billing/settings', { ...settings, vat_percent: { USD: 9 } });
    expect((await trail()).map((r) => [r.action, r.old_value, r.new_value])).toEqual([
      ['admin.billing_settings.updated', { vat_percent: { USD: 5 } }, { vat_percent: { USD: 9 } }],
    ]);
    await send('put', '/api/admin/billing-locks', { enabled: true });
    expect(await trail()).toMatchObject([{ action: 'admin.billing_locks.updated', new_value: { locks_enabled: true } }]);

    const [{ signup_default_plan_mode: was }] = await q(`SELECT signup_default_plan_mode FROM public.platform_settings`);
    const next = was === 'trial' ? 'free' : 'trial';
    await send('put', '/api/admin/management/platform-settings', { signup_default_plan_mode: next });
    await send('put', '/api/admin/management/platform-settings', { signup_default_plan_mode: next });
    expect((await trail()).map((r) => [r.action, r.new_value])).toEqual([['admin.signup_plan.updated', { signup_default_plan_mode: next }]]);
  });

  it('the AI billing: the rate, the multiplier, a model\'s price and the mode', async () => {
    await send('post', '/api/ai-billing/admin/pricing/exchange-rates', { from: 'USD', to: 'TRY', rate: '40' });
    await send('post', '/api/ai-billing/admin/pricing/exchange-rates', { from: 'USD', to: 'TRY', rate: '42.5' });
    await send('post', '/api/ai-billing/admin/pricing/sell-policies', { multiplier: '2' });
    await send('post', '/api/ai-billing/admin/pricing/sell-policies', { multiplier: '3' });
    const card = (output: string) => ({ provider: 'openai', modelKey: 'trail-model', currency: 'USD', components: [
      { component_type: 'INPUT_TOKENS', unit_amount: '0.10' }, { component_type: 'OUTPUT_TOKENS', unit_amount: output },
    ] });
    await send('post', '/api/ai-billing/admin/pricing/rate-cards', card('0.50'));
    await send('post', '/api/ai-billing/admin/pricing/rate-cards', card('0.75'));
    await send('post', '/api/ai-billing/admin/mode', { mode: 'ENFORCED' });
    await send('post', '/api/ai-billing/admin/mode', { mode: 'METER_ONLY' });
    const rows = (await trail()).map((r) => [r.action, r.old_value, r.new_value]);
    expect(rows).toContainEqual(['admin.ai_billing.exchange_rate_changed', { rate: 40 }, { from: 'USD', to: 'TRY', rate: 42.5 }]);
    expect(rows).toContainEqual(['admin.ai_billing.multiplier_changed', { multiplier: 2 }, { multiplier: 3 }]);
    const prices = rows.filter(([action]) => action === 'admin.ai_billing.price_published')
      .map(([, was, is]) => [was, is].map((v) => v && Object.fromEntries(Object.entries(v as Row).map(([k, x]) => [k, Number.isNaN(Number(x)) ? x : Number(x)]))));
    expect(prices).toEqual([
      [null, { provider: 'openai', model: 'trail-model', input: 0.1, output: 0.5 }],
      [{ output: 0.5 }, { provider: 'openai', model: 'trail-model', output: 0.75 }],
    ]);
    expect(rows).toContainEqual(['admin.ai_billing.mode_changed', { mode: 'ENFORCED' }, { mode: 'METER_ONLY' }]);
  });

  it('a row that cannot be written leaves the change saved and answered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await q(`ALTER TABLE public.audit_logs RENAME TO audit_logs_away`);
    try {
      await send('put', '/api/admin/billing/gateways', { provider_name: 'stripe', is_active: true });
    } finally {
      await q(`ALTER TABLE public.audit_logs_away RENAME TO audit_logs`);
      warn.mockRestore();
    }
    expect(await q(`SELECT is_active FROM public.billing_gateways WHERE provider_name = 'stripe'`)).toEqual([{ is_active: true }]);
    expect(await trail()).toEqual([]);
  });
});
