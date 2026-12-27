// @vitest-environment node
/**
 * GET /api/widget/config with what a visitor can do with their chat
 * (docs/visitor-widget/P6.md §4), through the real builder over the fake
 * database: the parts that are on with their modules and words, and the same
 * bytes as before when none is; and the fresh answer the routes ask for.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';
import { COLUMNS_AT_DEFAULT } from './configBaseline';
import { CONTROL_WORDS } from '../../../shared/widgetControlsWords';
import { CONTROL_COLUMNS, CONTROL_SWITCHES, RATING_STYLE_SWITCH, type PublicControls } from '../../../shared/widgetControls';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb, mail: false }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => holder.db.client.from(t), rpc: (f: string, a?: Row) => holder.db.client.rpc(f, a) }),
}));
vi.mock('../../../shared/visitorEmail', () => ({
  get VISITOR_EMAIL_FEATURES_ENABLED() { return holder.mail; },
  VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'],
}));

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key-controls';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');
const { controlPartNow, publicControlsConfig } = await import('../../../server/services/widget/controls/controlParts.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
afterEach(() => { holder.mail = false; });

const req = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
const SWITCHES = Object.fromEntries(Object.values(CONTROL_SWITCHES).map(({ column }) => [column, true]));
const ALL = { ...SWITCHES, rating_style: 'numbers' };
const KEYS = [...Object.values(CONTROL_SWITCHES).map(({ planKey }) => planKey as string), RATING_STYLE_SWITCH.planKey as string];
const TEMPLATES = [['default', 'iran'], ['t1', 'iran'], ['t2', 'iran'], ['intl', 'international'], ['t1-intl', 'international'], ['t2-intl', 'international']] as const;
type Body = Row & { controls?: PublicControls; modules: Record<string, string | null> };

interface World { row?: Row; denied?: string[]; id?: string; edition?: 'iran' | 'international'; without?: boolean }
async function world(opts: World = {}) {
  const edition = opts.edition ?? 'iran';
  const id = opts.id ?? 'default';
  const tables = widgetScenarioTables({ edition, ai: false, smart: false }) as Record<string, Row[]>;
  Object.assign(tables.widget_settings[0], { widget_template_id: id, widget_template_options: {} }, COLUMNS_AT_DEFAULT, opts.row);
  if (opts.without) for (const column of CONTROL_COLUMNS) delete tables.widget_settings[0][column];
  tables.widget_edition_settings = [{ edition, chat_templates: { items: { [id]: { enabled: true } } } }];
  const denied = new Set(opts.denied ?? []);
  holder.db = createFakeDb(tables as never, {
    rpc: (fn: string, args?: Row) => (fn === 'check_workspace_entitlement' && denied.has(String(args?._feature))
      ? { data: { allowed: false, plan: 'pro', reason: 'feature_disabled' }, error: null } : allowAllRpc(fn, args)),
  } as never);
  snapshots.__resetWidgetConfigCachesForTests();
  clearEntitlementCache();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
}
async function configOf(opts: World = {}): Promise<Body> {
  await world(opts);
  const out = await snapshots.resolveWidgetConfigBody(config, req, WS, { edition: opts.edition ?? 'iran', quotaFull: null });
  expect(out.status).toBe(200);
  return out.body as Body;
}

describe('config.controls', () => {
  it.each(TEMPLATES)('is there with its modules in %s', async (id, edition) => {
    const body = await configOf({ row: ALL, id, edition });
    expect(Object.keys(body.controls!)).toEqual(['menu', 'window', 'end', 'export', 'rating', 'words', 'styleUrl', 'printStyleUrl']);
    expect(body.controls).toMatchObject({ menu: true, window: true, end: true, export: true, rating: 'numbers' });
    for (const name of ['menu', 'window', 'print']) expect(body.modules[name], name).toMatch(new RegExp(`/widget/runtime-${name}\\.(js\\?v=|[0-9a-f]{8}\\.js)`));
    // Core's own part for it (runtime.js corePart).
    expect(Object.keys(body.modules).filter((name) => name.startsWith('part-'))).toEqual(['part-controls']);
    expect(body.controls!.styleUrl).toMatch(/\/widget\/runtime-menu\./);
    expect(body.controls!.printStyleUrl).toMatch(/\/widget\/runtime-print\./);
    expect(Object.values(CONTROL_WORDS).map((w) => w.end)).toContain(body.controls!.words.end);
  });

  it('says each part by itself, and names only the modules that part needs', async () => {
    const end = await configOf({ row: { end_chat_enabled: true } });
    expect(end.controls).toMatchObject({ menu: false, window: false, end: true, export: false });
    expect([end.modules.menu, end.modules.window, end.modules.print].map(Boolean)).toEqual([true, false, false]);
    expect(end.controls).not.toHaveProperty('printStyleUrl');
    const printed = await configOf({ row: ALL, denied: KEYS.filter((key) => key !== 'widget_chat_export') });
    expect(printed.controls).toMatchObject({ menu: false, window: false, end: false, export: true });
    expect(printed.controls).not.toHaveProperty('rating');
    expect(printed.modules).not.toHaveProperty('window');
  });

  it('a rating look that is the template\'s own changes nothing', async () => {
    const bare = JSON.stringify(await configOf({ id: 't2' }));
    expect(JSON.stringify(await configOf({ id: 't2', row: { rating_style: 'faces' } }))).toBe(bare);
    expect((await configOf({ id: 't2', row: { rating_style: 'stars' } })).controls).toMatchObject({ rating: 'stars', end: false });
  });

  it.each(TEMPLATES)('off, without the plan or before migration 465: the same bytes as before (%s)', async (id, edition) => {
    const bare = JSON.stringify(await configOf({ id, edition }));
    expect(bare).not.toMatch(/"controls|runtime-(menu|window|print)/);
    for (const opts of [
      { without: true }, { row: { transcript_email_enabled: true, rating_reminder_enabled: true } }, { row: ALL, denied: KEYS },
    ]) expect(JSON.stringify(await configOf({ ...opts, id, edition }))).toBe(bare);
    expect(await configOf({ id, edition, row: { ...ALL, chat_enabled: false } })).not.toHaveProperty('controls');
  });

  it('the transcript is named only while the platform\'s visitor mail is on; the reminder never', async () => {
    const off = (await configOf({ row: ALL })).controls!;
    expect(off).not.toHaveProperty('transcript');
    expect(Object.keys(off.words).filter((key) => key.startsWith('transcript'))).toEqual([]);
    holder.mail = true;
    const on = await configOf({ row: ALL });
    expect(on.controls).toMatchObject({ transcript: true });
    expect(on.controls!.words.transcriptAsk).toContain('{email}');
    expect(JSON.stringify(on.controls)).not.toMatch(/reminder/i);
    expect((await configOf({ row: ALL, denied: ['widget_transcript_email'] })).controls).not.toHaveProperty('transcript');
    expect(await configOf({ row: { rating_reminder_enabled: true } })).not.toHaveProperty('controls');
  });

  it('another feature\'s item gets the menu\'s module and words without any part', () => {
    const base = { entitlements: { features: {} } as never, settings: {}, templateId: 'default', language: 'fa', styleUrl: '/m.css', printStyleUrl: '/p.css' };
    expect(publicControlsConfig(base)).toBeNull();
    expect(publicControlsConfig({ ...base, needed: true })).toEqual({
      menu: false, window: false, end: false, export: false, styleUrl: '/m.css',
      words: Object.fromEntries(Object.entries(CONTROL_WORDS.fa).filter(([key]) => !key.startsWith('transcript'))),
    });
  });
});

describe('a part, asked for now', () => {
  it('needs the switch, the plan and the chat; a read that fails is no answer', async () => {
    await world({ row: ALL });
    expect(await controlPartNow(config, WS, 'end')).toBe('on');
    await world({ row: { ...ALL, end_chat_enabled: false } });
    expect(await controlPartNow(config, WS, 'end')).toBe('off');
    await world({ row: { ...ALL, chat_enabled: false } });
    expect(await controlPartNow(config, WS, 'end')).toBe('off');
    await world({ row: ALL, denied: ['widget_end_chat'] });
    expect(await controlPartNow(config, WS, 'end')).toBe('off');
    await world({ row: ALL, without: true });
    expect(await controlPartNow(config, WS, 'export')).toBe('off');
    await world({ row: ALL });
    holder.db = createFakeDb({} as never, { rpc: () => ({ data: null, error: { code: '57014', message: 'timeout' } }) } as never);
    const failing = { select: () => failing, eq: () => failing, maybeSingle: () => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }) };
    holder.db.client.from = (() => failing) as never;
    clearEntitlementCache();
    expect(await controlPartNow(config, WS, 'end')).toBe('unread');
  });

  it('a mail is off while the platform\'s switch is, whatever the row and the plan say', async () => {
    await world({ row: ALL });
    expect(await controlPartNow(config, WS, 'transcript')).toBe('off');
    expect(await controlPartNow(config, WS, 'reminder')).toBe('off');
    holder.mail = true;
    expect(await controlPartNow(config, WS, 'transcript')).toBe('on');
  });
});
