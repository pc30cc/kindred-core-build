// @vitest-environment node
/**
 * Whether a screen may be shown in a workspace's calls (docs/visitor-widget/
 * P7.md §4.2): the Super Admin's switch, the plan and the workspace's own
 * switch, all three; what cannot be read is neither a yes nor "upgrade".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb, type Row } from '../widget/widgetConfigFakeDb';
import { COLUMNS_AT_DEFAULT } from '../widget/configBaseline';
import type { CallProvider } from '../../../server/services/calls/providers/types';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => holder.db.client.from(t), rpc: (f: string, a?: Row) => holder.db.client.rpc(f, a) }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key-share-gate';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const { screenShareGate, sharesScreens } = await import('../../../server/services/calls/screenShareGate.js');
const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
const { invalidatePlatformCallCenterCache } = await import('../../../server/services/callCenter/settings.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');

/** All three on, but for what `over` says. `plan`: what the plan's own read answers. */
async function gate(over: { platform?: boolean; workspace?: boolean | null; plan?: 'yes' | 'no' | 'unreadable'; down?: string } = {}) {
  const tables = widgetScenarioTables({ edition: 'iran', ai: false, smart: false }) as Record<string, Row[]>;
  Object.assign(tables.widget_settings[0], COLUMNS_AT_DEFAULT, { call_screen_share_enabled: over.workspace ?? true });
  if (over.workspace === null) delete tables.widget_settings[0].call_screen_share_enabled;
  tables.platform_call_center_settings = [{ singleton: true, call_center_enabled: true, screen_share_enabled: over.platform ?? true }];
  const db = createFakeDb(tables as never, {
    rpc: (fn: string, args?: Row) => {
      if (fn !== 'check_workspace_entitlement' || args?._feature !== 'call_screen_share') return allowAllRpc(fn, args);
      if (over.plan === 'unreadable') return { data: null, error: { code: '57014', message: 'timeout' } };
      return over.plan === 'no' ? { data: { allowed: false, plan: 'pro', reason: 'feature_disabled' }, error: null } : allowAllRpc(fn, args);
    },
  } as never);
  if (over.down) {
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === over.down) throw new Error('down'); return from(t); }) as never;
  }
  holder.db = db;
  __resetWidgetConfigCachesForTests();
  invalidatePlatformCallCenterCache();
  clearEntitlementCache();
  return screenShareGate(config, WS);
}

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('screenShareGate', () => {
  it('opens with all three on', async () => {
    expect(await gate()).toBeNull();
  });

  it('says which one is missing', async () => {
    expect(await gate({ platform: false })).toBe('screen_share_disabled');
    expect(await gate({ plan: 'no' })).toBe('plan_forbidden');
    expect(await gate({ workspace: false })).toBe('screen_share_disabled');
    // Before migration 466 the workspace has no switch: off.
    expect(await gate({ workspace: null })).toBe('screen_share_disabled');
  });

  it('a workspace that kept its switch on without the plan is told of the plan', async () => {
    expect(await gate({ plan: 'no', workspace: true })).toBe('plan_forbidden');
  });

  it('what cannot be read is neither a yes nor a no', async () => {
    expect(await gate({ plan: 'unreadable' })).toBe('entitlements_unavailable');
    expect(await gate({ down: 'platform_call_center_settings' })).toBe('entitlements_unavailable');
    expect(await gate({ down: 'widget_settings' })).toBe('entitlements_unavailable');
  });
});

describe('sharesScreens', () => {
  const provider = (over: Partial<CallProvider>) => ({ supportsScreenShare: () => true, setScreenShareGrant: async () => true, listRoomParticipants: async () => [], ...over }) as unknown as CallProvider;
  it('needs a media server that can give the right, take it back and say who is there', () => {
    expect(sharesScreens(provider({}))).toBe(true);
    expect(sharesScreens(provider({ supportsScreenShare: () => false }))).toBe(false);
    expect(sharesScreens(provider({ setScreenShareGrant: undefined }))).toBe(false);
    expect(sharesScreens(provider({ listRoomParticipants: undefined }))).toBe(false);
    expect(sharesScreens(null)).toBe(false);
  });
});
