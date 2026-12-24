// @vitest-environment node
/**
 * A module gate (middleware/featureGating.ts requireModule, and the SEO
 * router's own) settles who is asking before what the workspace's plan has:
 * only a member of the workspace is told that a module is not in the plan,
 * and which plan that is. Anybody else gets the same answer whatever the
 * plan, and nothing is looked up for them. Through the real routers.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

const WS_FULL = '11111111-1111-4111-8111-111111111111'; // plan with every module
const WS_FREE = '22222222-2222-4222-8222-222222222222'; // plan without them
const MEMBERS: Record<string, string[]> = { [WS_FULL]: ['member-full'], [WS_FREE]: ['member-free'] };

const planReads: string[] = [];

function fakeClient() {
  return {
    from(table: string) {
      const eq: Record<string, unknown> = {};
      const rows = () => {
        if (table !== 'workspace_members') return [];
        return (MEMBERS[String(eq.workspace_id)] ?? []).includes(String(eq.user_id))
          ? [{ role: 'owner', suspended_at: null }]
          : [];
      };
      const q: Record<string, unknown> = {
        eq: (col: string, val: unknown) => { eq[col] = val; return q; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: rows(), error: null, count: 0 }),
      };
      for (const m of ['select', 'is', 'in', 'not', 'gte', 'lte', 'or', 'order', 'limit', 'range']) q[m] = () => q;
      return q;
    },
    rpc: async (name: string, args: { _workspace_id?: string }) => {
      if (name === 'check_module_access' || name === 'check_workspace_entitlement') {
        planReads.push(name);
        const allowed = args._workspace_id === WS_FULL;
        return { data: { allowed, plan: allowed ? 'business' : 'free', source: 'plan', reason: allowed ? 'ok' : 'plan' }, error: null };
      }
      return { data: null, error: null };
    },
  };
}

vi.mock('../../../server/lib/serviceClient.js', () => ({ serviceClientFor: () => fakeClient() }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient(), getSupabaseClient: () => null }));
vi.mock('../../../server/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'gs_session',
  validateSessionToken: async (_config: unknown, token: string | undefined) =>
    token ? { sessionId: 's', userId: token, email: `${token}@example.com` } : null,
  verifyOriginForMutation: () => true,
  renewMobileSessionIfDue: async () => {},
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({
  isGlobalAdmin: async () => false,
  logGateBypass: async () => {},
}));

const { brandRadarRouter } = await import('../../../server/routes/brandRadar.js');
const { botAnalyticsRouter } = await import('../../../server/routes/botAnalytics.js');
const { webAnalyticsRouter } = await import('../../../server/routes/webAnalytics.js');
const { seoRouter } = await import('../../../server/routes/seo.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { serverConfig?: unknown }).serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' };
  next();
});
app.use(express.json());
app.use('/api/brand-radar', brandRadarRouter);
app.use('/api/bot-analytics', botAnalyticsRouter);
app.use('/api/web-analytics', webAnalyticsRouter);
app.use('/api/seo', seoRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });
beforeEach(() => { planReads.length = 0; clearEntitlementCache(); });

async function get(user: string | null, path: string) {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    headers: user ? { authorization: `Bearer ${user}` } : {},
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

const ROUTES: Array<[string, string, string]> = [
  ['brand radar', 'brand_radar', '/api/brand-radar/:ws/topics'],
  ['bot analytics', 'bot_analytics', '/api/bot-analytics/:ws/imports'],
  ['web analytics', 'web_analytics', '/api/web-analytics/:ws/funnels'],
  ['the SEO section', 'seo', '/api/seo/:ws/gsc/properties'],
];

describe.each(ROUTES)('the module gate of %s', (_name, moduleKey, path) => {
  const at = (ws: string) => path.replace(':ws', ws);

  it('asks who is calling before it looks at the plan', async () => {
    for (const ws of [WS_FREE, WS_FULL]) {
      expect(await get(null, at(ws))).toEqual({ status: 401, body: { error: 'Not authenticated' } });
    }
    expect(planReads).toEqual([]);
  });

  it('answers a member of another workspace the same, whatever the plan', async () => {
    for (const [user, ws] of [['member-full', WS_FREE], ['member-free', WS_FULL]]) {
      expect(await get(user, at(ws))).toEqual({ status: 403, body: { error: 'Not a workspace member' } });
    }
    expect(planReads).toEqual([]);
  });

  it('tells a member that the plan has no such module', async () => {
    expect(await get('member-free', at(WS_FREE))).toEqual({
      status: 403,
      body: { error: `Module '${moduleKey}' is not enabled`, module: moduleKey, plan: 'free', upgrade_required: true },
    });
  });

  it('lets a member of a workspace with the module in', async () => {
    expect((await get('member-full', at(WS_FULL))).status).toBe(200);
  });
});
