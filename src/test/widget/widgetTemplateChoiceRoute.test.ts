// @vitest-environment node
/**
 * Widget → Appearance → Widget template, server side
 * (server/routes/widgetSettings.ts):
 *
 *   GET /api/widget-settings/:workspaceId/templates — the enabled templates of
 *   the running edition's catalog with their names in `?locale=`, the stored
 *   choice, what visitors wear now, and whether the picker is offered
 *   (two or more enabled, migration 275, a plan with widget_appearance);
 *
 *   PATCH /api/widget-settings/:workspaceId — `widget_template_id` only while
 *   enabled (400 template_not_available), stored under its current id, null
 *   follows the default; `widget_template_options` validated per key; plan
 *   denial 403; 409 migration_required before 275; `.strict()` still rejects
 *   unknown keys; the cache is invalidated as for any other appearance field;
 *
 *   "book a time" (docs/visitor-widget/P2C.md §4): GET names the brand's link
 *   to the platform's own workspace only and the departments of a chat; PATCH
 *   `booking_url` takes an https page or clears it, and a topic's department
 *   that is gone or takes no chats is dropped, never blocking the save.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { VISITOR_WIDGET_PLAN } from './visitorWidgetPlan';

type Row = Record<string, unknown>;
const WS = '55555555-5555-4555-8555-555555555555';

const state = vi.hoisted(() => ({
  row: null as Row | null,
  edition: 'iran' as 'iran' | 'international',
  stored: null as unknown,
  ready: true,
  features: {} as Record<string, boolean>,
  updates: [] as Row[],
  published: [] as string[][],
  /** The update fails as PostgREST does when a column is missing (before 275). */
  columnMissing: false,
  /** Is it the platform's own workspace? null: that could not be read. */
  platform: false as boolean | null,
  bookingUrls: {} as Record<string, string>,
  bookingReady: true,
  /** The update fails as before migration 449c. */
  bookingMissing: false,
  departments: [] as Row[] | null,
  visible: [] as Row[],
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(name: string) {
      if (name === 'workspace_departments') {
        const filters: Array<[string, unknown]> = [];
        const d = {
          select: () => d,
          eq(col: string, value: unknown) { filters.push([col, value]); return d; },
          then: (ok: (v: unknown) => unknown) => Promise.resolve(state.departments
            ? { data: state.departments.filter((row) => filters.every(([col, value]) => row[col] === value)), error: null }
            : { data: null, error: { message: 'timeout' } }).then(ok),
        };
        return d;
      }
      if (name !== 'widget_settings') throw new Error(`unexpected table ${name}`);
      let patch: Row | null = null;
      const b = {
        select: () => b,
        eq: () => b,
        update(p: Row) { patch = p; return b; },
        maybeSingle: async () => ({ data: state.row ? { ...state.row } : null, error: null }),
        single: async () => {
          if (patch) {
            if (state.columnMissing && Object.keys(patch).some((k) => k.startsWith('widget_template'))) {
              return { data: null, error: { code: 'PGRST204', message: "Could not find the 'widget_template_id' column of 'widget_settings' in the schema cache" } };
            }
            if (state.bookingMissing && 'booking_url' in patch) {
              return { data: null, error: { code: 'PGRST204', message: "Could not find the 'booking_url' column of 'widget_settings' in the schema cache" } };
            }
            state.updates.push(structuredClone(patch));
            Object.assign(state.row as Row, patch);
          }
          return { data: { ...state.row }, error: null };
        },
      };
      return b;
    },
  }),
}));

vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async () => ({ userId: 'owner-1' }),
  requirePlatformAdmin: async () => null,
}));
vi.mock('../../../server/services/platformHosts.js', async (orig) => ({
  ...await orig<typeof import('../../../server/services/platformHosts.js')>(),
  isPlatformWorkspace: async () => { if (state.platform === null) throw new Error('unreadable'); return state.platform; },
}));
vi.mock('../../../server/services/calls/departments.js', async (orig) => ({
  ...await orig<object>(),
  resolveWidgetVisibleDepartments: async (_c: unknown, _ws: string, channel: string) => (channel === 'chat' ? state.visible : []),
}));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({ assertPhoneVerificationSatisfied: async () => {} }));
vi.mock('../../../server/services/phoneVerification/types.js', () => ({ PhoneVerificationError: class extends Error {} }));
vi.mock('../../../server/services/widget/public.js', () => ({ invalidateWorkspaceOriginCache: () => {} }));
vi.mock('../../../server/services/storage/urlResolver.js', () => ({
  createStorageUrlResolver: () => ({ workspace: async () => null }),
}));
vi.mock('../../../server/services/widget/entitlements.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/widget/entitlements.js')>();
  return {
    ...real,
    resolveWidgetEntitlements: async () => ({ features: { ...state.features }, maxDomains: 10 }),
    resolveWidgetCapability: async (_c: unknown, _ws: string, key: string) => state.features[key] === true,
  };
});
vi.mock('../../../server/services/widget/configSnapshot.js', async () => {
  const { resolveChatTemplateCatalog } = await import('../../../shared/chatTemplateCatalog.js');
  return {
    getChatTemplateCatalog: async () => ({
      catalog: resolveChatTemplateCatalog(state.edition, state.stored),
      edition: state.edition,
      ready: state.ready,
    }),
    getWidgetPlatformSnapshot: async () => ({ bookingUrls: state.bookingUrls, bookingReady: state.bookingReady }),
  };
});
vi.mock('../../../server/lib/cacheBus.js', async (orig) => {
  const real = await orig<typeof import('../../../server/lib/cacheBus.js')>();
  return { ...real, publishCacheInvalidation: (scopes: string[]) => { state.published.push(scopes); } };
});

const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');

const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: { supabaseUrl: 'x', supabaseAnonKey: 'y', supabaseServiceRoleKey: 'z' } });
  next();
});
app.use(express.json());
app.use('/api/widget-settings', widgetSettingsRouter);
const server = http.createServer(app).listen(0);

function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: Row }> {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(data || '{}') as Row }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}
const templates = (query = '') => call('GET', `/api/widget-settings/${WS}/templates${query}`);
const patch = (body: unknown) => call('PATCH', `/api/widget-settings/${WS}`, body);

const CATALOG = {
  default: 'default',
  items: {
    default: { enabled: true, order: 0, name: { fa: 'آشنا', en: 'Familiar' } },
    t1: { enabled: true, order: 1, name: { fa: 'فیروزه' }, options: { navStyle: 'vc' } },
    t2: { enabled: false, order: 2 },
  },
};

beforeEach(() => {
  state.row = { workspace_id: WS, primary_color: '#000000', widget_template_id: null, widget_template_options: {} };
  state.edition = 'iran';
  state.stored = CATALOG;
  state.ready = true;
  state.features = { ...VISITOR_WIDGET_PLAN };
  state.updates = [];
  state.published = [];
  state.columnMissing = false;
  state.platform = false;
  state.bookingUrls = {};
  state.bookingReady = true;
  state.bookingMissing = false;
  state.departments = [];
  state.visible = [];
});

