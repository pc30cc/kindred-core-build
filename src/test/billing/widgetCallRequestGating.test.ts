/**
 * Call Public/Queue/Callback Route Enforcement —
 * verifies visitor-facing widget create/request boundaries deny via the
 * canonical composer (deny-on-create / allow-on-cleanup-status).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state: { effective: Record<string, unknown> | null; tables: Record<string, Record<string, unknown> | null>; failing: string | null; callbacks: number } = {
  effective: null, tables: {}, failing: null, callbacks: 0,
};

vi.mock("../../../server/services/calls/entitlementComposer.js", () => ({
  loadEffectiveCallEntitlements: async () => state.effective,
}));

vi.mock("../../../server/services/calls/callbacks.js", () => ({
  createCallbackRequest: vi.fn(async () => ({
    id: "cb-1",
    created_at: new Date().toISOString(),
  })),
}));
vi.mock("../../../server/services/calls/queue.js", () => ({
  markEntryAsCallback: vi.fn(async () => undefined),
}));
vi.mock("../../../server/supabase.js", () => ({
  getServiceClient: () => ({
    from(table: string) {
      const eq: Array<[string, unknown]> = [];
      const row = () => {
        const r = state.tables[table];
        return r && eq.every(([k, v]) => r[k] === undefined || r[k] === v) ? r : null;
      };
      const b = {
        select() { return b; },
        eq(k: string, v: unknown) { eq.push([k, v]); return b; },
        in() { return b; },
        gte() { return b; },
        order() { return b; },
        limit() { return b; },
        maybeSingle: async () => (state.failing === table ? { data: null, error: new Error("unread") } : { data: row(), error: null }),
        // The month's count of callback requests.
        then: (done: (r: unknown) => unknown) => Promise.resolve({ count: state.callbacks, error: null }).then(done),
      };
      return b;
    },
  }),
}));

// The signed visitor (a callback is keyed on their session) and its session writer.
vi.mock("../../../server/services/widget/visitorIdentity.js", () => ({
  readVisitorCookie: () => ({ v: "v-1", w: "11111111-1111-1111-1111-111111111111", iat: 1, exp: 9e9 }),
}));
vi.mock("../../../server/services/widget/crossWidgetIdentity.js", () => ({
  resolveSessionNetworkContext: async () => ({}),
  ensureVisitorSessionRow: async () => "s-1",
}));

import { widgetCallbacksRouter } from "../../../server/routes/widgetCallbacks";
import { createCallbackRequest } from "../../../server/services/calls/callbacks";
import { invalidatePlatformCallCenterCache } from "../../../server/services/callCenter/settings";

type Handler = (req: Record<string, unknown>, res: MockRes, next?: () => void) => unknown;
interface MockRes { status(c: number): MockRes; json(b: unknown): MockRes }
interface Layer { route?: { path?: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } }

function findHandler(router: { stack: unknown[] }, method: string, path: string): Handler {
  const layer = (router.stack as Layer[]).find(
    (l) => l.route?.path === path && l.route.methods[method],
  );
  if (!layer) throw new Error(`route ${method} ${path} not found`);
  const stk = layer.route!.stack;
  return stk[stk.length - 1].handle;
}

function makeReqRes(workspaceId: string | undefined) {
  const req: Record<string, unknown> = {
    body: { channel: "audio" },
    serverConfig: { supabaseUrl: "http://x", supabaseServiceRoleKey: "k" },
    _widgetWorkspaceId: workspaceId,
    visitorId: "v-1",
  };
  let statusCode: number | undefined;
  let jsonBody: Record<string, unknown> | undefined;
  const res: MockRes = {
    status(c: number) { statusCode = c; return res; },
    json(b: unknown) { jsonBody = b as Record<string, unknown>; return res; },
  };
  return { req, res, get: () => ({ statusCode, jsonBody }) };
}

const fullEff = {
  voice_enabled: true, video_enabled: true,
  visitor_voice_enabled: true, visitor_video_enabled: true,
  recording_enabled: true, queue_enabled: true,
  callbacks_enabled: true, call_center_enabled: true,
  plan: {} as Record<string, unknown>, runtime: {} as Record<string, unknown>,
};

const WS = "11111111-1111-1111-1111-111111111111";
const DEPT = "22222222-2222-4222-8222-222222222222";
const platformOn = { singleton: true, call_center_enabled: true, callback_requests_enabled: true, max_callback_requests_per_month: null as number | null };
const workspaceOn = { workspace_id: WS, enabled: true, callback_enabled: true };

function reset() {
  state.effective = { ...fullEff };
  state.tables = { platform_call_center_settings: { ...platformOn }, call_center_settings: { ...workspaceOn } };
  state.failing = null;
  state.callbacks = 0;
  invalidatePlatformCallCenterCache();
  vi.mocked(createCallbackRequest).mockClear();
}

describe("widget callback request gating — deny-on-create / allow-on-status", () => {
  beforeEach(reset);

  it("POST /request: 403 plan_forbidden when callbacks_enabled=false", async () => {
    state.effective = { ...fullEff, callbacks_enabled: false };
    const handler = findHandler(widgetCallbacksRouter, "post", "/request");
    const { req, res, get } = makeReqRes("11111111-1111-1111-1111-111111111111");
    await handler(req, res, () => {});
    expect(get().statusCode).toBe(403);
    expect(get().jsonBody?.error).toBe("plan_forbidden");
    expect(get().jsonBody?.capability).toBe("call_callbacks");
    expect(get().jsonBody?.upgrade_required).toBe(true);
  });

  it("POST /request: proceeds when composer allows", async () => {
    const handler = findHandler(widgetCallbacksRouter, "post", "/request");
    const { req, res, get } = makeReqRes("11111111-1111-1111-1111-111111111111");
    await handler(req, res, () => {});
    expect(get().statusCode).toBeUndefined();
    expect((get().jsonBody?.callback as { id?: string } | undefined)?.id).toBe("cb-1");
  });

  it("GET /status: NOT gated on the composer (visitor cleanup/read remains reachable)", async () => {
    state.effective = { ...fullEff, callbacks_enabled: false };
    const handler = findHandler(widgetCallbacksRouter, "get", "/status");
    const { req, res, get } = makeReqRes("11111111-1111-1111-1111-111111111111");
    await handler(req, res, () => {});
    expect(get().statusCode).not.toBe(403);
    expect(get().jsonBody?.has_open_callback).toBe(false);
  });
});

describe("a callback asked from the chat widget keeps the call center's own switches", () => {
  beforeEach(reset);
  const ask = async (body: Record<string, unknown> = {}) => {
    const { req, res, get } = makeReqRes(WS);
    req.body = { channel: "audio", ...body };
    await findHandler(widgetCallbacksRouter, "post", "/request")(req, res, () => {});
    return get();
  };
  const refused = async (body: Record<string, unknown> = {}) => {
    const answer = await ask(body);
    expect(createCallbackRequest).not.toHaveBeenCalled();
    return [answer.statusCode, answer.jsonBody];
  };

  it.each<[string, () => void]>([
    ["the workspace switched callbacks off", () => { state.tables.call_center_settings = { ...workspaceOn, callback_enabled: false }; }],
    ["the workspace switched its call center off", () => { state.tables.call_center_settings = { ...workspaceOn, enabled: false }; }],
    ["the workspace never set a call center up", () => { state.tables.call_center_settings = null; }],
    ["the platform switched callbacks off", () => { state.tables.platform_call_center_settings = { ...platformOn, callback_requests_enabled: false }; }],
    ["the platform switched the call center off", () => { state.tables.platform_call_center_settings = { ...platformOn, call_center_enabled: false }; }],
  ])("%s: 403 feature_not_available, nothing is created", async (_why, given) => {
    given();
    expect(await refused()).toEqual([403, { error: "feature_not_available" }]);
  });

  it.each(["call_center_settings", "platform_call_center_settings"])("%s cannot be read: nothing is created", async (table) => {
    state.failing = table;
    expect(await refused()).toEqual([503, { error: "settings_unavailable" }]);
  });

  it("the platform's ceiling of callback requests in a month counts here too", async () => {
    state.tables.platform_call_center_settings = { ...platformOn, max_callback_requests_per_month: 3 };
    state.callbacks = 3;
    expect(await refused()).toEqual([429, { error: "limit_reached", kind: "callbacks" }]);
    state.callbacks = 2;
    expect((await ask()).statusCode).toBeUndefined();
  });

  it("a department must be the workspace's, switched on and taking callbacks", async () => {
    expect(await refused({ department_id: DEPT })).toEqual([404, { error: "department_not_found" }]);
    const dept = { id: DEPT, workspace_id: WS, enabled: true, cc_callback_enabled: true };
    for (const row of [{ ...dept, enabled: false }, { ...dept, cc_callback_enabled: false }]) {
      state.tables.workspace_departments = row;
      expect(await refused({ department_id: DEPT })).toEqual([400, { error: "department_channel_disabled" }]);
    }
    state.tables.workspace_departments = { ...dept, workspace_id: "33333333-3333-4333-8333-333333333333" };
    expect(await refused({ department_id: DEPT })).toEqual([404, { error: "department_not_found" }]);
    state.tables.workspace_departments = dept;
    expect((await ask({ department_id: DEPT })).statusCode).toBeUndefined();
    expect(createCallbackRequest).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ metadata: { department_id: DEPT } }));
  });
});
