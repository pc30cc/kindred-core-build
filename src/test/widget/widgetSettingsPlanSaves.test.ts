// @vitest-environment node
/**
 * What the plan lets PATCH /api/widget-settings/:ws save
 * (guardWidgetSettingsPatch, server/services/widget/entitlements.ts), on the
 * real route:
 *
 *   - Widget → Domains: `max_widget_domains` is checked only when a save adds
 *     a site. A list above the number (the plan was changed) can be shortened
 *     one site at a time and resent in another spelling, never grown.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const WS = '77777777-7777-4777-8777-777777777771';
const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  features: {} as Record<string, boolean>,
  maxDomains: 1,
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'owner-1', role: 'owner' }),
}));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({ assertPhoneVerificationSatisfied: async () => {} }));
vi.mock('../../../server/services/widget/public.js', () => ({ invalidateWorkspaceOriginCache: () => {} }));
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/cacheBus.js')>()),
  publishCacheInvalidation: () => {},
}));
vi.mock('../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<object>()),
  resolveWidgetEntitlements: async () => ({ features: state.features, maxDomains: state.maxDomains }),
}));

const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');
const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: { supabaseUrl: 'x', supabaseAnonKey: 'y', supabaseServiceRoleKey: 'z' } });
  next();
});
app.use(express.json());
app.use('/api/widget-settings', widgetSettingsRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

function patch(body: Row): Promise<{ status: number; body: Row }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const rq = http.request({
      host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: `/api/widget-settings/${WS}`, method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
    }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => { try { resolve({ status: res.statusCode || 0, body: d ? JSON.parse(d) : {} }); } catch (e) { reject(e); } });
    });
    rq.on('error', reject);
    rq.end(payload);
  });
}
const row = () => state.db.tables.widget_settings![0];
const SITES = ['a.example', 'b.example', 'c.example', 'd.example', 'e.example'];

beforeEach(() => {
  state.features = {};
  state.maxDomains = 1;
  state.db = createFakeServiceDb();
  state.db.tables.widget_settings = [{
    id: 'row-1', workspace_id: WS, allowed_domains: [...SITES], allow_subdomains: false,
    primary_color: '#112233', position: 'bottom-left', brand_name: 'Shop', widget_language: 'tr', locale: 'tr',
    chat_enabled: true, store_raw_ip: false, assignment_mode: 'manual', default_max_concurrent_chats: 5, inactivity_close_hours: null,
  }];
});

describe('allowed_domains above the plan\'s number', () => {
  it('shrinks one site at a time, down to none', async () => {
    for (let left = SITES.length - 1; left >= 0; left -= 1) {
      const list = SITES.slice(0, left);
      expect((await patch({ allowed_domains: list })).status, String(left)).toBe(200);
      expect(row().allowed_domains).toEqual(list);
    }
  });

  it('may be resent and respelled', async () => {
    expect((await patch({ allowed_domains: [...SITES], allow_subdomains: true })).status).toBe(200);
    const respelled = ['www.a.example', 'B.example', 'https://c.example', 'd.example', 'e.example'];
    expect((await patch({ allowed_domains: respelled })).status).toBe(200);
  });

  it('never takes a new site, a swapped one included', async () => {
    for (const list of [[...SITES, 'f.example'], ['a.example', 'f.example'], ['f.example', 'g.example']]) {
      const res = await patch({ allowed_domains: list });
      expect(res.status, list.join()).toBe(403);
      expect(res.body).toMatchObject({ error: 'plan_upgrade_required', denied: ['max_widget_domains'], maxWidgetDomains: 1 });
    }
    expect(row().allowed_domains).toEqual(SITES);
    // Within the number any site is fine, and -1 has no number.
    expect((await patch({ allowed_domains: ['f.example'] })).status).toBe(200);
    state.maxDomains = -1;
    expect((await patch({ allowed_domains: [...SITES, 'f.example'] })).status).toBe(200);
  });

  it('a stored list that cannot be read is no answer: 500, nothing saved', async () => {
    state.db.failing.add('widget_settings');
    expect((await patch({ allowed_domains: SITES.slice(1) })).status).toBe(500);
  });
});
