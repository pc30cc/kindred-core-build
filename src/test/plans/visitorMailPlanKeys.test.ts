// @vitest-environment node
/**
 * The two plan switches of the mails to a visitor, once the platform sends
 * visitors any (shared/visitorEmail.ts, put on here by a module mock, as the
 * transcript's own tests do): the plan editor offers them, the key opens the
 * part and turning it on is refused without it. While the platform sends none
 * they give nothing, whatever the plan says: visitorWidgetPlanKeys.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { VISITOR_MAIL_PLAN_KEYS, VISITOR_WIDGET_PLAN_GROUP } from '../../../shared/visitorWidgetPlanKeys';
import { CONTROL_SWITCHES, type ControlPart } from '../../../shared/widgetControls';
import { allowAllRpc, createFakeDb, USER_A, widgetScenarioTables, WS, type FakeDb, type Row } from '../widget/widgetConfigFakeDb';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('../../../shared/visitorEmail', () => ({ VISITOR_EMAIL_FEATURES_ENABLED: true, VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'] }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => holder.db.client.from(t), rpc: (f: string, a?: Row) => holder.db.client.rpc(f, a) }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<object>()),
  authorizeWorkspaceAccess: async () => ({ userId: USER_A, role: 'owner', isAdmin: false }),
}));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({ assertPhoneVerificationSatisfied: async () => {} }));

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'k', corsOrigins: ['*'] } as never;
const { listCapabilities } = await import('../../../server/services/billing/capabilityRegistry.js');
const { controlPartNow } = await import('../../../server/services/widget/controls/controlParts.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: CONFIG }); next(); });
app.use('/api/widget-settings', widgetSettingsRouter);
const patch = (body: Row) => request(app).patch(`/api/widget-settings/${WS}`).send(body);

/** What a save wrote on widget_settings (the fake database keeps none of it). */
let written: Row[] = [];
function world(without: string | null, row: Row) {
  const tables = widgetScenarioTables({ edition: 'international', ai: true, smart: false });
  Object.assign(tables.widget_settings[0], row);
  holder.db = createFakeDb(tables, {
    rpc: (fn, args) => (fn === 'check_workspace_entitlement' && args?._feature === without
      ? { data: { allowed: false, plan: 'pro', reason: 'feature_not_in_plan' }, error: null } : allowAllRpc(fn, args)),
  });
  written = [];
  const from = holder.db.client.from;
  holder.db.client.from = (table) => {
    const query = from(table) as Record<string, (row?: unknown) => unknown>;
    if (table !== 'widget_settings') return query;
    return new Proxy(query, { get: (q, name) => (name === 'update' || name === 'upsert' ? (row: Row) => { written.push(row); return q[name](row); } : q[name as string]) });
  };
  clearEntitlementCache();
}
beforeEach(() => { vi.restoreAllMocks(); });

describe.each([...VISITOR_MAIL_PLAN_KEYS])('%s, with the platform\'s visitor mail on', (key) => {
  const [part, { column }] = Object.entries(CONTROL_SWITCHES).find(([, s]) => s.planKey === key) as [ControlPart, { column: string }];

  it('is offered in the plan editor, off', () => {
    expect(listCapabilities().find((cap) => cap.key === key)).toMatchObject({
      type: 'feature', group: VISITOR_WIDGET_PLAN_GROUP, defaultValue: false, planConfigurable: true, userVisible: true,
    });
  });

  it('opens the part, and nothing without it', async () => {
    world(null, { [column]: true });
    expect(await controlPartNow(CONFIG, WS, part)).toBe('on');
    world(key, { [column]: true });
    expect(await controlPartNow(CONFIG, WS, part)).toBe('off');
    world(null, { [column]: false });
    expect(await controlPartNow(CONFIG, WS, part)).toBe('off');
  });

  it('turning it on is refused without the key, and nothing is written', async () => {
    world(null, { [column]: false });
    expect((await patch({ [column]: true })).status).toBe(200);
    expect(written).toEqual([expect.objectContaining({ [column]: true })]);
    world(key, { [column]: false });
    const refused = await patch({ [column]: true });
    expect([refused.status, refused.body.error, refused.body.denied]).toEqual([403, 'plan_upgrade_required', [key]]);
    expect(written).toEqual([]);
  });
});
