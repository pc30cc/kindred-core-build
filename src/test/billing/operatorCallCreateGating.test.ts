/**
 * Operator Call Route Split + Selective Gating —
 * Verifies POST /api/calls/create denies on the new-action boundary
 * via the canonical composer, branch-by-branch by call_type, while
 * cleanup/lifecycle branches (hangup) in the same router remain
 * unaffected by the composer (deny-on-create / allow-cleanup).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

/** Minimal stand-ins for the Express objects the handler touches. */
interface MockReq {
  body: unknown;
  params: Record<string, string>;
  query: Record<string, string>;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  serverConfig: { supabaseUrl: string; supabaseServiceRoleKey: string };
}
type MockJsonBody = Record<string, unknown> & {
  error?: unknown;
  capability?: unknown;
  invitation?: { id?: unknown } | null;
};
interface MockRes {
  status(code: number): MockRes;
  json(body: MockJsonBody): MockRes;
}
type Handler = (req: MockReq, res: MockRes, next: () => void) => Promise<unknown> | unknown;
interface RouteLayer {
  route?: {
    path?: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: Handler }>;
  };
}

interface Chain {
  _row: Record<string, unknown>;
  select(): Chain;
  eq(): Chain;
  in(): Chain;
  or(): Promise<{ data: unknown[]; error: null }>;
  maybeSingle(): Promise<{ data: Record<string, unknown>; error: null }>;
  single(): Promise<{ data: Record<string, unknown>; error: null }>;
  insert(row: unknown): Chain;
  update(): Chain;
}

const state: { effective: Record<string, unknown> | null } = { effective: null };
const ceilings = vi.hoisted(() => ({
  concurrency: { allowed: true, limit: -1 } as Record<string, unknown>,
  minutes: { allowed: true, limit: -1 } as Record<string, unknown>,
}));

vi.mock("../../../server/services/calls/entitlementComposer.js", () => ({
  loadEffectiveCallEntitlements: async () => state.effective,
}));

// Phase: max_concurrent_calls — Dual-Knob Activation.
// The operator /create route now also calls the plan-level
// concurrency ceiling helper. These tests target the composer gate,
// not the concurrency gate, so we stub the helper to always allow.
vi.mock("../../../server/services/calls/concurrencyLimit.js", () => ({
  checkPlanConcurrencyCeiling: async () => ceilings.concurrency,
  planConcurrencyDenialBody: (d: { reason?: string }) => ({ error: d.reason, capability: "max_concurrent_calls" }),
}));

// Phase: max_call_minutes_per_month — Final Activation.
// The operator /create route also enforces the monthly minutes ceiling.
// That gate has its own dedicated suite (maxCallMinutesPerMonth.test.ts);
// here we stub it to allow so the composer gate is what is under test.
vi.mock("../../../server/services/calls/monthlyMinutesLimit.js", () => ({
  checkPlanMonthlyMinutesCeiling: async () => ceilings.minutes,
  planMinutesDenialBody: (d: { reason?: string }) => ({ error: d.reason, capability: "max_call_minutes_per_month" }),
}));

const insertedRows: unknown[] = [];
const sbMock = {
  auth: { getUser: async () => ({ data: { user: { id: "u-1" } }, error: null }) },
  rpc: async (name: string) => {
    if (name === "is_workspace_member") return { data: true, error: null };
    // The member operates calls (calls.ts asks the role since calls-3).
    if (name === "get_workspace_role") return { data: "agent", error: null };
    return { data: null, error: null };
  },
  from(_t: string) {
    const chain: Chain = {
      _row: {
        id: "call-1",
        workspace_id: "11111111-1111-1111-1111-111111111111",
        // The member's own row, read from workspace_members.
        role: "agent",
        provider: "livekit",
        provider_room_id: "room-1",
        call_type: "audio",
        state: "ringing",
        context_type: "conversation",
        context_id: null,
        recording_enabled: false,
      },
      select() { return chain; },
      eq() { return chain; },
      in() { return chain; },
      // role_permissions: this workspace set nothing.
      or: async () => ({ data: [], error: null }),
      maybeSingle: async () => ({ data: chain._row, error: null }),
      single: async () => ({ data: { ...chain._row, id: "call-new" }, error: null }),
      insert(row: unknown) { insertedRows.push(row); return chain; },
      update() { return chain; },
    };
    return chain;
  },
};
vi.mock("../../../server/supabase.js", () => ({ getServiceClient: () => sbMock }));

