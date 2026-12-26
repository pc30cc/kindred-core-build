// @vitest-environment node
/**
 * "Off changes nothing" (docs/visitor-widget/, rule 1): with every option
 * added since the brief's base commit off, GET /api/widget/config is what it
 * was there, key order included, for all six chat templates. Three rows are
 * asked: one from before the new columns exist, one with them at their
 * defaults, and one that uses them all; each on a plan without the capabilities added since,
 * which is every plan until the Super Admin turns one on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb } from './widgetConfigFakeDb';
import { BASELINE_CASES, COLUMNS_AT_DEFAULT, NEW_CAPABILITIES, optionsInUse, ROW_IN_USE, comparableConfig, readBaseline, type ConfigBody } from './configBaseline';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => holder.db.client.from(t),
    rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
  }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-baseline';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshotMod = await import('../../../server/services/widget/configSnapshot.js');

const req = {
  query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' },
} as unknown as Request;

/** The body's `now`: a Saturday morning in Tehran, so nothing depends on the clock of the machine. */
const NOW = new Date('2026-10-17T10:00:00Z');

async function configFor(
  { id, edition }: (typeof BASELINE_CASES)[number],
  opts: { row?: Record<string, unknown>; denied?: readonly string[]; platformInUse?: boolean } = {},
): Promise<ConfigBody> {
  const tables = widgetScenarioTables({ edition, ai: false, smart: false });
  Object.assign(tables.widget_settings[0], { widget_template_id: id, widget_template_options: {} }, opts.row);
  (tables as Record<string, unknown[]>).widget_edition_settings = [{
    edition,
    // What the Super Admin has set up reaches no plan without the switch for it.
    chat_templates: { items: { [id]: { enabled: true, ...(opts.platformInUse ? { options: optionsInUse(id) } : {}) } } },
    ...(opts.platformInUse ? { visitor_languages: { enabled: ['en', 'fa', 'de'], fallback: 'en' }, booking_url: 'https://book.example.com/brand' } : {}),
  }];
  const denied = new Set(opts.denied ?? []);
  holder.db = createFakeDb(tables, {
    rpc: (fn, args) => (fn === 'check_workspace_entitlement' && denied.has(String(args?._feature))
      ? { data: { allowed: false, plan: 'pro', reason: 'feature_not_in_plan' }, error: null }
      : allowAllRpc(fn, args)),
  });
  snapshotMod.__resetWidgetConfigCachesForTests();
  (await import('../../../server/middleware/featureGating.js')).clearEntitlementCache();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
  (await import('../../../server/services/ai-agent/platformSettings.js')).__resetPlatformAiAgentSettingsCache();
  const out = await snapshotMod.resolveWidgetConfigBody(config, req, WS, { edition, quotaFull: null, now: NOW });
  expect(out.status).toBe(200);
  return comparableConfig(out.body as ConfigBody);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  delete process.env.WIDGET_CONFIG_CACHE_TTL_MS;
});
afterEach(() => { vi.useRealTimers(); });

describe('GET /config with every new option off is the base commit’s', () => {
  for (const c of BASELINE_CASES) {
    it(c.id, async () => {
      const recorded = readBaseline()[c.id];
      expect(recorded, `${c.id} is recorded`).toBeTruthy();
      expect(recorded.templateId).toBe(c.id);
      // As text: the order of the keys counts too.
      const was = JSON.stringify(recorded, null, 1);
      expect(JSON.stringify(await configFor(c, { denied: NEW_CAPABILITIES }), null, 1), 'before the new columns').toBe(was);
      expect(JSON.stringify(await configFor(c, { row: COLUMNS_AT_DEFAULT, denied: NEW_CAPABILITIES }), null, 1), 'the new columns at their defaults').toBe(was);
      // On a plan with them all, a workspace that set nothing up gets the help search and nothing else.
      const { helpSearch, ...rest } = await configFor(c, { row: COLUMNS_AT_DEFAULT });
      expect(helpSearch).toBe(c.id === 'default' || c.id === 'intl' ? true : undefined);
      expect(JSON.stringify(rest, null, 1), 'the plan has them, nothing is set up').toBe(was);
      const inUse = { row: { ...COLUMNS_AT_DEFAULT, ...ROW_IN_USE, widget_template_options: optionsInUse(c.id) }, platformInUse: true };
      expect(JSON.stringify(await configFor(c, { ...inUse, denied: NEW_CAPABILITIES }), null, 1), 'in use, on a plan that refuses it').toBe(was);
      // The row above does say something once the plan allows it.
      expect(JSON.stringify(await configFor(c, inUse), null, 1), 'in use, on a plan with it').not.toBe(was);
    });
  }
});
