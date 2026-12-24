/**
 * Runtime route handler tests for the operator conversation-attachment
 * upload endpoint. Closes the last meaningful entitlement-cleanup behavior
 * gap: when the storage_mb limit middleware rejects the upload, the
 * reserved `conversation_attachments` row must be marked status='failed'
 * and the file MUST NOT be uploaded.
 *
 * Dependencies are mocked at module boundaries (supabase service client,
 * shared `requireLimit`, storage uploadFile). No external network or DB.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;
type MockRes = { status(code: number): MockRes; json(body: unknown): MockRes };

const state: {
  attachmentRow: Row | null;
  isMember: { data: boolean; error: { message: string } | null } | null;
  user: { data: { user: { id: string } | null }; error: null } | null;
  updates: Array<{ table: string; patch: Row }>;
  uploadCalled: boolean;
  gateAllow: boolean;
  /** The database does not take the row's "uploaded". */
  keepFails: boolean;
} = {
  attachmentRow: null,
  isMember: null,
  user: null,
  updates: [],
  uploadCalled: false,
  gateAllow: true,
  keepFails: false,
};

const sbMock = {
  auth: { getUser: async () => state.user },
  rpc: async (name: string) => {
    if (name === "is_workspace_member") return state.isMember;
    return { data: null, error: null };
  },
  from: (table: string) => {
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: () => builder,
      order: () => builder,
      limit: () => builder,
      maybeSingle: async () => {
        if (table === "conversation_attachments")
          return { data: state.attachmentRow, error: null };
        // Membership is the workspace_members row (is_workspace_member's
        // definition); its presence follows state.isMember. An operator: the
        // attachment routes are the Inbox's (staff without one get 403).
        if (table === "workspace_members")
          return { data: state.isMember?.data ? { role: "agent", suspended_at: null } : null, error: state.isMember?.error ?? null };
        return { data: null, error: null };
      },
      update: (patch: Row) => ({
        eq: () => {
          state.updates.push({ table, patch });
          const error = state.keepFails && patch.status === "uploaded" ? { message: "write failed" } : null;
          // The row is there: an update that asks for what it changed gets it.
          const answer = Object.assign(Promise.resolve({ data: null, error }), {
            eq: (): unknown => answer,
            select: async () => ({ data: error ? null : [{ id: state.attachmentRow?.id }], error }),
          });
          return answer;
        },
      }),
    };
    return builder;
  },
};

vi.mock("../../../server/supabase.js", () => ({
  getServiceClient: () => sbMock,
}));

vi.mock("../../../server/services/auth/sessions.js", () => ({
  SESSION_COOKIE_NAME: "gs_session",
  validateSessionToken: async (_config: unknown, token: string | undefined) => {
    if (!token) return null;
    const user = state.user?.data?.user;
    if (!user) return null;
    return { sessionId: "test-session", userId: user.id, email: "test@example.com" };
  },
  verifyOriginForMutation: () => true,
}));

vi.mock("../../../server/middleware/featureGating.js", () => ({
  requireLimit: () => async (_req: unknown, res: MockRes, next: () => void) => {
    if (state.gateAllow) return next();
    res.status(403).json({ error: "over_limit", upgrade_required: true });
  },
}));

vi.mock("../../../server/services/billing/usageResolvers.js", () => ({
  usageFnForLimit: () => () => 0,
}));

const { uploadFileMock, deleteFileMock } = vi.hoisted(() => ({
  uploadFileMock: vi.fn(async () => ({ success: true })),
  deleteFileMock: vi.fn(async () => ({ success: true })),
}));
vi.mock("../../../server/services/storage/index.js", () => ({
  uploadFile: uploadFileMock,
  deleteFile: deleteFileMock,
}));

import { conversationAttachmentsRouter } from "../../../server/routes/conversationAttachments";

type Handler = (req: Row, res: MockRes, next: () => void) => Promise<void> | void;
interface RouteLayer {
  route?: { path?: string; methods?: Record<string, boolean>; stack: Array<{ handle: Handler }> };
}