describe('GET /:workspaceId/templates', () => {
  it('lists the enabled templates with names in the asked language, the choice and the effective template', async () => {
    state.row!.widget_template_id = 't1';
    state.row!.widget_template_options = { navMode: 'none', junk: true };
    const res = await templates('?locale=fa');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      edition: 'iran',
      ready: true,
      defaultId: 'default',
      templates: [
        { id: 'default', name: 'آشنا', isDefault: true, options: { csat: true } },
        { id: 't1', name: 'فیروزه', isDefault: false, options: { navStyle: 'vc', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: true } },
      ],
      selectedId: 't1',
      selectedOptions: { navMode: 'none' },
      selectedUnavailable: false,
      effectiveId: 't1',
      effectiveOptions: { navStyle: 'vc', navMode: 'none', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false },
      planAllowsChoice: true,
      plan: { quickTopics: true, booking: true, queuePlace: true, flows: true },
      canChoose: true,
      // Not the platform's own workspace: no ready-made examples.
      starterExamples: false,
      // The row of before migration 449c: no link can be stored yet.
      booking: { ready: false, brandUrl: null, departments: [] },
    });
    const en = await templates('?locale=en');
    expect((en.json.templates as Row[]).map((t) => t.name)).toEqual(['Familiar', null]);
    // Without a locale: the edition's dashboard language (Iran: Persian).
    expect(((await templates()).json.templates as Row[])[0].name).toBe('آشنا');
  });

  it('the ready-made examples are offered in the platform\'s own workspace only, and never on a doubt', async () => {
    for (const [platform, offered] of [[true, true], [false, false], [null, false]] as const) {
      state.platform = platform;
      expect((await templates()).json.starterExamples, String(platform)).toBe(offered);
    }
  });

  it('a disabled choice is reported and visitors get the default', async () => {
    state.row!.widget_template_id = 't2';
    const res = await templates();
    expect(res.json).toMatchObject({ selectedId: 't2', selectedUnavailable: true, effectiveId: 'default', canChoose: true });
  });

  it('one template enabled (or no catalog): no picker', async () => {
    state.stored = null;
    const res = await templates();
    expect(res.json).toMatchObject({ canChoose: false, defaultId: 'default', effectiveId: 'default' });
    expect((res.json.templates as Row[]).map((t) => t.id)).toEqual(['default']);
  });

  it('a plan without widget_appearance: no choice, the default worn', async () => {
    state.features = { widget_appearance: false };
    state.row!.widget_template_id = 't1';
    const res = await templates();
    expect(res.json).toMatchObject({ planAllowsChoice: false, canChoose: false, effectiveId: 'default', effectiveOptions: {} });
  });

  it('before migration 275 (no column, or no table): ready false, no picker', async () => {
    state.row = { workspace_id: WS, primary_color: '#000000' };
    expect((await templates()).json).toMatchObject({ ready: false, canChoose: false, selectedId: null });
    state.row = { workspace_id: WS, widget_template_id: null };
    state.ready = false;
    expect((await templates()).json).toMatchObject({ ready: false, canChoose: false });
  });
});

