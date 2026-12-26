/**
 * GET /config and GET /availability while the team cannot be read
 * (docs/visitor-widget/P2C.md §3.4): the database client answers a failed read
 * with an error instead of throwing, and the widget then says neither online
 * nor away, with a green dot on nobody. A team that was read never carries
 * the mark.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => holder.db.client.from(t),
    rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
  }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-unread';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');
const request = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;

/** One owner, manually away. */
async function answers(failing: string[]) {
  const tables = widgetScenarioTables({ edition: 'international', ai: false, smart: false, locale: 'en' }) as Record<string, Row[]>;
  const owner: Row = { ...tables.workspace_members[0], role: 'owner' };
  tables.workspace_members = [owner];
  tables.widget_settings = [{ ...tables.widget_settings[0], business_hours: { enabled: false } }];
  tables.user_availability_prefs = [{ user_id: owner.user_id, workspace_id: null, force_offline: false, available_when_using_app: true, manual_away: true, schedule_enabled: false, timezone: 'UTC', weekly_schedule: {} }];
  holder.db = createFakeDb(tables, { rpc: allowAllRpc, failingTables: new Set(failing) });
  snapshots.__resetWidgetConfigCachesForTests();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
  const body = (await snapshots.resolveWidgetConfigBody(config, request, WS, { edition: 'international', quotaFull: null })).body as Record<string, unknown>;
  const snap = await snapshots.getWorkspaceWidgetSnapshot(config, WS);
  return {
    config: body.availability as Record<string, unknown>,
    team: (body.teamMembers as Array<{ online: boolean }> | undefined) ?? [],
    asked: await snapshots.bootstrapAvailability(config, WS, snap, 'en', new Date(), null) as Record<string, unknown>,
  };
}

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the team, manually away', () => {
  it('read: away, and known', async () => {
    const { config: said, asked, team } = await answers([]);
    for (const answer of [said, asked]) {
      expect(answer).toMatchObject({ state: 'offline', reason: 'no_operators_online' });
      expect(answer).not.toHaveProperty('unknown');
    }
    expect(team.map((m) => m.online)).toEqual([false]);
  });

  it.each(['workspace_members', 'user_availability_prefs'])('%s not read: nobody knows, in both answers, and no green dot', async (table) => {
    const { config: said, asked, team } = await answers([table]);
    // Chats go on as before (fails open).
    for (const answer of [said, asked]) expect(answer).toMatchObject({ state: 'online', unknown: true });
    expect(team.some((m) => m.online)).toBe(false);
  });
});
