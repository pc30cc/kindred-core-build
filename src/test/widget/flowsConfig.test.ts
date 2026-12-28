// @vitest-environment node
/**
 * GET /api/widget/config with guided flows (docs/visitor-widget/P3B.md §4.1),
 * through the real builder over the fake database: what is there with a live
 * one, what each place that starts one becomes without it, and that nothing is
 * without a live flow, before migration 462b or without the plan.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';
import { BASELINE_CASES, COLUMNS_AT_DEFAULT } from './configBaseline';
import { FLOW_WORDS } from '../../../shared/widgetFlowWords';
import type { PublicFlowsConfig } from '../../../server/services/widget/flows/publicFlows';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => holder.db.client.from(t), rpc: (f: string, a?: Row) => holder.db.client.rpc(f, a) }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-flows';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');

const LIVE = '33333333-3333-4333-8333-333333333333';
const PAUSED = '44444444-4444-4444-8444-444444444444';
const req = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
const FLOW = (id: string, status: string, over: Row = {}): Row => ({
  id, workspace_id: WS, name: 'Returns', status, draft: { v: 1, start: '', steps: [] }, draft_version: 1, live_revision: status === 'draft' ? null : 1,
  created_at: '2026-12-26T00:00:00Z', updated_at: '2026-12-26T00:00:00Z', ...over,
});
const starts = (flow: string): Row => ({
  widget_template_options: { topics: [{ label: 'Returns', icon: 'box', kind: 'link', flowId: flow, fallback: 'Ask us' }] },
  home_cards: [{ id: 'c1', type: 'contact', title: { en: 'Send it back' }, flow_id: flow }],
});

type Body = Row & {
  flows?: PublicFlowsConfig; modules: Record<string, string | null>; homeCards?: Row[];
  templateOptions?: { topics?: Row[] }; smart?: { rules: Array<{ presentation_config: Row }> };
};
async function configOf(opts: { row?: Row; flows?: Row[]; denied?: string[]; id?: string; edition?: 'iran' | 'international'; rule?: Row } = {}): Promise<Body> {
  const edition = opts.edition ?? 'iran';
  const id = opts.id ?? 'default';
  const tables = widgetScenarioTables({ edition, ai: false, smart: !!opts.rule }) as Record<string, Row[]>;
  Object.assign(tables.widget_settings[0], { widget_template_id: id, widget_template_options: {} }, COLUMNS_AT_DEFAULT, opts.row);
  tables.widget_edition_settings = [{ edition, chat_templates: { items: { [id]: { enabled: true } } } }];
  if (opts.flows) tables.widget_flows = opts.flows;
  if (opts.rule) tables.widget_smart_rules = [{ ...tables.widget_smart_rules[0], published_presentation_config: opts.rule }];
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

describe('config.flows', () => {
  it.each([...BASELINE_CASES])('is there with its module in $id, and names no step', async ({ id, edition }) => {
    const body = await configOf({ flows: [FLOW(PAUSED, 'paused'), FLOW(LIVE, 'live')], id, edition });
    expect(Object.keys(body.flows!)).toEqual(['ids', 'words', 'styleUrl']);
    expect(body.flows!.ids).toEqual([LIVE]);
    expect(body.modules.flow).toMatch(/\/widget\/runtime-flow\.(js\?v=|[0-9a-f]{8}\.js)/);
    // Core's own part for it (runtime.js corePart).
    expect(Object.keys(body.modules).filter((name) => name.startsWith('part-'))).toEqual(['part-flows']);
    expect(body.flows!.styleUrl).toMatch(/\/widget\/runtime-flow\./);
    expect(Object.values(FLOW_WORDS).map((w) => w.human)).toContain(body.flows!.words.human);
  });

  it('is not there without a live flow, without the plan, or with the chat off: the same bytes as before', async () => {
    const bare = JSON.stringify(await configOf());
    expect(bare).not.toMatch(/"flows?":/);
    for (const opts of [{ flows: [] }, { flows: [FLOW(PAUSED, 'paused'), FLOW(LIVE, 'draft')] }, { flows: [FLOW(LIVE, 'live')], denied: ['visitor_flows'] }]) {
      expect(JSON.stringify(await configOf(opts))).toBe(bare);
    }
    expect(await configOf({ flows: [FLOW(LIVE, 'live')], row: { chat_enabled: false } })).not.toHaveProperty('flows');
  });

  it('a topic and a home card carry the flow while it can be started, and are the way to the team when not', async () => {
    const on = await configOf({ flows: [FLOW(LIVE, 'live')], row: starts(LIVE) });
    expect(on.templateOptions!.topics).toEqual([{ label: 'Returns', icon: 'box', flowId: LIVE }]);
    expect(on.homeCards).toEqual([expect.objectContaining({ type: 'contact', flowId: LIVE })]);
    for (const off of [{ flows: [FLOW(LIVE, 'paused')] }, { flows: [] }]) {
      const body = await configOf({ ...off, row: starts(LIVE) });
      expect(body.templateOptions!.topics).toEqual([{ label: 'Ask us', icon: 'box' }]);
      expect(body.homeCards![0]).not.toHaveProperty('flowId');
    }
    const denied = await configOf({ flows: [FLOW(LIVE, 'live')], row: starts(LIVE), denied: ['visitor_flows'] });
    expect(JSON.stringify(denied)).not.toContain(LIVE);
  });

  it('a smart rule starts it, and opens the chat while it cannot', async () => {
    const rule = { mode: 'nudge', action: 'start_flow', flow_id: LIVE, open_in_new_tab: false, dismissible: true };
    const presented = async (flows: Row[]) => (await configOf({ flows, rule })).smart!.rules[0].presentation_config;
    expect(await presented([FLOW(LIVE, 'live')])).toMatchObject({ action: 'start_flow', flow_id: LIVE });
    const off = await presented([FLOW(LIVE, 'paused')]);
    expect(off).toMatchObject({ action: 'open_chat' });
    expect(off).not.toHaveProperty('flow_id');
    expect((await configOf({ flows: [FLOW(LIVE, 'live')], rule: { ...rule, action: 'open_chat', flow_id: undefined } })).smart!.rules[0].presentation_config).not.toHaveProperty('flow_id');
  });
});
