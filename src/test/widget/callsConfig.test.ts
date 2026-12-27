// @vitest-environment node
/**
 * GET /api/widget/config with the call center's calls in the chat and a screen
 * shown in a call (docs/visitor-widget/P7.md §5.1), through the real builder
 * over the fake database: each part with its own module, stylesheet and words,
 * and the same bytes as before when neither is on.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';
import { COLUMNS_AT_DEFAULT } from './configBaseline';
import { CALL_WORDS } from '../../../shared/widgetCallWords';
import type { VisitorTopic } from '../../../shared/chatTemplateCatalog';
import type { PublicCallsConfig } from '../../../server/services/widget/calls/publicCalls';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => holder.db.client.from(t), rpc: (f: string, a?: Row) => holder.db.client.rpc(f, a) }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key-calls';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');
const { invalidatePlatformCallCenterCache } = await import('../../../server/services/callCenter/settings.js');

const req = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
const ALL = { call_actions_enabled: true, call_screen_share_enabled: true };
type Body = Row & { calls?: PublicCallsConfig; modules: Record<string, string | null>; templateOptions?: { topics?: VisitorTopic[] } };

interface World {
  row?: Row;
  denied?: string[];
  id?: string;
  edition?: 'iran' | 'international';
  /** The Super Admin's switch for sharing; 'unreadable': its row cannot be read. */
  platform?: boolean | 'unreadable';
  without?: boolean;
}
async function configOf(opts: World = {}): Promise<Body> {
  const edition = opts.edition ?? 'iran';
  const id = opts.id ?? 'default';
  const tables = widgetScenarioTables({ edition, ai: false, smart: false }) as Record<string, Row[]>;
  Object.assign(tables.widget_settings[0], { widget_template_id: id, widget_template_options: {} }, COLUMNS_AT_DEFAULT, opts.row);
  if (opts.without) for (const column of Object.keys(ALL)) delete tables.widget_settings[0][column];
  tables.widget_edition_settings = [{ edition, chat_templates: { items: { [id]: { enabled: true } } } }];
  tables.platform_call_center_settings = [{ singleton: true, call_center_enabled: true, screen_share_enabled: (opts.platform ?? true) === true }];
  const denied = new Set(opts.denied ?? []);
  const db = createFakeDb(tables as never, {
    rpc: (fn: string, args?: Row) => (fn === 'check_workspace_entitlement' && denied.has(String(args?._feature))
      ? { data: { allowed: false, plan: 'pro', reason: 'feature_disabled' }, error: null } : allowAllRpc(fn, args)),
  } as never);
  if (opts.platform === 'unreadable') {
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === 'platform_call_center_settings') throw new Error('down'); return from(t); }) as never;
  }
  holder.db = db;
  snapshots.__resetWidgetConfigCachesForTests();
  invalidatePlatformCallCenterCache();
  (await import('../../../server/middleware/featureGating.js')).clearEntitlementCache();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
  const out = await snapshots.resolveWidgetConfigBody(config, req, WS, { edition, quotaFull: null });
  expect(out.status).toBe(200);
  return out.body as Body;
}
const file = (name: string) => new RegExp(`/widget/runtime-${name}\\.(js|css)(\\?v=|$)|/widget/runtime-${name}\\.[0-9a-f]{8,}\\.(js|css)$`);

