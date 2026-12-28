// @vitest-environment node
/**
 * Super Admin → Widget settings → the brand's booking link:
 * GET / PUT /api/admin/widget-booking (server/routes/adminWidgetBooking.ts),
 * the running edition's page for "book a time"
 * (widget_edition_settings.booking_url, migration 461c).
 *
 *   - only a platform admin; 503 while the edition is unknown; 409 before 461c;
 *   - an https page or none; audited with the old and the new one, published
 *     as `platform` after the write;
 *   - the edition's row is shared with the template catalog and the visitor
 *     languages: no save of one ever touches the two others, in any order.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  edition: 'iran' as 'iran' | 'international' | null,
  rows: {} as Record<string, Record<string, unknown>>,
  audit: [] as Array<Record<string, unknown>>,
  published: [] as Array<{ scopes: string[]; stored: unknown }>,
  missing: false,
  writeError: null as { message: string } | null,
}));
const MISSING = { code: '42703', message: 'column widget_edition_settings.booking_url does not exist' };

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
      if (table === 'widget_settings') {
        const none = { eq: () => none, is: () => none, then: (ok: (v: unknown) => unknown) => Promise.resolve({ count: 0, error: null }).then(ok) };
        return { select: () => none };
      }
      if (table !== 'widget_edition_settings') return { insert: async (row: Row) => { state.audit.push(structuredClone(row)); return { data: null, error: null }; } };
      let edition = '';
      const b = {
        select: () => b,
        eq: (_col: string, value: string) => { edition = value; return b; },
        maybeSingle: async () => (state.missing ? { data: null, error: MISSING } : { data: state.rows[edition] ?? null, error: null }),
        upsert: (row: Row) => ({
          select: () => ({
            single: async () => {
              if (state.missing || state.writeError) return { data: null, error: state.writeError ?? MISSING };
              // As ON CONFLICT DO UPDATE: the columns of the statement only.
              state.rows[String(row.edition)] = { ...state.rows[String(row.edition)], ...structuredClone(row) };
              return { data: state.rows[String(row.edition)], error: null };
            },
          }),
        }),
      };
      return b;
    },
  }),
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async (_c: unknown, userId: string) => userId === 'admin-1' }));
vi.mock('../../../server/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'gs_session',
  validateSessionToken: async (_c: unknown, token: string | undefined) => (token ? { sessionId: 's', userId: token, email: 'x@example.com' } : null),
  verifyOriginForMutation: () => true,
}));
vi.mock('../../../server/services/platformRegion.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/platformRegion.js')>();
  return {
    ...real,
    getPlatformEdition: async () => { if (!state.edition) throw new real.EditionUnavailableError(); return state.edition; },
    getPlatformAllowedLocales: async () => ['fa'],
  };
});
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({
  ...(await orig<object>()),
  publishCacheInvalidation: (scopes: string[]) => { state.published.push({ scopes, stored: state.rows[state.edition ?? '']?.booking_url }); },
}));

const { adminWidgetBookingRouter } = await import('../../../server/routes/adminWidgetBooking.js');
const { adminWidgetCatalogRouter } = await import('../../../server/routes/adminWidgetCatalog.js');
const { adminVisitorLanguagesRouter } = await import('../../../server/routes/adminVisitorLanguages.js');
const app = express();
app.use(cookieParser());
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/booking', adminWidgetBookingRouter);
app.use('/catalog', adminWidgetCatalogRouter);
app.use('/languages', adminVisitorLanguagesRouter);
const server = app.listen(0);
afterAll(() => { server.close(); });

const get = (who: string | null = 'admin-1') => request(server).get('/booking').set('Cookie', who ? `gs_session=${who}` : '');
const put = (body: unknown, who: string | null = 'admin-1', path = '/booking') => request(server).put(path).set('Cookie', who ? `gs_session=${who}` : '').send(body as object);
const LINK = 'https://cal.example/brand';

beforeEach(() => {
  Object.assign(state, { edition: 'iran', rows: {}, audit: [], published: [], missing: false, writeError: null });
});

describe('the brand\'s booking link', () => {
  it('an anonymous request is a 401, a member a 403, and neither writes', async () => {
    expect((await get(null)).status).toBe(401);
    expect((await get('member-1')).status).toBe(403);
    expect((await put({ bookingUrl: LINK }, null)).status).toBe(401);
    expect((await put({ bookingUrl: LINK }, 'member-1')).status).toBe(403);
    expect(state.rows).toEqual({});
  });

  it('is the running edition\'s own, and none until somebody writes one', async () => {
    state.rows = { international: { edition: 'international', booking_url: LINK, updated_at: '2026-12-25T00:00:00Z' } };
    expect((await get()).body).toEqual({ edition: 'iran', ready: true, bookingUrl: null, updatedAt: null });
    state.edition = 'international';
    expect((await get()).body).toEqual({ edition: 'international', ready: true, bookingUrl: LINK, updatedAt: '2026-12-25T00:00:00Z' });
  });

  it('is stored, published after the write and audited with what it was; empty clears it', async () => {
    const saved = await put({ bookingUrl: ` ${LINK} ` });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ edition: 'iran', ready: true, bookingUrl: LINK });
    expect(state.rows.iran).toMatchObject({ booking_url: LINK, updated_by: 'admin-1' });
    expect(state.published).toEqual([{ scopes: ['platform'], stored: LINK }]);
    for (const empty of ['', null]) {
      expect((await put({ bookingUrl: empty })).body.bookingUrl).toBeNull();
      expect(state.rows.iran.booking_url).toBeNull();
    }
    expect(state.audit[1]).toEqual({
      workspace_id: null, user_id: 'admin-1', action: 'admin.widget_booking.changed', entity_type: 'widget_booking', entity_id: null,
      old_value: { edition: 'iran', booking_url: LINK }, new_value: { edition: 'iran', booking_url: null },
    });
  });

  it.each([
    [{ bookingUrl: 'http://cal.example' }, 'invalid_booking_url'],
    [{ bookingUrl: 'javascript:alert(1)' }, 'invalid_booking_url'],
    [{ bookingUrl: 'https://user:secret@cal.example' }, 'invalid_booking_url'],
    [{ bookingUrl: 'book here' }, 'invalid_booking_url'],
    [{ bookingUrl: 7 }, 'Invalid input'],
    [{}, 'Invalid input'],
    [{ bookingUrl: LINK, edition: 'international' }, 'Invalid input'],
  ])('refuses %j', async (body, error) => {
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
    expect(state.rows).toEqual({});
    expect(state.published).toEqual([]);
  });

  it('503 while the edition is unknown, 409 before 461c, 500 for a failed write: nothing published', async () => {
    state.edition = null;
    expect((await get()).status).toBe(503);
    expect((await put({ bookingUrl: LINK })).status).toBe(503);
    state.edition = 'iran';
    state.missing = true;
    expect((await get()).body).toMatchObject({ ready: false, bookingUrl: null });
    expect(await put({ bookingUrl: LINK })).toMatchObject({ status: 409, body: { error: 'booking_migration_required' } });
    state.missing = false;
    state.writeError = { message: 'connection lost' };
    expect((await put({ bookingUrl: LINK })).status).toBe(500);
    expect(state.published).toEqual([]);
    expect(state.audit).toEqual([]);
  });
});

describe('three saves on one row', () => {
  const saves = {
    booking: () => put({ bookingUrl: LINK }),
    languages: () => put({ enabled: ['fa'], preview: ['en'], fallback: 'fa' }, 'admin-1', '/languages'),
    catalog: () => put({ defaultId: 't1', templates: [{ id: 't1', enabled: true }] }, 'admin-1', '/catalog'),
  };
  type Save = keyof typeof saves;
  it.each([
    ['booking', 'languages', 'catalog'], ['languages', 'catalog', 'booking'], ['catalog', 'booking', 'languages'],
    ['booking', 'catalog', 'languages'], ['languages', 'booking', 'catalog'], ['catalog', 'languages', 'booking'],
  ] as Save[][])('%s, %s, %s: each keeps what the others stored', async (...order) => {
    for (const name of order) {
      const res = await saves[name]();
      expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(200);
    }
    expect(state.rows.iran).toMatchObject({
      booking_url: LINK,
      visitor_languages: { enabled: ['fa'], preview: ['en'], fallback: 'fa' },
      chat_templates: { default: 't1', items: { t1: { enabled: true } } },
    });
  });
});
