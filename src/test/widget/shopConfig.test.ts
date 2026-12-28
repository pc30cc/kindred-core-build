// @vitest-environment node
/**
 * GET /api/widget/config with shopping in the chat (docs/visitor-widget/P4.md
 * §4), through the real builder over the fake database: the parts that are on
 * with their module and words, and the same bytes as before when none is.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';
import { COLUMNS_AT_DEFAULT } from './configBaseline';
import { SHOP_WORDS } from '../../../shared/widgetShopWords';
import type { PublicShopConfig } from '../../../server/services/widget/shop/publicShop';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => holder.db.client.from(t), rpc: (f: string, a?: Row) => holder.db.client.rpc(f, a) }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key-shop';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');
const { readCoupon, readCoupons } = await import('../../../server/services/widget/shop/coupons.js');
await import('../../../server/services/contentTranslation/kinds/index.js');
const { contentKind } = await import('../../../server/services/contentTranslation/registry.js');

const req = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
const ALL = { shop_cards_enabled: true, shop_cart_enabled: true, shop_coupons_enabled: true };
type Body = Row & { shop?: PublicShopConfig; modules: Record<string, string | null> };

async function configOf(opts: { row?: Row; denied?: string[]; id?: string; edition?: 'iran' | 'international'; without?: boolean } = {}): Promise<Body> {
  const edition = opts.edition ?? 'iran';
  const id = opts.id ?? 'default';
  const tables = widgetScenarioTables({ edition, ai: false, smart: false }) as Record<string, Row[]>;
  Object.assign(tables.widget_settings[0], { widget_template_id: id, widget_template_options: {} }, COLUMNS_AT_DEFAULT, opts.row);
  if (opts.without) for (const column of Object.keys(ALL)) delete tables.widget_settings[0][column];
  tables.widget_edition_settings = [{ edition, chat_templates: { items: { [id]: { enabled: true } } } }];
  const denied = new Set(opts.denied ?? []);
  holder.db = createFakeDb(tables as never, {
    rpc: (fn: string, args?: Row) => (fn === 'check_workspace_entitlement' && denied.has(String(args?._feature))
      ? { data: { allowed: false, plan: 'pro', reason: 'feature_disabled' }, error: null } : allowAllRpc(fn, args)),
  } as never);
  snapshots.__resetWidgetConfigCachesForTests();
  (await import('../../../server/middleware/featureGating.js')).clearEntitlementCache();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
  const out = await snapshots.resolveWidgetConfigBody(config, req, WS, { edition, quotaFull: null });
  expect(out.status).toBe(200);
  return out.body as Body;
}

describe('config.shop', () => {
  it.each([['default', 'iran'], ['t1', 'iran'], ['t2', 'iran'], ['intl', 'international'], ['t1-intl', 'international'], ['t2-intl', 'international']] as const)('is there with its module in %s', async (id, edition) => {
    const body = await configOf({ row: ALL, id, edition });
    expect(Object.keys(body.shop!)).toEqual(['products', 'cart', 'coupons', 'words', 'styleUrl']);
    expect(body.shop).toMatchObject({ products: true, cart: true, coupons: true });
    expect(body.modules.shop).toMatch(/\/widget\/runtime-shop\.(js\?v=|[0-9a-f]{8}\.js)/);
    // Core's own part for it (runtime.js corePart).
    expect(Object.keys(body.modules).filter((name) => name.startsWith('part-'))).toEqual(['part-shop']);
    expect(body.shop!.styleUrl).toMatch(/\/widget\/runtime-shop\./);
    expect(Object.values(SHOP_WORDS).map((w) => w.add)).toContain(body.shop!.words.add);
  });

  it('says each part by itself, and the cart only with the cards', async () => {
    expect((await configOf({ row: { shop_coupons_enabled: true } })).shop).toMatchObject({ products: false, cart: false, coupons: true });
    expect((await configOf({ row: ALL, denied: ['widget_cart'] })).shop).toMatchObject({ products: true, cart: false, coupons: true });
    expect((await configOf({ row: ALL, denied: ['widget_product_cards'] })).shop).toMatchObject({ products: false, cart: false, coupons: true });
  });

  it('off, without the plan, with the chat off or before migration 463: the same bytes as before', async () => {
    const bare = JSON.stringify(await configOf());
    expect(bare).not.toMatch(/"shop|runtime-shop/);
    for (const opts of [
      { without: true }, { row: { shop_cart_enabled: true } }, { row: ALL, denied: ['widget_product_cards', 'widget_cart', 'widget_coupons'] },
    ]) expect(JSON.stringify(await configOf(opts))).toBe(bare);
    expect(await configOf({ row: { ...ALL, chat_enabled: false } })).not.toHaveProperty('shop');
  });
});

describe('the workspace\'s coupons', () => {
  const ID = '22222222-2222-4222-8222-222222222222';
  const row = (over: Row = {}): Row => ({ id: ID, workspace_id: WS, code: 'SAVE10', title: 'Ten percent', terms: 'Over $50', success: '', store_origin: null, starts_at: null, ends_at: '2027-01-01 00:00:00+00', enabled: true, version: 3, created_at: '2026-12-01T00:00:00Z', ...over });
  const client = (rows: Row[] | null) => {
    const db = createFakeDb((rows ? { workspace_coupons: rows } : {}) as never, {} as never);
    return db.client as never;
  };

  it('are read as they were saved, never another workspace\'s, and a row nobody could have saved is none', async () => {
    const sb = client([row(), row({ id: '33333333-3333-4333-8333-333333333333', workspace_id: 'other' }), row({ id: '44444444-4444-4444-8444-444444444444', code: 'A B' })]);
    expect(await readCoupons(sb, WS)).toEqual([{ id: ID, code: 'SAVE10', title: 'Ten percent', terms: 'Over $50', success: '', store_origin: null, starts_at: null, ends_at: '2027-01-01T00:00:00.000Z', enabled: true, version: 3 }]);
    expect((await readCoupon(sb, WS, ID))?.code).toBe('SAVE10');
    expect(await readCoupon(sb, 'other-ws', ID)).toBeNull();
  });

  it('a read that fails throws; before migration 463 there is none', async () => {
    const failing = (error: { code: string; message: string }) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit', 'maybeSingle']) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error }).then(ok);
      return { from: () => q } as never;
    };
    await expect(readCoupons(failing({ code: '57014', message: 'timeout' }), WS)).rejects.toThrow('timeout');
    await expect(readCoupon(failing({ code: '57014', message: 'timeout' }), WS, ID)).rejects.toThrow('timeout');
    const missing = { code: 'PGRST205', message: "Could not find the table 'public.workspace_coupons' in the schema cache" };
    expect([await readCoupons(failing(missing), WS), await readCoupon(failing(missing), WS, ID)]).toEqual([[], null]);
  });

  it('their texts are translated, the code never, and an old translation of the terms is not served', async () => {
    holder.db = createFakeDb({ workspace_coupons: [row()] } as never, {} as never);
    const kind = contentKind('shop_coupon')!;
    expect(kind.info).toMatchObject({ planKey: 'widget_coupons', whenOutdated: 'original', group: 'store' });
    const { texts } = await kind.list({ config, workspaceId: WS } as never);
    expect(texts.map((t) => [t.itemId, t.field, t.source])).toEqual([[ID, 'title', 'Ten percent'], [ID, 'terms', 'Over $50']]);
    expect(JSON.stringify(texts)).not.toContain('SAVE10');
  });
});
