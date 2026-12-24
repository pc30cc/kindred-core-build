/**
 * Runtime behavior tests for `enforceMaxConversationsLimit`.
 *
 * The helper wraps the shared `requireLimit('max_conversations', ...)`
 * middleware. Tests confirm:
 *   - allowed plan + below cap → returns true (caller proceeds)
 *   - cap reached → returns false and middleware writes 403
 *
 * Note on the "reply branch is not gated" rule: this helper is the ONLY
 * import seam between conversation routes and the cap. Reply branches
 * (POST /api/conversations/send-message, existing-conversation widget
 * branch) intentionally never import or invoke this helper. That guarantee
 * remains protected by the static single-writer / wiring invariants in
 * `singleWriterInvariants.test.ts`.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response } from "express";

const rpcMock = vi.fn();
const counterRowMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (...args: unknown[]) => rpcMock(...args),
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => counterRowMock(),
          }),
        }),
      }),
    }),
  }),
}));

import { checkMaxConversationsAllowance, enforceMaxConversationsLimit } from "../../../server/services/billing/conversationLimit";
import { clearEntitlementCache } from "../../../server/middleware/featureGating";

function makeReqRes(body: Record<string, unknown> = { workspace_id: "ws-c" }) {
  const req = {
    body,
    query: {},
    params: {},
    serverConfig: { supabaseUrl: "http://stub", supabaseServiceRoleKey: "key" },
  } as unknown as Request;
  let statusCode: number | undefined;
  let jsonBody: unknown;
  const res = {
    status(code: number) { statusCode = code; return res; },
    json(b: unknown) { jsonBody = b; return res; },
  } as unknown as Response;
  return { req, res, getStatus: () => statusCode, getBody: () => jsonBody };
}

describe("enforceMaxConversationsLimit — runtime behavior", () => {
  beforeEach(() => {
    rpcMock.mockReset();
    counterRowMock.mockReset();
    clearEntitlementCache();
  });

  it("returns true on the create branch when below the cap", async () => {
    rpcMock.mockResolvedValue({
      data: { allowed: true, limit: 100, plan: "pro" },
      error: null,
    });
    counterRowMock.mockResolvedValue({
      data: { conversations_count: 3 },
      error: null,
    });
    const { req, res, getStatus } = makeReqRes();
    const ok = await enforceMaxConversationsLimit(req, res, "ws-c");
    expect(ok).toBe(true);
    expect(getStatus()).toBeUndefined();
  });

  it("returns false and middleware writes 403 when cap is reached", async () => {
    rpcMock.mockResolvedValue({
      data: { allowed: true, limit: 3, plan: "free" },
      error: null,
    });
    counterRowMock.mockResolvedValue({
      data: { conversations_count: 3 },
      error: null,
    });
    const { req, res, getStatus, getBody } = makeReqRes();
    const ok = await enforceMaxConversationsLimit(req, res, "ws-c");
    expect(ok).toBe(false);
    expect(getStatus()).toBe(403);
    expect(getBody()).toMatchObject({ plan: "free", limit: 3, used: 3 });

    // The widget's routes say the caller is a visitor, who is not told the plan.
    const widget = makeReqRes();
    expect(await enforceMaxConversationsLimit(widget.req, widget.res, "ws-c", { visitor: true })).toBe(false);
    expect(widget.getStatus()).toBe(403);
    expect(widget.getBody()).toEqual({ error: "Limit reached: max_conversations", feature: "max_conversations", upgrade_required: true });
  });

  it("the widget's routes call it for a visitor", () => {
    const calls = (file: string) => readFileSync(`server/routes/${file}`, "utf8").match(/(?:enforceMaxConversationsLimit|setTrustedGateWorkspaceId)\([^)]*\)/g) ?? [];
    expect(calls("widget.ts")).toHaveLength(2);
    expect(calls("widgetAttachments.ts")).toHaveLength(1);
    for (const call of [...calls("widget.ts"), ...calls("widgetAttachments.ts")]) expect(call).toContain("{ visitor: true }");
  });

  it("returns false with 400 when workspace_id is missing", async () => {
    const { req, res, getStatus } = makeReqRes({});
    const ok = await enforceMaxConversationsLimit(req, res, "");
    expect(ok).toBe(false);
    expect(getStatus()).toBe(400);
  });

  it("does not fall back to body fields when the authorized workspace id is empty", async () => {
    const { req, res, getStatus } = makeReqRes({ workspace_id: "ws-c", workspaceId: "ws-c" });
    const ok = await enforceMaxConversationsLimit(req, res, "");
    expect(ok).toBe(false);
    expect(getStatus()).toBe(400);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("evaluates the authorized workspace, ignoring a spoofed body workspaceId", async () => {
    // Regression: a widget visitor added "workspaceId":"<unlimited ws>" next
    // to the token-validated workspace_id and the cap was checked on the
    // unlimited workspace instead.
    rpcMock.mockImplementation(async (_fn: string, args: { _workspace_id: string }) => ({
      data: args._workspace_id === "ws-unlimited"
        ? { allowed: true, limit: -1, plan: "enterprise" }
        : { allowed: true, limit: 3, plan: "free" },
      error: null,
    }));
    counterRowMock.mockResolvedValue({ data: { conversations_count: 3 }, error: null });
    const { req, res, getStatus } = makeReqRes({ workspace_id: "ws-c", workspaceId: "ws-unlimited" });
    const ok = await enforceMaxConversationsLimit(req, res, "ws-c");
    expect(ok).toBe(false);
    expect(getStatus()).toBe(403);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock.mock.calls[0][1]._workspace_id).toBe("ws-c");
  });
});

describe("checkMaxConversationsAllowance — the same decision without a request", () => {
  const config = { supabaseUrl: "http://stub", supabaseServiceRoleKey: "key" } as never;

  beforeEach(() => {
    rpcMock.mockReset();
    counterRowMock.mockReset();
    clearEntitlementCache();
    rpcMock.mockResolvedValue({ data: { allowed: true, limit: 50, plan: "free" }, error: null });
  });

  it("allows below the cap and refuses at it", async () => {
    counterRowMock.mockResolvedValue({ data: { conversations_count: 49 }, error: null });
    expect(await checkMaxConversationsAllowance(config, "ws-c")).toMatchObject({ allowed: true, used: 49 });
    counterRowMock.mockResolvedValue({ data: { conversations_count: 50 }, error: null });
    expect(await checkMaxConversationsAllowance(config, "ws-c")).toMatchObject({ allowed: false, reason: "limit_reached" });
  });

  it("refuses, to be tried again, when the count cannot be read", async () => {
    counterRowMock.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    expect(await checkMaxConversationsAllowance(config, "ws-c")).toEqual({
      allowed: false, reason: "usage_unavailable", retryable: true, plan: "free",
    });
  });
});
