/**
 * GET /config with a "book a time" topic (docs/visitor-widget/P2C.md §4):
 * where it goes for a customer's workspace and for the platform's own, on one
 * database. The brand's link never reaches a customer's widget, in any part
 * of the answer; without a link the topic is a conversation with its
 * department, and no address comes from anywhere else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { createFakeDb, allowAllRpc, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';
import { widgetStarterPreset } from '../../../shared/widgetStarterPresets';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => holder.db.client.from(t),
    rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
  }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-booking';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');
const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
const { __resetPlatformHostsCache } = await import('../../../server/services/platformHosts.js');

const request = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
const PLATFORM_WS = '9c0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const SALES = '11111111-1111-4111-8111-111111111111';
const BRAND = 'https://brand-calendar.example/demo';
const OWN = 'https://own-calendar.example/visit';
const BOOKING = { label: 'Book a demo', icon: 'clock', kind: 'link', booking: true, departmentId: SALES, fallback: 'Ask about a demo' };
type Edition = 'iran' | 'international';

async function setUp(options: { edition?: Edition; own?: Partial<Record<string, string>>; topics?: unknown[]; deny?: string[]; brand?: Partial<Record<Edition, string>> } = {}) {
  const edition = options.edition ?? 'international';
  const tables = widgetScenarioTables({ edition, ai: false, smart: false, locale: 'en' }) as Record<string, Row[]>;
  const row = { ...tables.widget_settings[0], widget_template_options: { topics: options.topics ?? [BOOKING] } };
  tables.widget_settings = [WS, PLATFORM_WS].map((id) => ({ ...row, workspace_id: id, booking_url: options.own?.[id] ?? null }));
  tables.workspaces.push({ id: PLATFORM_WS, name: 'The brand' });
  tables.platform_domains = [{ primary_domain: 'brand.example' }];
  tables.workspace_domains = [{ workspace_id: PLATFORM_WS, normalized_domain: 'brand.example', verified: true }, { workspace_id: WS, normalized_domain: 'shop.example', verified: true }];
  const brand = options.brand ?? { iran: 'https://iran.example/x', international: 'https://intl.example/x', [edition]: BRAND };
  tables.widget_edition_settings = Object.entries(brand).map(([id, booking_url]) => ({ edition: id, chat_templates: {}, visitor_languages: {}, booking_url }));
  const denied = new Set(options.deny ?? []);
  holder.db = createFakeDb(tables, {
    rpc: (fn, args) => (fn === 'check_workspace_entitlement' && denied.has(String(args?._feature))
      ? { data: { allowed: false, plan: 'pro', reason: 'feature_disabled' }, error: null }
      : allowAllRpc(fn, args)),
  });
  snapshots.__resetWidgetConfigCachesForTests();
  __resetPlatformHostsCache();
  (await import('../../../server/middleware/featureGating.js')).clearEntitlementCache();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
}
async function configOf(workspaceId: string, edition: Edition = 'international') {
  const out = await snapshots.resolveWidgetConfigBody(config, request, workspaceId, { edition, quotaFull: null });
  expect(out.status).toBe(200);
  return { text: JSON.stringify(out.body), topics: (out.body.templateOptions as { topics?: unknown }).topics };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('where "book a time" goes', () => {
  it.each(['iran', 'international'] as const)('%s: the brand\'s link opens in the platform\'s own workspace; a customer\'s widget never carries it', async (edition) => {
    await setUp({ edition });
    expect((await configOf(PLATFORM_WS, edition)).topics).toEqual([{ label: 'Book a demo', icon: 'clock', url: BRAND }]);
    const customer = await configOf(WS, edition);
    expect(customer.topics).toEqual([{ label: 'Ask about a demo', icon: 'clock', departmentId: SALES }]);
    expect(customer.text).not.toMatch(/brand-calendar|iran\.example|intl\.example/);
    // Nor the other brand's, to anyone.
    expect((await configOf(PLATFORM_WS, edition)).text).not.toMatch(/iran\.example|intl\.example/);
  });

  it('a workspace\'s own link wins, in both, and stands in no other key', async () => {
    await setUp({ own: { [WS]: OWN, [PLATFORM_WS]: OWN } });
    for (const id of [WS, PLATFORM_WS]) {
      const body = await configOf(id);
      expect(body.topics, id).toEqual([{ label: 'Book a demo', icon: 'clock', url: OWN }]);
      expect(body.text.split(OWN), id).toHaveLength(2);
      expect(body.text, id).not.toMatch(/brand-calendar|booking_?url/i);
    }
  });

  it.each([['iran', 'fa'], ['international', 'en'], ['international', 'tr']] as const)('%s, %s: with no link stored, the brand\'s own examples send no address at all', async (edition, locale) => {
    await setUp({ edition, brand: {}, topics: widgetStarterPreset(edition, locale).topics });
    for (const id of [WS, PLATFORM_WS]) {
      const { topics } = await configOf(id, edition);
      expect((topics as unknown[]).length, id).toBeGreaterThan(2);
      expect(JSON.stringify(topics), id).not.toMatch(/https?:|"url"/);
    }
  });

  it('a link with no topic that opens it is sent to nobody', async () => {
    await setUp({ own: { [WS]: OWN }, topics: [{ label: 'Prices', icon: 'tag' }] });
    expect((await configOf(WS)).text).not.toContain('own-calendar');
    expect((await configOf(PLATFORM_WS)).text).not.toContain('brand-calendar');
  });

  it('a stored link that is not https is no link', async () => {
    await setUp({ own: { [WS]: 'http://own-calendar.example' }, brand: { international: 'javascript:alert(1)' } });
    for (const id of [WS, PLATFORM_WS]) expect((await configOf(id)).topics, id).toEqual([{ label: 'Ask about a demo', icon: 'clock', departmentId: SALES }]);
  });

  it('a plan without the appearance editor has neither the topics nor the link', async () => {
    await setUp({ own: { [WS]: OWN }, deny: ['widget_appearance'] });
    const body = await configOf(WS);
    expect(body.topics).toBeUndefined();
    expect(body.text).not.toMatch(/own-calendar|Book a demo|Ask about a demo/);
  });

  it('while whose workspace it is cannot be read, it is nobody\'s: a conversation', async () => {
    await setUp();
    holder.db.options.failingTables = new Set(['workspace_domains']);
    expect((await configOf(PLATFORM_WS)).topics).toEqual([{ label: 'Ask about a demo', icon: 'clock', departmentId: SALES }]);
  });
});

describe('the link in the platform snapshot', () => {
  it('a save shows after `platform`; a failed read keeps the last one and is degraded', async () => {
    await setUp();
    expect(await snapshots.getWidgetPlatformSnapshot(config)).toMatchObject({ degraded: false, bookingReady: true, bookingUrls: { international: BRAND } });
    holder.db.tables.widget_edition_settings.find((r) => r.edition === 'international')!.booking_url = OWN;
    invalidateLocal(['platform']);
    expect((await configOf(PLATFORM_WS)).topics).toEqual([expect.objectContaining({ url: OWN })]);
    invalidateLocal(['platform']);
    holder.db.options.failingTables = new Set(['widget_edition_settings']);
    expect(await snapshots.getWidgetPlatformSnapshot(config)).toMatchObject({ degraded: true, bookingUrls: { international: OWN } });
  });

  it('before 461c there is no link and nothing is degraded', async () => {
    await setUp();
    const from = holder.db.client.from;
    holder.db.client.from = ((table: string) => {
      const query = from(table) as { select: (columns?: string) => unknown };
      const select = query.select.bind(query);
      query.select = (columns?: string) => (table === 'widget_edition_settings' && /booking_url/.test(String(columns))
        ? Promise.resolve({ data: null, error: { code: '42703', message: 'column widget_edition_settings.booking_url does not exist' } })
        : select(columns));
      return query;
    }) as typeof from;
    expect(await snapshots.getWidgetPlatformSnapshot(config)).toMatchObject({ degraded: false, bookingReady: false, bookingUrls: {} });
    expect((await configOf(PLATFORM_WS)).topics).toEqual([{ label: 'Ask about a demo', icon: 'clock', departmentId: SALES }]);
  });
});