describe('PATCH /:workspaceId — widget_template_id / widget_template_options', () => {
  it('an enabled id is stored (normalised) and the widget cache is invalidated', async () => {
    const res = await patch({ widget_template_id: ' T1 ' });
    expect(res.status).toBe(200);
    expect(state.updates).toEqual([expect.objectContaining({ widget_template_id: 't1' })]);
    expect(state.published).toEqual([[`widget:${WS}`, `origin:${WS}`]]);
  });

  it('null follows the default', async () => {
    state.row!.widget_template_id = 't1';
    expect((await patch({ widget_template_id: null })).status).toBe(200);
    expect(state.updates[0].widget_template_id).toBeNull();
  });

  it.each(['t2', 'intl', 'nope', 'web-yar-x'])('%s (disabled, other edition, unknown) is 400 template_not_available', async (id) => {
    const res = await patch({ widget_template_id: id });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ error: 'template_not_available', issues: [{ path: 'widget_template_id' }] });
    expect(state.updates).toEqual([]);
    expect(state.published).toEqual([]);
  });

  it('a legacy id is stored under its current name', async () => {
    expect((await patch({ widget_template_id: 'web-yar' })).status).toBe(200);
    expect(state.updates[0].widget_template_id).toBe('default');
  });

  it('a malformed id is refused by the schema', async () => {
    for (const id of ['Simple Home', '-x', 'x'.repeat(33), 12]) {
      expect((await patch({ widget_template_id: id })).status).toBe(400);
    }
    expect(state.updates).toEqual([]);
  });

  it('options: cleaned (unknown keys dropped) or refused naming the key', async () => {
    const ok = await patch({ widget_template_options: { navMode: 'none', topics: [{ label: ' ارسال ', icon: 'truck' }, { label: '', icon: 'box' }], junk: 1 } });
    expect(ok.status).toBe(200);
    expect(state.updates[0].widget_template_options).toEqual({ navMode: 'none', topics: [{ label: 'ارسال', icon: 'truck' }] });
    const bad = await patch({ widget_template_options: { topics: [{ label: 'x', icon: 'rocket' }] } });
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({ error: 'invalid_template_options', issues: [{ path: 'widget_template_options.topics' }] });
    expect((await patch({ widget_template_options: ['x'] })).status).toBe(400);
    // Padding far beyond the limit is refused before the cleaning walks it
    // (the test app's body limit is 100kb; production's is 50mb).
    const padded = await patch({ widget_template_options: { askExamples: ['a' + ' '.repeat(50_000) + 'b'] } });
    expect(padded.status).toBe(400);
    expect(padded.json).toMatchObject({ error: 'invalid_template_options', issues: [{ path: 'widget_template_options.askExamples' }] });
    expect(state.updates).toHaveLength(1);
  });

  it('options: the after-chat switches and the pre-chat form are saved as booleans and a mode, refused otherwise', async () => {
    const ok = await patch({ widget_template_options: { csat: false, transcriptEmail: true, prechatMode: 'steps' } });
    expect(ok.status).toBe(200);
    expect(state.updates[0].widget_template_options).toEqual({ csat: false, transcriptEmail: true, prechatMode: 'steps' });
    for (const [key, value] of [['csat', 'false'], ['transcriptEmail', 1], ['prechatMode', 'wizard']] as const) {
      const bad = await patch({ widget_template_options: { [key]: value } });
      expect(bad.status, key).toBe(400);
      expect(bad.json).toMatchObject({ error: 'invalid_template_options', issues: [{ path: `widget_template_options.${key}` }] });
    }
    expect(state.updates).toHaveLength(1);
  });

  it('a plan without widget_appearance may not choose (403), but may clear', async () => {
    state.features = { widget_appearance: false };
    const res = await patch({ widget_template_id: 't1' });
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ error: 'plan_upgrade_required', denied: ['widget_appearance'] });
    expect((await patch({ widget_template_options: { navMode: 'none' } })).status).toBe(403);
    expect((await patch({ widget_template_id: null, widget_template_options: {} })).status).toBe(200);
  });

  it('before migration 275 the write answers 409 migration_required', async () => {
    state.columnMissing = true;
    const res = await patch({ widget_template_id: 't1' });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('migration_required');
    expect(state.published).toEqual([]);
  });

  it('with no catalog table at all (275 not applied) every template write is 409, never template_not_available', async () => {
    state.ready = false;
    state.stored = null;
    state.columnMissing = true;
    for (const body of [{ widget_template_id: 't1' }, { widget_template_id: 'default' }, { widget_template_id: null }, { widget_template_options: { navStyle: 'va' } }]) {
      const res = await patch(body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.json.code).toBe('migration_required');
    }
    expect(state.updates).toEqual([]);
    expect(state.published).toEqual([]);
    // Every other field still saves.
    expect((await patch({ primary_color: '#123456' })).status).toBe(200);
  });

  it('.strict() still rejects an unknown key next to the template fields', async () => {
    const res = await patch({ widget_template_id: 't1', widget_template_name: 'x' });
    expect(res.status).toBe(400);
    expect(state.updates).toEqual([]);
  });

  it('other fields are untouched by the template checks', async () => {
    state.stored = null;
    expect((await patch({ primary_color: '#123456' })).status).toBe(200);
    expect(state.updates).toEqual([expect.objectContaining({ primary_color: '#123456' })]);
  });
});