describe('config.calls', () => {
  it.each([['default', 'iran'], ['t1', 'iran'], ['t2', 'iran'], ['intl', 'international'], ['t1-intl', 'international'], ['t2-intl', 'international']] as const)('is there with both modules in %s', async (id, edition) => {
    const body = await configOf({ row: ALL, id, edition });
    expect(Object.keys(body.calls!)).toEqual(['actions', 'share', 'words', 'styleUrl', 'shareStyleUrl']);
    expect(body.calls).toMatchObject({ actions: true, share: true });
    expect(body.modules.calls).toMatch(file('calls'));
    expect(body.modules.share).toMatch(file('share'));
    // Core's part, and the menu's where the template has a menu of its own (calls alone bring none).
    expect(Object.keys(body.modules).filter((name) => name.startsWith('part-'))).toEqual(id.startsWith('t') ? ['part-controls', 'part-calls'] : ['part-calls']);
    expect(body.calls!.styleUrl).toMatch(file('calls'));
    expect(body.calls!.shareStyleUrl).toMatch(file('share'));
    expect(Object.values(CALL_WORDS)).toContainEqual(body.calls!.words);
  });

  it('names a module and its stylesheet only while its own part is on', async () => {
    const actions = await configOf({ row: { call_actions_enabled: true } });
    expect(actions.calls).toMatchObject({ actions: true, share: false, shareStyleUrl: null });
    expect(actions.modules).toHaveProperty('calls');
    expect(actions.modules).not.toHaveProperty('share');
    const share = await configOf({ row: { call_screen_share_enabled: true } });
    expect(share.calls).toMatchObject({ actions: false, share: true, styleUrl: null });
    expect(share.modules).toHaveProperty('share');
    expect(share.modules).not.toHaveProperty('calls');
    // A plan without one of the two takes that one only.
    expect((await configOf({ row: ALL, denied: ['widget_call_actions'] })).calls).toMatchObject({ actions: false, share: true });
    expect((await configOf({ row: ALL, denied: ['call_screen_share'] })).calls).toMatchObject({ actions: true, share: false });
  });

  it('shares no screen while the Super Admin has it off, or that cannot be read', async () => {
    for (const platform of [false, 'unreadable'] as const) {
      expect((await configOf({ row: ALL, platform })).calls, String(platform)).toMatchObject({ actions: true, share: false });
      expect(await configOf({ row: { call_screen_share_enabled: true }, platform }), String(platform)).not.toHaveProperty('calls');
    }
  });

  it('off, without the plan, with the chat off or before migration 466: the same bytes as before', async () => {
    const bare = JSON.stringify(await configOf());
    expect(bare).not.toMatch(/"calls"|runtime-calls|runtime-share|part-calls/);
    for (const opts of [{ without: true }, { row: ALL, denied: ['widget_call_actions', 'call_screen_share'] }, { row: { call_screen_share_enabled: true }, platform: false }] as World[]) {
      expect(JSON.stringify(await configOf(opts))).toBe(bare);
    }
    const off = await configOf({ row: { ...ALL, chat_enabled: false } });
    expect(off).not.toHaveProperty('calls');
    expect(JSON.stringify(off.modules)).not.toMatch(/runtime-(calls|share)/);
  });
});

describe('"Book a time" without a page', () => {
  const BOOKING = { label: 'Book a demo', icon: 'clock', kind: 'link', booking: true, fallback: 'Ask about a demo' };
  const topics = async (opts: World) => (await configOf({ ...opts, id: 't2-intl', edition: 'international' })).templateOptions?.topics;
  const row = (over: Row = {}): Row => ({ call_actions_enabled: true, widget_template_options: { topics: [BOOKING] }, ...over });

  it('names the callback it may ask for, only while calls are offered in the chat', async () => {
    expect(await topics({ row: row() })).toEqual([{ label: 'Ask about a demo', icon: 'clock', callback: 'Book a demo' }]);
    expect(await topics({ row: row({ call_actions_enabled: false }) })).toEqual([{ label: 'Ask about a demo', icon: 'clock' }]);
    expect(await topics({ row: row(), denied: ['widget_call_actions'] })).toEqual([{ label: 'Ask about a demo', icon: 'clock' }]);
    // A screen shown in calls is no callback.
    expect(await topics({ row: row({ call_actions_enabled: false, call_screen_share_enabled: true }) })).toEqual([{ label: 'Ask about a demo', icon: 'clock' }]);
  });

  it('a page it has comes first', async () => {
    expect(await topics({ row: row({ booking_url: 'https://shop.example/book' }) })).toEqual([{ label: 'Book a demo', icon: 'clock', url: 'https://shop.example/book' }]);
  });
});
