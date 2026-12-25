// @vitest-environment node
/**
 * Super Admin → Widget settings → Visitor languages:
 * GET / PUT /api/admin/visitor-languages (server/routes/adminVisitorLanguages.ts),
 * the running edition's list (widget_edition_settings.visitor_languages,
 * migration 449).
 *
 *   - only a platform admin (401 anonymous, 403 a member), nothing written;
 *   - only the running edition's row; 503 while the edition is unknown;
 *   - a save is read strictly, stored with who saved it, audited with the old
 *     and the new list, and publishes `platform` after the write;
 *   - a language this build has no files for cannot be added, and one already
 *     in the list never blocks a save;
 *   - before 449: GET answers ready: false, PUT 409.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

type Row = Record<string, unknown>;
const MISSING = { code: '42703', message: 'column widget_edition_settings.visitor_languages does not exist' };
const state = vi.hoisted(() => ({
  edition: 'iran' as 'iran' | 'international' | null,
  region: ['fa'] as string[],
  rows: {} as Record<string, Record<string, unknown>>,
  audit: [] as Array<Record<string, unknown>>,
  published: [] as Array<{ scopes: string[]; stored: unknown }>,
  missing: false,
  writeError: null as { message: string } | null,
  shipped: new Set<string>(),
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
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
    getPlatformAllowedLocales: async () => state.region,
  };
});
vi.mock('../../../server/services/widget/manifest.js', async (orig) => ({
  ...(await orig<object>()),
  visitorLanguageAssets: (id: string) => (state.shipped.has(id) ? { runtime: 'r.js', pack: 'p.js' } : { runtime: null, pack: null }),
}));
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({
  ...(await orig<object>()),
  publishCacheInvalidation: (scopes: string[]) => { state.published.push({ scopes, stored: structuredClone(state.rows[state.edition ?? '']?.visitor_languages) }); },
}));

const { adminVisitorLanguagesRouter } = await import('../../../server/routes/adminVisitorLanguages.js');
const app = express();
app.use(cookieParser());
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/admin/visitor-languages', adminVisitorLanguagesRouter);
const server = app.listen(0);
afterAll(() => { server.close(); });

const PATH = '/api/admin/visitor-languages';
const get = (who: string | null = 'admin-1') => request(server).get(PATH).set('Cookie', who ? `gs_session=${who}` : '');
const put = (body: unknown, who: string | null = 'admin-1') => request(server).put(PATH).set('Cookie', who ? `gs_session=${who}` : '').send(body as object);

beforeEach(() => {
  state.edition = 'iran';
  state.region = ['fa'];
  state.rows = {};
  state.audit = [];
  state.published = [];
  state.missing = false;
  state.writeError = null;
  state.shipped = new Set(['de', 'ar', 'pt-BR']);
});

describe('who may', () => {
  it('an anonymous request is a 401, a member a 403, and neither writes', async () => {
    expect((await get(null)).status).toBe(401);
    expect((await get('member-1')).status).toBe(403);
    expect((await put({ enabled: ['de'], fallback: null }, null)).status).toBe(401);
    expect((await put({ enabled: ['de'], fallback: null }, 'member-1')).status).toBe(403);
    expect(state.rows).toEqual({});
    expect(state.published).toEqual([]);
  });
});

describe('GET', () => {
  it('an edition nobody set up: an empty list, every language with what this build knows of it', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({ edition: 'iran', ready: true, enabled: [], fallback: null, regionLanguages: ['fa'], updatedAt: null });
    expect(body.languages).toHaveLength(20);
    const of = (id: string) => (body.languages as Row[]).find((l) => l.id === id);
    expect(of('fa')).toEqual({ id: 'fa', name: 'فارسی', english: 'Persian', dir: 'rtl', builtIn: true, shipped: true, review: null });
    expect(of('de')).toMatchObject({ builtIn: false, shipped: true, review: 'machine' });
    expect(of('fr')).toMatchObject({ builtIn: false, shipped: false });
  });

  it('only the running edition\'s list', async () => {
    state.rows = { international: { edition: 'international', visitor_languages: { enabled: ['en', 'de'], fallback: 'en' }, updated_at: '2026-12-25T00:00:00Z' } };
    expect((await get()).body.enabled).toEqual([]);
    state.edition = 'international';
    state.region = ['en', 'tr'];
    expect((await get()).body).toMatchObject({ enabled: ['en', 'de'], fallback: 'en', regionLanguages: ['en', 'tr'], updatedAt: '2026-12-25T00:00:00Z' });
  });

  it('503 while the edition is unknown; ready: false before migration 449', async () => {
    state.edition = null;
    expect((await get()).status).toBe(503);
    state.edition = 'iran';
    state.missing = true;
    expect((await get()).body).toMatchObject({ ready: false, enabled: [] });
  });
});

describe('PUT', () => {
  it('stores the list in the order sent, by exact ids, beside the template catalog; audits and publishes after the write', async () => {
    state.rows = { iran: { edition: 'iran', chat_templates: { default: 't1' }, visitor_languages: { enabled: ['fa'], fallback: null } } };
    const { status, body } = await put({ enabled: ['fa', 'PT-br', 'de'], fallback: 'fa' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ready: true, enabled: ['fa', 'pt-BR', 'de'], fallback: 'fa' });
    expect(state.rows.iran).toMatchObject({ chat_templates: { default: 't1' }, visitor_languages: { enabled: ['fa', 'pt-BR', 'de'], fallback: 'fa' }, updated_by: 'admin-1' });
    expect(state.published).toEqual([{ scopes: ['platform'], stored: { enabled: ['fa', 'pt-BR', 'de'], fallback: 'fa' } }]);
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({
      action: 'admin.visitor_languages.changed', user_id: 'admin-1', workspace_id: null,
      old_value: { edition: 'iran', visitor_languages: { enabled: ['fa'], fallback: null } },
      new_value: { edition: 'iran', visitor_languages: { enabled: ['fa', 'pt-BR', 'de'], fallback: 'fa' } },
    });
  });

  it('an empty list turns it off again', async () => {
    state.rows = { iran: { edition: 'iran', visitor_languages: { enabled: ['de'], fallback: 'de' } } };
    expect((await put({ enabled: [], fallback: null })).body).toMatchObject({ enabled: [], fallback: null });
    expect(state.rows.iran.visitor_languages).toEqual({ enabled: [], fallback: null });
  });

  it.each([
    [{ enabled: ['de'] }, 'Invalid input'],
    [{ enabled: 'de', fallback: null }, 'Invalid input'],
    [{ enabled: ['de'], fallback: null, edition: 'international' }, 'Invalid input'],
    [{ enabled: ['de', 'klingon'], fallback: null }, 'visitor_language_unknown'],
    [{ enabled: ['de'], fallback: 'xx' }, 'visitor_language_unknown'],
    [{ enabled: ['de'], fallback: 'fa' }, 'visitor_language_fallback_not_enabled'],
  ])('refuses %j', async (body, error) => {
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
    expect(state.rows).toEqual({});
    expect(state.published).toEqual([]);
    expect(state.audit).toEqual([]);
  });

  it('a language without files cannot be added; one in the list already blocks nothing', async () => {
    expect(await put({ enabled: ['fa', 'fr'], fallback: null })).toMatchObject({ status: 409, body: { error: 'visitor_language_not_shipped', id: 'fr' } });
    state.rows = { iran: { edition: 'iran', visitor_languages: { enabled: ['fa', 'fr'], fallback: null } } };
    expect((await put({ enabled: ['fr', 'fa', 'de'], fallback: null })).status).toBe(200);
  });

  it('503 while the edition is unknown, 409 before migration 449, 500 for a failed write: nothing published', async () => {
    state.edition = null;
    expect((await put({ enabled: ['de'], fallback: null })).status).toBe(503);
    state.edition = 'iran';
    state.missing = true;
    expect(await put({ enabled: ['de'], fallback: null })).toMatchObject({ status: 409, body: { error: 'visitor_languages_migration_required' } });
    state.missing = false;
    state.writeError = { message: 'connection lost' };
    expect((await put({ enabled: ['de'], fallback: null })).status).toBe(500);
    expect(state.published).toEqual([]);
    expect(state.audit).toEqual([]);
  });
});
