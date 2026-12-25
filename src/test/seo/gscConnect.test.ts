// @vitest-environment node
/**
 * Connecting Search Console: a consent belongs to the member who started it,
 * in the workspace it was started for. Google's redirect lands on one fixed
 * address where nobody is signed in, so the callback connects nothing: it
 * sends the browser back to that workspace's page with the code, and the page
 * finishes with the member's own session. A failure goes back to the same
 * page with a reason the page has a text for.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { makeFakeSupabase, type FakeTables } from './testUtils/fakeSupabase.js';

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
let signedIn: { userId: string; manages: string[] } | null;
let moduleOn: boolean;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb, getSupabaseClient: () => null }));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  enforceModule: async () => true,
  requireModule: () => (_req: unknown, res: { status(n: number): { json(b: unknown): void } }, next: () => void) => {
    if (moduleOn) next(); else res.status(403).json({ error: 'module', upgrade_required: true });
  },
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async (_req: unknown, res: { status(n: number): { json(b: unknown): void } }, workspaceId: string) => {
    if (!signedIn) { res.status(401).json({ error: 'unauthorized' }); return null; }
    if (!signedIn.manages.includes(workspaceId)) { res.status(403).json({ error: 'forbidden' }); return null; }
    return { userId: signedIn.userId, isAdmin: false, role: 'owner' };
  },
}));

process.env.GOOGLE_OAUTH_CLIENT_ID = 'client';
process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'secret';
process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://api.example.test/api/seo/gsc/oauth/callback';

const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_WS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PAGE = 'https://app.example.test/shop/seo/gsc-insights/overview';

const { seoRouter } = await import('../../../server/routes/seo.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: { pluginSecretsMasterKey: Buffer.alloc(32, 7).toString('base64'), corsOrigins: [] } });
  next();
});
app.use('/api/seo', seoRouter);

/** Codes handed to Google's token endpoint. */
let exchanged: string[];

beforeEach(() => {
  tables = {
    workspaces: [{ id: WS, slug: 'shop' }, { id: OTHER_WS, slug: 'other' }],
    platform_domains: [{ app_base_url: 'https://app.example.test' }],
    seo_gsc_oauth_states: [],
    seo_gsc_connections: [],
  };
  fakeSb = makeFakeSupabase(tables);
  signedIn = { userId: 'member', manages: [WS, OTHER_WS] };
  moduleOn = true;
  exchanged = [];
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', async (url: string, init?: { body?: unknown }) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      exchanged.push(new URLSearchParams(String(init?.body)).get('code') ?? '');
      return new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'https://www.googleapis.com/auth/webmasters.readonly' }));
    }
    return new Response(JSON.stringify({ email: 'google@example.test' }));
  });
});

/** Starts a connect as the signed-in member and returns its state. */
async function start(): Promise<string> {
  const res = await request(app).post(`/api/seo/${WS}/gsc/oauth/start`).send({});
  expect(res.status).toBe(200);
  return new URL(res.body.url).searchParams.get('state')!;
}
const callback = (params: Record<string, string>) => request(app).get('/api/seo/gsc/oauth/callback').query(params);
const complete = (state: string, ws = WS) => request(app).post(`/api/seo/${ws}/gsc/oauth/complete`).send({ state, code: 'the-code' });
const connections = () => tables.seo_gsc_connections.map((c) => [c.workspace_id, c.connected_by, c.google_account_email]);

describe('the way back from Google', () => {
  it('connects nothing by itself: the code goes back to the page of the workspace', async () => {
    const state = await start();
    const res = await callback({ state, code: 'the-code' });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.location);
    expect(`${to.origin}${to.pathname}`).toBe(PAGE);
    expect(Object.fromEntries(to.searchParams)).toEqual({ gsc_oauth: '1', state, code: 'the-code' });
    expect(exchanged).toEqual([]);
    expect(connections()).toEqual([]);
  });

  it('a refused consent goes back to the same workspace with its reason', async () => {
    const state = await start();
    expect((await callback({ state, error: 'access_denied' })).headers.location).toBe(`${PAGE}?gsc=error&reason=gsc_access_denied`);
    expect((await callback({ state, error: 'org_internal' })).headers.location).toBe(`${PAGE}?gsc=error&reason=gsc_auth_failed`);
  });

  it('an expired sign-in too; an unknown one goes to the member\'s first workspace', async () => {
    const state = await start();
    tables.seo_gsc_oauth_states[0].expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await callback({ state, code: 'c' })).headers.location).toBe(`${PAGE}?gsc=error&reason=gsc_invalid_state`);
    expect((await callback({ state: 'unknown', code: 'c' })).headers.location)
      .toBe('https://app.example.test/app/seo/gsc-insights/overview?gsc=error&reason=gsc_invalid_state');
  });
});

describe('finishing the connect from the page', () => {
  it('the member who started it connects the workspace, once', async () => {
    const state = await start();
    expect((await complete(state)).body).toEqual({ ok: true });
    expect(connections()).toEqual([[WS, 'member', 'google@example.test']]);
    const again = await complete(state);
    expect([again.status, again.body.error]).toEqual([401, 'gsc_invalid_state']);
    expect(exchanged).toEqual(['the-code']);
  });

  it('another member of the workspace cannot, and the state stays with its starter', async () => {
    const state = await start();
    signedIn = { userId: 'someone-else', manages: [WS] };
    expect((await complete(state)).body.error).toBe('gsc_invalid_state');
    expect(exchanged).toEqual([]);
    signedIn = { userId: 'member', manages: [WS] };
    expect((await complete(state)).status).toBe(200);
  });

  it('nor in another workspace, without a session, without the plan or after losing the role', async () => {
    const state = await start();
    expect((await complete(state, OTHER_WS)).body.error).toBe('gsc_invalid_state');
    signedIn = null;
    expect((await complete(state)).status).toBe(401);
    signedIn = { userId: 'member', manages: [] };
    expect((await complete(state)).status).toBe(403);
    signedIn = { userId: 'member', manages: [WS] };
    moduleOn = false;
    expect((await complete(state)).status).toBe(403);
    expect(exchanged).toEqual([]);
    expect(connections()).toEqual([]);
  });
});

it('an answer names the fault in its own words; the vendor\'s stay in the log', async () => {
  const state = await start();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'invalid_client', error_description: 'vendor words' }), { status: 401 }));
  const res = await request(app).post(`/api/seo/${WS}/gsc/oauth/complete`).send({ state, code: 'code' });
  expect(res.body).toMatchObject({ error: 'gsc_auth_failed', message: expect.any(String) });
  expect(res.text).not.toMatch(/googleapis|vendor words|detail/);
  expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('vendor words');
});
