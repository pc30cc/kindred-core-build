// @vitest-environment node
/**
 * What the plan lets PATCH /api/widget-settings/:ws save
 * (guardWidgetSettingsPatch, server/services/widget/entitlements.ts), on the
 * real route:
 *
 *   - Widget → Domains: `max_widget_domains` is checked only when a save adds
 *     a site. A list above the number (the plan was changed) can be shortened
 *     one site at a time and resent in another spelling, never grown;
 *   - Widget → Appearance: without `widget_appearance` the colour, position,
 *     name and language take only their defaults, as the template does;
 *   - Widget → Behaviour: without `widget_behavior` the tab's settings take no
 *     change, except the inactivity close, which every plan has;
 *   - a plan that could not be read is no refusal: 503, nothing saved.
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
  degraded: false,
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
  resolveWidgetEntitlements: async () => ({ features: state.features, maxDomains: state.maxDomains, degraded: state.degraded }),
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
  state.degraded = false;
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

describe('a plan without widget_appearance', () => {
  beforeEach(() => { state.features = { widget_appearance: false }; });

  it.each([
    [{ primary_color: '#FF0000' }], [{ position: 'bottom-left' }], [{ brand_name: 'Other' }], [{ widget_language: 'fa' }],
  ])('refuses %j', async (body) => {
    const before = { ...row() };
    const res = await patch(body);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'plan_upgrade_required', denied: ['widget_appearance'] });
    expect(row()).toEqual(before);
  });

  it('takes the defaults, and names the capability once', async () => {
    const res = await patch({ primary_color: null, position: 'bottom-right', brand_name: null, widget_language: 'auto' });
    expect(res.status).toBe(200);
    expect((await patch({ primary_color: '#FF0000', brand_name: 'Other' })).body.denied).toEqual(['widget_appearance']);
  });
});

describe('a plan without widget_behavior', () => {
  beforeEach(() => { state.features = { widget_behavior: false }; });

  it.each([
    [{ chat_enabled: false }], [{ kb_enabled: true }], [{ visitor_tracking_enabled: false }], [{ attachments_enabled: true }],
    [{ voice_notes_enabled: true }], [{ emoji_enabled: false }], [{ store_raw_ip: true }], [{ assignment_mode: 'auto' }],
    [{ last_agent_routing_enabled: false }], [{ last_agent_window_days: 3 }], [{ default_max_concurrent_chats: 9 }],
    [{ first_response_timeout_minutes: 5 }],
  ])('refuses %j', async (body) => {
    const res = await patch(body);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'plan_upgrade_required', denied: ['widget_behavior'] });
  });

  it('the inactivity close, the other tabs and Settings → Privacy still save', async () => {
    for (const body of [
      { inactivity_close_hours: 12 }, { enabled: false }, { primary_color: '#FF0000' }, { live_chat_enabled: false },
      { tracking_requires_consent: true }, { visitor_data_retention_days: 60 }, { smart_engagement_enabled: true },
    ]) {
      expect((await patch(body)).status, JSON.stringify(body)).toBe(200);
    }
  });
});

it('a plan with both takes every one of them', async () => {
  const res = await patch({ primary_color: '#FF0000', position: 'bottom-left', brand_name: 'Other', widget_language: 'fa', chat_enabled: false });
  expect(res.status).toBe(200);
  expect(row()).toMatchObject({ primary_color: '#FF0000', brand_name: 'Other', chat_enabled: false });
});

it('a plan that could not be read answers 503, not "not in your plan"', async () => {
  // What a failed read resolves to: everything denied, `degraded`.
  Object.assign(state, { degraded: true, maxDomains: 0, features: { widget_appearance: false, widget_behavior: false } });
  const before = { ...row() };
  for (const body of [{ primary_color: '#FF0000' }, { chat_enabled: false }, { allowed_domains: ['f.example'] }]) {
    const res = await patch(body);
    expect(res.status, JSON.stringify(body)).toBe(503);
    expect(res.body).toEqual({ error: 'entitlements_unavailable' });
  }
  expect(row()).toEqual(before);
});
