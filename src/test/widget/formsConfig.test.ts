// @vitest-environment node
/**
 * GET /api/widget/config with the workspace's own forms
 * (docs/visitor-widget/P3A.md §4), through the real builder over the fake
 * database: what is there with them, and that nothing is without them, before
 * migration 462 or without the plan.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';
import { BASELINE_CASES, COLUMNS_AT_DEFAULT } from './configBaseline';
import { FORM_WORDS } from '../../../shared/widgetFormWords';
import type { PublicFormsConfig } from '../../../server/services/widget/forms/publicForms';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => holder.db.client.from(t), rpc: (f: string, a?: Row) => holder.db.client.rpc(f, a) }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-forms';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');

const req = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
const text = { id: 'orderno1', type: 'short_text', label: 'Order number', state: 'required' };
const FORM = (placement: string, fields: Row[] = [text], over: Row = {}): Row => ({
  id: `form-${placement}`, workspace_id: WS, placement, name: 'Form', enabled: true, revision: 2,
  document: { title: '', intro: '', fields }, created_at: '2026-12-26T00:00:00Z', updated_at: '2026-12-26T00:00:00Z', ...over,
});

type Body = Row & { forms?: PublicFormsConfig; modules: Record<string, string | null> };
async function configOf(opts: { row?: Row; forms?: Row[]; denied?: string[]; id?: string; edition?: 'iran' | 'international' } = {}): Promise<Body> {
  const edition = opts.edition ?? 'iran';
  const id = opts.id ?? 'default';
  const tables = widgetScenarioTables({ edition, ai: false, smart: false }) as Record<string, Row[]>;
  Object.assign(tables.widget_settings[0], { widget_template_id: id, widget_template_options: {} }, COLUMNS_AT_DEFAULT, opts.row);
  tables.widget_edition_settings = [{ edition, chat_templates: { items: { [id]: { enabled: true } } } }];
  if (opts.forms) tables.widget_forms = opts.forms;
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

describe('config.forms', () => {
  it.each([...BASELINE_CASES])('is there with its module in $id', async ({ id, edition }) => {
    const body = await configOf({ forms: [FORM('prechat'), FORM('offline', [{ ...text, state: 'hidden' }])], id, edition });
    expect(body.forms!.prechat).toMatchObject({ id: 'form-prechat', revision: 2, fields: [{ id: 'orderno1', required: true }] });
    // Everything in it is hidden: nothing is asked.
    expect(body.forms).not.toHaveProperty('offline');
    expect(body.modules.form).toMatch(/\/widget\/runtime-form\.(js\?v=|[0-9a-f]{8}\.js)/);
    // Core's own part for it (runtime.js corePart).
    expect(Object.keys(body.modules).filter((name) => name.startsWith('part-'))).toEqual(['part-forms']);
    expect(body.forms!.styleUrl).toMatch(/\/widget\/runtime-form\./);
    expect(Object.values(FORM_WORDS).map((w) => w.send)).toContain(body.forms!.words.send);
  });

  it('a form for the chat alone brings the module and the words, not the form', async () => {
    const { forms, modules } = await configOf({ forms: [FORM('chat')] });
    expect(Object.keys(forms!)).toEqual(['words', 'styleUrl']);
    expect(modules).toHaveProperty('form');
  });

  it('asks for no file nobody takes', async () => {
    const file = { id: 'photo001', type: 'attachment', label: 'Photo', state: 'required' };
    const fields = async (row: Row) => (await configOf({ forms: [FORM('offline', [text, file])], row })).forms!.offline!.fields.map((f) => f.type);
    expect(await fields({ attachments_enabled: true })).toEqual(['short_text', 'attachment']);
    expect(await fields({ attachments_enabled: false })).toEqual(['short_text']);
  });

  it('is absent without a form that is on, and without the plan', async () => {
    for (const opts of [{}, { forms: [] }, { forms: [FORM('prechat', [text], { enabled: false })] }, { forms: [FORM('prechat')], denied: ['advanced_forms'] }]) {
      const body = await configOf(opts);
      expect(body).not.toHaveProperty('forms');
      expect(body.modules).not.toHaveProperty('form');
    }
    expect((await configOf({ forms: [FORM('prechat'), FORM('offline')], denied: ['widget_prechat_form'] })).forms).not.toHaveProperty('prechat');
  });
});