describe('"book a time"', () => {
  const SALES = '11111111-1111-4111-8111-111111111111';
  const booking = (departmentId?: string) => ({ label: 'Book a demo', icon: 'clock', kind: 'link', booking: true, fallback: 'Ask about a demo', ...(departmentId ? { departmentId } : {}) });
  const topics = async (list: unknown[]) => {
    const res = await patch({ widget_template_options: { topics: list } });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return ((res.json.settings as Row).widget_template_options as { topics: Row[] }).topics;
  };

  it('GET names the brand\'s link in the platform\'s own workspace only, never on a doubt, and the departments a visitor may choose', async () => {
    state.row!.booking_url = null;
    state.bookingUrls = { iran: 'https://brand.example/book', international: 'https://other.example/book' };
    state.visible = [{ id: SALES, name: 'فروش', chat: true, member_count: 2, available_count: 1 }];
    for (const [platform, brandUrl] of [[true, 'https://brand.example/book'], [false, null], [null, null]] as const) {
      state.platform = platform;
      expect((await templates()).json.booking, String(platform)).toEqual({ ready: true, brandUrl, departments: [{ id: SALES, name: 'فروش' }] });
    }
    state.bookingReady = false;
    expect((await templates()).json.booking).toMatchObject({ ready: false });
  });

  it('PATCH booking_url: an https page is stored, empty clears it, anything else is refused by its code', async () => {
    expect((await patch({ booking_url: ' https://cal.example/acme ' })).status).toBe(200);
    expect(state.updates[0].booking_url).toBe('https://cal.example/acme');
    for (const empty of ['', '   ', null]) {
      expect((await patch({ booking_url: empty })).status).toBe(200);
      expect(state.updates.at(-1)!.booking_url).toBeNull();
    }
    const saves = state.updates.length;
    for (const bad of ['http://cal.example', 'javascript:alert(1)', 'cal.example', 'https://user:pass@cal.example', 'https://localhost', `https://cal.example/${'x'.repeat(300)}`]) {
      const res = await patch({ booking_url: bad });
      expect(res.status, bad).toBe(400);
      expect(res.json, bad).toMatchObject({ error: 'Invalid input', issues: [{ path: 'booking_url', message: 'invalid_booking_url' }] });
    }
    expect((await patch({ booking_url: 5 })).status).toBe(400);
    expect(state.updates).toHaveLength(saves);
  });

  it('PATCH booking_url: refused by a plan without it, which may still clear it; 409 before 449c', async () => {
    state.features = { ...VISITOR_WIDGET_PLAN, widget_booking_page: false };
    expect(await patch({ booking_url: 'https://cal.example/acme' })).toMatchObject({ status: 403, json: { error: 'plan_upgrade_required', denied: ['widget_booking_page'] } });
    expect((await patch({ booking_url: null })).status).toBe(200);
    state.features = { ...VISITOR_WIDGET_PLAN };
    state.bookingMissing = true;
    expect(await patch({ booking_url: 'https://cal.example/acme' })).toEqual({ status: 409, json: { error: 'booking_migration_required' } });
    expect((await patch({ primary_color: '#123456' })).status).toBe(200);
  });

  it('a topic keeps a department of this workspace that takes chats, a new one included; any other is dropped', async () => {
    const row = (id: string, over: Row = {}) => ({ id, workspace_id: WS, enabled: true, chat_enabled: true, ...over });
    const [callsOnly, off, foreign, deleted] = ['2', '3', '4', '5'].map((n) => SALES.replaceAll('1', n));
    state.departments = [row(SALES), row(callsOnly, { chat_enabled: false }), row(off, { enabled: false }), row(foreign, { workspace_id: 'another' })];
    expect(await topics([booking(SALES), { label: 'Plain', icon: 'chat' }])).toEqual([booking(SALES), { label: 'Plain', icon: 'chat' }]);
    for (const id of [callsOnly, off, foreign, deleted]) expect(await topics([booking(id)]), id).toEqual([booking()]);
    expect((await patch({ widget_template_options: { topics: [booking('sales')] } })).status).toBe(400);
  });

  it('while the departments cannot be read nothing is dropped', async () => {
    state.departments = null;
    expect(await topics([booking(SALES)])).toEqual([booking(SALES)]);
  });
});