function getHandler(method: string, path: string): Handler {
  const layer = conversationAttachmentsRouter.stack.find((l) => {
    const route = (l as unknown as RouteLayer).route;
    return route?.path === path && !!route?.methods?.[method];
  });
  if (!layer) throw new Error(`route ${method} ${path} not found`);
  const stack = (layer as unknown as RouteLayer).route!.stack;
  return stack[stack.length - 1].handle;
}

function makeReqRes(body: Row, params: Record<string, string> = { id: "att-1" }) {
  const req: Row = {
    body,
    params,
    query: {},
    headers: { authorization: "Bearer token-x" },
    cookies: { gs_session: "token-x" },
    serverConfig: { supabaseUrl: "http://x", supabaseServiceRoleKey: "k" },
  };
  let statusCode: number | undefined;
  let jsonBody: unknown;
  const res: MockRes = {
    status(code: number) { statusCode = code; return res; },
    json(b: unknown) { jsonBody = b; return res; },
  };
  return { req, res, get: () => ({ statusCode, jsonBody }) };
}

describe("conversationAttachments POST /:id/upload — entitlement cleanup", () => {
  beforeEach(() => {
    state.user = { data: { user: { id: "user-1" } }, error: null };
    state.isMember = { data: true, error: null };
    state.attachmentRow = {
      id: "11111111-1111-1111-1111-111111111111",
      workspace_id: "22222222-2222-2222-2222-222222222222",
      storage_path:
        "workspace/22222222-2222-2222-2222-222222222222/attachments/2026/06/uuid-name.png",
      mime_type: "image/png",
      size_bytes: 12,
      status: "uploading",
      uploaded_by_id: "user-1",
      uploaded_by_type: "agent",
    };
    state.updates = [];
    state.uploadCalled = false;
    state.gateAllow = true;
    uploadFileMock.mockReset();
    deleteFileMock.mockClear();
    uploadFileMock.mockImplementation(async () => {
      state.uploadCalled = true;
      return { success: true };
    });
  });

  it("when storage_mb gate rejects, marks reserved row 'failed' and does NOT upload", async () => {
    state.gateAllow = false;
    const handler = getHandler("post", "/:id/upload");
    const tinyB64 = Buffer.from("hello world!").toString("base64");
    const { req, res, get } = makeReqRes({
      workspace_id: "22222222-2222-2222-2222-222222222222",
      data: tinyB64,
    });
    await handler(req, res, () => {});
    expect(state.uploadCalled).toBe(false);
    expect(uploadFileMock).not.toHaveBeenCalled();
    const failed = state.updates.find(
      (u) => u.table === "conversation_attachments" && u.patch.status === "failed",
    );
    expect(failed).toBeTruthy();
    expect(failed!.patch.error_message).toMatch(/storage_mb/);
    expect(get().statusCode).toBe(403);
  });

  it("when storage_mb gate allows, upload proceeds and row is marked uploaded", async () => {
    state.gateAllow = true;
    const handler = getHandler("post", "/:id/upload");
    const tinyB64 = Buffer.from("hello world!").toString("base64");
    const { req, res, get } = makeReqRes({
      workspace_id: "22222222-2222-2222-2222-222222222222",
      data: tinyB64,
    });
    await handler(req, res, () => {});
    expect(uploadFileMock).toHaveBeenCalledTimes(1);
    expect(state.updates.some((u) => u.patch.status === "failed")).toBe(false);
    expect(state.updates.some((u) => u.patch.status === "uploaded")).toBe(true);
    expect((get().jsonBody as { status?: string } | undefined)?.status).toBe("uploaded");
  });

  it("a file whose row was not saved as uploaded is not answered as uploaded", async () => {
    state.keepFails = true;
    const { req, res, get } = makeReqRes({
      workspace_id: "22222222-2222-2222-2222-222222222222",
      data: Buffer.from("hello world!").toString("base64"),
    });
    await getHandler("post", "/:id/upload")(req, res, () => {});
    state.keepFails = false;
    expect(get()).toEqual({ statusCode: 500, jsonBody: { error: "Upload failed" } });
    // Tried twice, then the file is taken out again.
    expect(state.updates.map((u) => u.patch.status)).toEqual(["uploaded", "uploaded"]);
    expect(deleteFileMock).toHaveBeenCalledTimes(1);
  });
});