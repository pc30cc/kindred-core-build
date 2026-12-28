// @vitest-environment node
/**
 * GET /api/widget/config with tickets (docs/visitor-widget/P5.md §4),
 * through the real builder over the fake database: how they are offered, with
 * the module, the forms' one and the words, and the same bytes as before when
 * they are off.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';
import { COLUMNS_AT_DEFAULT } from './configBaseline';
import { TICKET_WORDS } from '../../../shared/widgetTicketWords';
import type { PublicTicketsConfig } from '../../../shared/visitorTickets';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => holder.db.client.from(t), rpc: (f: string, a?: Row) => holder.db.client.rpc(f, a) }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key-tickets';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');
const { readTicketSettings } = await import('../../../server/services/widget/tickets/settings.js');
await import('../../../server/services/contentTranslation/kinds/index.js');
const { contentKind } = await import('../../../server/services/contentTranslation/registry.js');

const req = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
const ON = { ticket_mode: 'both', ticket_form: { title: 'Tell us', done: 'We have it.' } };
type Body = Row & { tickets?: PublicTicketsConfig; modules: Record<string, string | null> };

async function configOf(opts: { row?: Row; denied?: string[]; id?: string; edition?: 'iran' | 'international'; without?: boolean } = {}): Promise<Body> {
  const edition = opts.edition ?? 'iran';
  const id = opts.id ?? 'default';
  const tables = widgetScenarioTables({ edition, ai: false, smart: false }) as Record<string, Row[]>;
  Object.assign(tables.widget_settings[0], { widget_template_id: id, widget_template_options: {} }, COLUMNS_AT_DEFAULT, opts.row);
  if (opts.without) for (const column of Object.keys(ON)) delete tables.widget_settings[0][column];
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

describe('config.tickets', () => {
  it.each([['default', 'iran'], ['t1', 'iran'], ['t2', 'iran'], ['intl', 'international'], ['t1-intl', 'international'], ['t2-intl', 'international']] as const)('is there with its modules in %s', async (id, edition) => {
    const body = await configOf({ row: ON, id, edition });
    expect(Object.keys(body.tickets!)).toEqual(['mode', 'words', 'formWords', 'styleUrl', 'formStyleUrl']);
    expect(body.tickets!.mode).toBe('both');
    expect(body.modules.ticket).toMatch(/\/widget\/runtime-ticket\.(js\?v=|[0-9a-f]{8}\.js)/);
    // The form in it is drawn by the forms' own module, with no form of the workspace.
    expect(body.modules.form).toMatch(/\/widget\/runtime-form\./);
    // Core's own part for it (runtime.js corePart).
    expect(Object.keys(body.modules).filter((name) => name.startsWith('part-'))).toEqual(['part-forms', 'part-tickets', 'part-controls']);
    expect(body).not.toHaveProperty('forms');
    expect(body.tickets!.styleUrl).toMatch(/\/widget\/runtime-ticket\./);
    expect(body.tickets!.formStyleUrl).toMatch(/\/widget\/runtime-form\./);
    expect(Object.values(TICKET_WORDS).map((w) => w.create)).toContain(body.tickets!.words.create);
    expect(body.tickets!.formWords.send).toBeTruthy();
  });

  it('bring the chat’s menu to a template without one, every part of the visitor’s own controls off; the others draw it themselves', async () => {
    const parts = { menu: false, window: false, end: false, export: false };
    const body = await configOf({ row: ON }) as Body & { controls?: Row };
    expect(body.controls).toMatchObject(parts);
    expect(body.modules.menu).toMatch(/\/widget\/runtime-menu\./);
    expect(body.modules).not.toHaveProperty('window');
    expect(await configOf({ row: ON, id: 't2' })).not.toHaveProperty('controls');
    expect(await configOf({ row: { ...ON, ticket_mode: 'off' } })).not.toHaveProperty('controls');
  });

  it('says nothing of the form, the departments or a ticket', async () => {
    const text = JSON.stringify(await configOf({ row: ON }));
    expect(text).not.toContain('Tell us');
    expect(text).not.toContain('We have it.');
    expect((await configOf({ row: { ...ON, ticket_mode: 'prefer' } })).tickets!.mode).toBe('prefer');
  });

  it('off, without the plan, with the chat off or before migration 464: the same bytes as before', async () => {
    const bare = JSON.stringify(await configOf());
    expect(bare).not.toMatch(/"tickets?"|runtime-ticket/);
    for (const opts of [{ without: true }, { row: { ...ON, ticket_mode: 'off' } }, { row: ON, denied: ['widget_tickets'] }]) expect(JSON.stringify(await configOf(opts))).toBe(bare);
    expect(await configOf({ row: { ...ON, chat_enabled: false } })).not.toHaveProperty('tickets');
  });
});

describe('the workspace\'s setting', () => {
  const answering = (answer: { data?: unknown; error?: { code: string; message: string } }) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'maybeSingle']) q[m] = () => q;
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null, ...answer }).then(ok);
    return { from: () => q } as never;
  };

  it('is read as it is; without the columns, off with the default form; a failed read throws', async () => {
    expect(await readTicketSettings(answering({ data: ON }), WS)).toMatchObject({ mode: 'both', form: { title: 'Tell us', fields: { email: 'required' } } });
    for (const answer of [{}, { error: { code: '42703', message: 'column does not exist' } }]) expect(await readTicketSettings(answering(answer), WS)).toMatchObject({ mode: 'off', form: { title: '' } });
    await expect(readTicketSettings(answering({ error: { code: '57014', message: 'timeout' } }), WS)).rejects.toThrow('timeout');
  });

  it('the owner\'s own words are translated, under the plan\'s key', async () => {
    const tables = widgetScenarioTables({ edition: 'iran', ai: false, smart: false }) as Record<string, Row[]>;
    Object.assign(tables.widget_settings[0], ON);
    holder.db = createFakeDb(tables as never, {} as never);
    const kind = contentKind('widget_ticket_form')!;
    expect(kind.info).toMatchObject({ planKey: 'widget_tickets', group: 'tickets', served: 'request' });
    const { texts } = await kind.list({ config, workspaceId: WS } as never);
    expect(texts.map((t) => [t.field, t.source])).toEqual([['title', 'Tell us'], ['done', 'We have it.']]);
  });
});