vi.mock("../../../server/services/auth/sessions.js", () => ({
  SESSION_COOKIE_NAME: "gs_session",
  validateSessionToken: async (_config: unknown, token: string | undefined) => {
    if (!token) return null;
    return { sessionId: "test-session", userId: "u-1", email: "test@example.com" };
  },
  verifyOriginForMutation: () => true,
}));

vi.mock("../../../server/services/calls/controlPlane.js", () => ({
  loadCallControlPlane: async () => ({
    enabled: true,
    recording_default_enabled: false,
    recording_default_type: "composite",
    max_participants: 4,
  }),
  loadWorkspaceCallOverrides: async () => ({
    allow_voice: true, allow_video: true, allow_recording: true,
  }),
}));

const resolveProviderMock = vi.fn(async (..._args: unknown[]) => ({
  id: "livekit",
  provider: {
    createRoom: async () => ({ providerRoomId: "room-x" }),
  },
}));
vi.mock("../../../server/services/calls/providerResolver.js", () => ({
  resolveEffectiveCallProvider: (...a: unknown[]) => resolveProviderMock(...a),
  resolveCallProvider: () => ({ supportsRecording: () => true }),
  resolveCallProviderOrder: vi.fn(),
}));

const metrics = vi.hoisted(() => [] as string[]);
vi.mock("../../../server/services/calls/metrics.js", () => ({
  emitCallMetric: (_c: unknown, m: { metric: string }) => { metrics.push(m.metric); },
}));
vi.mock("../../../server/services/calls/availability.js", () => ({
  markInCall: async () => {}, clearInCallOf: async () => {},
}));
vi.mock("../../../server/services/calls/endSession.js", () => ({
  endCallSession: async () => ({ ok: true }),
}));
vi.mock("../../../server/services/realtime/publish.js", () => ({
  publishConversationEvent: async () => {},
}));

import { callsRouter } from "../../../server/routes/calls";

function findHandler(method: string, path: string) {
  const layer = (callsRouter.stack as unknown as RouteLayer[]).find(
    (l) => l.route?.path === path && l.route.methods[method],
  );
  if (!layer) throw new Error(`route ${method} ${path} not found`);
  const stk = layer.route!.stack;
  return stk[stk.length - 1].handle;
}

function makeReqRes(body: unknown) {
  const req: MockReq = {
    params: { id: "call-1" },
    query: {},
    body,
    headers: { authorization: "Bearer t" },
    cookies: { gs_session: "t" },
    serverConfig: { supabaseUrl: "http://x", supabaseServiceRoleKey: "k" },
  };
  let statusCode: number | undefined;
  let jsonBody: MockJsonBody | undefined;
  const res: MockRes = {
    status(c: number) { statusCode = c; return res; },
    json(b: MockJsonBody) { jsonBody = b; return res; },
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
const baseBody = {
  workspace_id: WS,
  context_type: "conversation",
  context_id: "33333333-3333-3333-3333-333333333333",
};

describe("operator call /create gating — deny-on-create / allow-cleanup", () => {
  beforeEach(() => {
    state.effective = { ...fullEff };
    ceilings.concurrency = { allowed: true, limit: -1 };
    ceilings.minutes = { allowed: true, limit: -1 };
    insertedRows.length = 0;
    metrics.length = 0;
    resolveProviderMock.mockClear();
  });

  it("a body that does not parse is the caller's 400, and is not counted as a call, token or recording that failed", async () => {
    for (const [path, body] of [
      ["/create", { ...baseBody, workspace_id: "nope", call_type: "audio" }],
      ["/:id/invite", { participant_type: "nobody" }],
      ["/:id/token", { ttl_seconds: 5 }],
      ["/:id/recording/stop", {}],
    ] as const) {
      const { req, res, get } = makeReqRes(body);
      await findHandler("post", path)(req, res, () => {});
      expect([path, get().statusCode, get().jsonBody?.error]).toEqual([path, 400, "invalid_body"]);
    }
    expect(metrics).toEqual([]);
  });

  it("only a chat's call is made here: one between members is a colleague call (/api/team-calls), and one on no conversation has nobody to ring", async () => {
    const handler = findHandler("post", "/create");
    for (const body of [
      { ...baseBody, context_type: "internal", context_id: null },
      { ...baseBody, context_type: "verification", context_id: null },
      { ...baseBody, context_id: null },
    ]) {
      const { req, res, get } = makeReqRes({ ...body, call_type: "audio" });
      await handler(req, res, () => {});
      expect(get().statusCode).toBe(400);
      expect(get().jsonBody?.error).toBe("invalid_body");
    }
    expect(resolveProviderMock).not.toHaveBeenCalled();
    expect(insertedRows).toHaveLength(0);
  });

  it("audio create: 403 plan_forbidden when voice_enabled=false", async () => {
    state.effective = { ...fullEff, voice_enabled: false };
    const handler = findHandler("post", "/create");
    const { req, res, get } = makeReqRes({ ...baseBody, call_type: "audio" });
    await handler(req, res, () => {});
    expect(get().statusCode).toBe(403);
    expect(get().jsonBody?.error).toBe("plan_forbidden");
    expect(get().jsonBody?.capability).toBe("voice_video.voice");
    expect(resolveProviderMock).not.toHaveBeenCalled();
    expect(insertedRows).toHaveLength(0);
  });

  it("a plan that could not be read is a 503 to try again, never an upgrade: create, a new participant, a limit", async () => {
    const answers: Array<{ statusCode?: number; jsonBody?: MockJsonBody }> = [];
    const call = async (path: string, body: unknown) => {
      const { req, res, get } = makeReqRes(body);
      await findHandler("post", path)(req, res, () => {});
      answers.push(get());
    };
    state.effective = { ...fullEff, voice_enabled: false, unreadable: true };
    await call("/create", { ...baseBody, call_type: "audio" });
    await call("/:id/invite", { participant_type: "operator", reason: "new" });
    for (const answer of answers) {
      expect(answer).toEqual({ statusCode: 503, jsonBody: { error: "entitlement_status_unavailable", retryable: true } });
    }
    state.effective = { ...fullEff };
    ceilings.concurrency = { allowed: false, reason: "usage_unavailable" };
    await call("/create", { ...baseBody, call_type: "audio" });
    ceilings.concurrency = { allowed: true, limit: -1 };
    ceilings.minutes = { allowed: false, reason: "usage_unavailable" };
    await call("/create", { ...baseBody, call_type: "audio" });
    expect(answers.slice(2).map((a) => [a.statusCode, a.jsonBody?.error])).toEqual([
      [503, "usage_unavailable"], [503, "usage_unavailable"],
    ]);
    expect(resolveProviderMock).not.toHaveBeenCalled();
    expect(insertedRows).toHaveLength(0);
  });

  it("video create: 403 plan_forbidden when video_enabled=false even if voice_enabled=true", async () => {
    state.effective = { ...fullEff, video_enabled: false };
    const handler = findHandler("post", "/create");
    const { req, res, get } = makeReqRes({ ...baseBody, call_type: "video" });
    await handler(req, res, () => {});
    expect(get().statusCode).toBe(403);
    expect(get().jsonBody?.capability).toBe("voice_video.video");
    expect(resolveProviderMock).not.toHaveBeenCalled();
  });

  it("audio create: proceeds when voice_enabled=true", async () => {
    const handler = findHandler("post", "/create");
    const { req, res, get } = makeReqRes({ ...baseBody, call_type: "audio" });
    await handler(req, res, () => {});
    expect(get().statusCode).not.toBe(403);
    expect(resolveProviderMock).toHaveBeenCalledTimes(1);
  });

  it("hangup (cleanup) NOT gated by composer — reachable when voice/video disabled", async () => {
    state.effective = { ...fullEff, voice_enabled: false, video_enabled: false };
    const handler = findHandler("post", "/:id/hangup");
    const { req, res, get } = makeReqRes({});
    await handler(req, res, () => {});
    expect(get().statusCode).not.toBe(403);
  });

  it("reject (cleanup) NOT gated by composer", async () => {
    state.effective = { ...fullEff, voice_enabled: false, video_enabled: false };
    const handler = findHandler("post", "/:id/reject");
    const { req, res, get } = makeReqRes({});
    await handler(req, res, () => {});
    expect(get().statusCode).not.toBe(403);
  });
});
