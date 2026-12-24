/**
 * The AI Agent router's guards after the 2026-11-04 audit (AI and SEO),
 * through the real router:
 *   - ai-1: aiAgentPlatformGuard judges the workspace the handler acts on.
 *     A resource named by id decides (a named workspace must be its), and
 *     every workspace id the request names must be the same one, so a
 *     workspace whose plan has `ai_assistant` cannot open a handler that
 *     acts on another workspace's conversation or body;
 *   - ai-2: steering the AI in a conversation (ai-say-now, ai-reply-now,
 *     guidance) and reading its drafts (suggestions) is the Inbox's: staff
 *     roles without it are refused `inbox_not_allowed`, and a conversation
 *     the plan locked is refused as conversations.ts refuses it;
 *   - the AI section's own reads that carry what visitors wrote (the run log,
 *     the overview, the diagnostics, the learning list) are the owner's and
 *     admins', as the panel's section is, and the run log leaves the prompt
 *     to the inspector;
 *   - ai-8: suggest-reply is open to every Inbox role (shared/chatRoles.ts),
 *     not only owner/admin/agent.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

const WS_PAID = '11111111-1111-4111-8111-111111111111'; // plan with ai_assistant
const WS_FREE = '22222222-2222-4222-8222-222222222222'; // plan without it
const CONV_PAID = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CONV_FREE = 'bbbbbbbb-0000-4000-8000-00000000000b';
const CONV_LOCKED = 'cccccccc-0000-4000-8000-00000000000c';
const SOURCE_FREE = 'dddddddd-0000-4000-8000-00000000000d';
const GUIDANCE_FREE = 'eeeeeeee-0000-4000-8000-00000000000e';
const GUIDANCE_PAID = 'eeeeeeee-0000-4000-8000-00000000001e';
const RUN_PAID = '99999999-0000-4000-8000-000000000009';

const PLANS: Record<string, boolean> = { [WS_PAID]: true, [WS_FREE]: false };
let lockedConversations = new Set<string>();

type Row = Record<string, unknown>;
const TABLES: Record<string, Row[]> = {
  workspace_members: [
    { workspace_id: WS_PAID, user_id: 'owner-paid', role: 'owner', suspended_at: null },
    { workspace_id: WS_PAID, user_id: 'admin-paid', role: 'admin', suspended_at: null },
    { workspace_id: WS_PAID, user_id: 'viewer-paid', role: 'viewer', suspended_at: null },
    { workspace_id: WS_PAID, user_id: 'billing-paid', role: 'billing', suspended_at: null },
    { workspace_id: WS_PAID, user_id: 'support-paid', role: 'support_agent', suspended_at: null },
    { workspace_id: WS_PAID, user_id: 'lead-paid', role: 'team_lead', suspended_at: null },
    { workspace_id: WS_FREE, user_id: 'owner-free', role: 'owner', suspended_at: null },
    { workspace_id: WS_PAID, user_id: 'owner-free', role: 'agent', suspended_at: null },
  ],
  ai_agent_settings: [],
  conversations: [
    { id: CONV_PAID, workspace_id: WS_PAID, created_at: '2026-11-01', updated_at: '2026-11-01' },
    { id: CONV_FREE, workspace_id: WS_FREE, created_at: '2026-11-01', updated_at: '2026-11-01' },
    { id: CONV_LOCKED, workspace_id: WS_PAID, created_at: '2020-01-01', updated_at: '2020-01-01' },
  ],
  ai_data_sources: [{ id: SOURCE_FREE, workspace_id: WS_FREE, source_type: 'website' }],
  ai_agent_guidance_rules: [],
  ai_agent_guidance: [
    { id: GUIDANCE_FREE, workspace_id: WS_FREE, conversation_id: CONV_FREE },
    { id: GUIDANCE_PAID, workspace_id: WS_PAID, conversation_id: CONV_PAID },
  ],
  ai_agent_suggestions: [],
  ai_agent_runs: [{
    id: RUN_PAID, workspace_id: WS_PAID, conversation_id: CONV_PAID, visitor_message_id: null, run_type: 'auto_reply',
    mode: 'auto_reply_always', status: 'handoff', input_text: 'VISITOR WORDS', output_text: 'AI REPLY', skip_reason: null,
    error_message: null, provider: 'openai', model: 'model-x', confidence: 0.3, credits_used: 1, kb_article_ids: [],
    created_at: '2026-11-01T10:00:00Z',
    metadata: {
      handoffReason: 'low_confidence', topics: { detectedTopics: [{ slug: 'billing', name: 'Billing' }] },
      prompt_preview: { system: 'SYSTEM PROMPT', user: 'USER PROMPT' },
    },
  }],
  ai_agent_learning_candidates: [{
    id: 'ffffffff-0000-4000-8000-00000000000f', workspace_id: WS_PAID, conversation_id: CONV_PAID, status: 'pending',
    question_text: 'VISITOR QUESTION', answer_text: 'OPERATOR ANSWER',
  }],
  profiles: [],
};

function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let columns: string[] | null = null; // null: every column
      const rows = () => (TABLES[table] || []).filter((r) => filters.every((f) => f(r)))
        .map((r) => (columns ? Object.fromEntries(columns.filter((c) => c in r).map((c) => [c, r[c]])) : r));
      const q = {
        select: (list = '*') => {
          columns = /[*(]/.test(list) ? null : list.split(',').map((c) => c.trim());
          return q;
        },
        order: () => q,
        range: () => q,
        gte: () => q,
        limit: () => q,
        neq: () => q,
        update: () => q,
        insert: () => q,
        eq: (col: string, val: unknown) => {
          filters.push((r) => String(r[col]).toLowerCase() === String(val).toLowerCase());
          return q;
        },
        in: (col: string, vals: unknown[]) => {
          filters.push((r) => vals.includes(r[col]));
          return q;
        },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        single: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: { data: Row[]; error: null; count: number }) => unknown) =>
          resolve({ data: rows(), error: null, count: rows().length }),
      };
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));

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

vi.mock('../../../server/services/ai-agent/platformSettings.js', () => ({
  getPlatformAiAgentSettings: async () => ({
    ai_agent_enabled: true,
    customer_ai_agent_visible: true,
    operator_assist_enabled: true,
    websites_enabled: true,
    files_enabled: true,
    qna_enabled: true,
    learning_enabled: true,
    kb_enabled: true,
    auto_answer_enabled: true,
    metadata: {},
  }),
  updatePlatformAiAgentSettings: async () => {
    throw new Error('forbidden');
  },
  isPlatformSettingsLookupFailed: () => false,
}));

vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/middleware/featureGating.js')>()),
  checkEntitlementFromDB: async () => ({ allowed: false, reason: 'registry_default' }),
  checkModuleAccess: async (_u: string, _k: string, workspaceId: string) =>
    ({ allowed: PLANS[workspaceId] === true, plan: PLANS[workspaceId] ? 'pro' : 'free' }),
}));

vi.mock('../../../server/services/billing/locks/state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/billing/locks/state.js')>()),
  resolveLockState: async () => ({}),
}));
vi.mock('../../../server/services/billing/locks/predicates.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/billing/locks/predicates.js')>()),
  isMemberLocked: () => false,
}));

vi.mock('../../../server/services/contactChatLocks.js', () => ({
  conversationLockedNow: async (_c: unknown, _w: string, row: { created_at?: string }) => ({
    locked: [...lockedConversations].some((id) => TABLES.conversations.find((c) => c.id === id)?.created_at === row.created_at),
    state: {},
  }),
  conversationLockedBody: () => ({ error: 'conversation_locked', upgrade_required: true }),
}));

const sayNowCalls: Array<{ workspaceId: string; conversationId: string }> = [];
const sayNowRequestIds: Array<string | null | undefined> = [];
let sayNowRefusal: { ok: false; reason: string; httpStatus: number } | null = null;
vi.mock('../../../server/services/ai-agent/sayNow.js', () => ({
  MAX_SAY_NOW_BODY: 2000,
  operatorSayNow: async (_config: unknown, args: { workspaceId: string; conversationId: string; clientMessageId?: string | null }) => {
    sayNowCalls.push({ workspaceId: args.workspaceId, conversationId: args.conversationId });
    sayNowRequestIds.push(args.clientMessageId);
    if (sayNowRefusal) return sayNowRefusal;
    return { ok: true, messageId: 'm1', text: 'hi', runId: 'r1' };
  },
}));

const revoked: Array<{ workspaceId: string; conversationId: string; guidanceId: string }> = [];
vi.mock('../../../server/services/ai-agent/guidance.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/guidance.js')>()),
  revokeGuidance: async (_config: unknown, args: { workspaceId: string; conversationId: string; guidanceId: string }) => {
    revoked.push(args);
    return true;
  },
}));

const takeOverCalls: string[] = [];
vi.mock('../../../server/services/conversationAssignment.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/conversationAssignment.js')>()),
  takeOverConversation: async (_config: unknown, args: { conversationId: string }) => {
    takeOverCalls.push(args.conversationId);
    return { ok: true };
  },
}));

vi.mock('../../../server/services/observability/collector/index.js', () => ({
  getMonitoringCollector: () => ({ queryRealtimeCount: () => 0 }),
}));

const { aiAgentRouter } = await import('../../../server/routes/ai-agent/index.js');
const { e7_isOperator } = await import('../../../server/routes/ai-agent/operatorAssist.js');

const CONFIG = { supabaseUrl: 'https://example.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' };

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { serverConfig?: unknown }).serverConfig = CONFIG;
  next();
});
app.use(express.json());
app.use('/api/ai-agent', aiAgentRouter);
const server = http.createServer(app).listen(0);

afterAll(() => {
  server.close();
});

beforeEach(() => {
  sayNowCalls.length = 0;
  takeOverCalls.length = 0;
  revoked.length = 0;
  sayNowRequestIds.length = 0;
  sayNowRefusal = null;
  lockedConversations = new Set();
});

function call(userId: string | null, method: string, path: string, body?: unknown) {
  const port = (server.address() as AddressInfo).port;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string> = {};
  if (userId) headers.authorization = `Bearer ${userId}`;
  if (payload) headers['content-type'] = 'application/json';
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try { parsed = d ? JSON.parse(d) : {}; } catch { parsed = { raw: d }; }
        resolve({ status: res.statusCode || 0, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('ai-1: the platform guard judges the workspace the handler acts on', () => {
  it('another workspace named in the query does not open a conversation of a workspace without ai_assistant', async () => {
    const r = await call('owner-free', 'POST', `/api/ai-agent/conversations/${CONV_FREE}/ai-say-now?workspaceId=${WS_PAID}`, { body: 'hello' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('workspace_id_mismatch');
    expect(sayNowCalls).toEqual([]);
  });

  it('the conversation itself, without a workspace id, is judged by its own plan', async () => {
    const r = await call('owner-free', 'POST', `/api/ai-agent/conversations/${CONV_FREE}/ai-say-now`, { body: 'hello' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('ai_assistant_plan_required');
    expect(sayNowCalls).toEqual([]);
  });

  it('a data source of another workspace cannot be synced under a paid workspace id', async () => {
    const r = await call('owner-free', 'POST', `/api/ai-agent/data-sources/${SOURCE_FREE}/sync?workspaceId=${WS_PAID}`);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('workspace_id_mismatch');
  });

  it('an operator guidance row is read for its own workspace (not the automation rules)', async () => {
    const r = await call('owner-free', 'DELETE', `/api/ai-agent/guidance/${GUIDANCE_FREE}?workspaceId=${WS_PAID}`);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('workspace_id_mismatch');
  });

  it('a query and a body naming two workspaces are refused before any handler', async () => {
    const r = await call('owner-free', 'POST', `/api/ai-agent/qna?workspaceId=${WS_PAID}`, {
      workspaceId: WS_FREE, question: 'q', answer: 'a',
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('workspace_id_mismatch');
  });

  it('a workspace id given as a list is refused', async () => {
    const r = await call('owner-free', 'GET', `/api/ai-agent/qna?workspaceId=${WS_PAID}&workspaceId=${WS_FREE}`);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('invalid_workspace_id');
  });

  it('the paid workspace, consistently named, still reaches its handler', async () => {
    const r = await call('owner-paid', 'POST', `/api/ai-agent/conversations/${CONV_PAID}/ai-say-now?workspaceId=${WS_PAID}`, { body: 'hello' });
    expect(r.status).toBe(200);
    expect(sayNowCalls).toEqual([{ workspaceId: WS_PAID, conversationId: CONV_PAID }]);
  });
});

describe('the platform guard asks who is calling before it looks at the plan', () => {
  const PATHS: Array<[string, (ws: string, conv: string) => string]> = [
    ['a list', (ws) => `/api/ai-agent/qna?workspaceId=${ws}`],
    ['a conversation named by id', (_ws, conv) => `/api/ai-agent/conversations/${conv}/suggestions`],
  ];

  it.each(PATHS)('%s: without a session the answer is the same for every plan', async (_name, path) => {
    for (const [ws, conv] of [[WS_FREE, CONV_FREE], [WS_PAID, CONV_PAID]]) {
      expect(await call(null, 'GET', path(ws, conv))).toEqual({ status: 401, body: { error: 'Not authenticated' } });
    }
  });

  it.each(PATHS)('%s: a person of no such workspace is not told its plan', async (_name, path) => {
    for (const [ws, conv] of [[WS_FREE, CONV_FREE], [WS_PAID, CONV_PAID]]) {
      expect(await call('somebody-else', 'GET', path(ws, conv))).toEqual({ status: 403, body: { error: 'Not a workspace member' } });
    }
  });

  it('a member is told the plan has no AI', async () => {
    const r = await call('owner-free', 'GET', `/api/ai-agent/qna?workspaceId=${WS_FREE}`);
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: 'ai_assistant_plan_required', plan: 'free', upgrade_required: true });
  });
});

describe('Say Now: its request id and its refusal', () => {
  const url = `/api/ai-agent/conversations/${CONV_PAID}/ai-say-now`;

  it('passes the client\'s request id on; without one the request is as before', async () => {
    expect((await call('owner-paid', 'POST', url, { body: 'hello', client_message_id: 'say-now-0001' })).status).toBe(200);
    expect((await call('owner-paid', 'POST', url, { body: 'hello' })).status).toBe(200);
    expect(sayNowRequestIds).toEqual(['say-now-0001', null]);
    expect((await call('owner-paid', 'POST', url, { body: 'hello', client_message_id: 'short' })).status).toBe(400);
    expect(sayNowCalls).toHaveLength(2);
  });

  it('a chat the AI does not have is answered 409 `not_ai_managed`', async () => {
    sayNowRefusal = { ok: false, reason: 'not_ai_managed', httpStatus: 409 };
    const r = await call('owner-paid', 'POST', url, { body: 'hello', client_message_id: 'say-now-0002' });
    expect([r.status, r.body.error]).toEqual([409, 'not_ai_managed']);
  });
});

describe('ai-2: steering the AI and reading its drafts is the Inbox’s', () => {
  it.each(['viewer-paid', 'billing-paid'])('%s cannot make the AI say something to a visitor', async (user) => {
    const r = await call(user, 'POST', `/api/ai-agent/conversations/${CONV_PAID}/ai-say-now`, { body: 'hello' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('inbox_not_allowed');
    expect(sayNowCalls).toEqual([]);
  });

  it.each([
    ['GET', 'guidance'],
    ['POST', 'guidance'],
    ['POST', 'ai-reply-now'],
    ['GET', 'ai-reply-now/eligibility'],
    ['GET', 'suggestions'],
  ])('a viewer is refused %s /conversations/:id/%s', async (method, tail) => {
    const r = await call('viewer-paid', method, `/api/ai-agent/conversations/${CONV_PAID}/${tail}`, method === 'POST' ? { body: 'x' } : undefined);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('inbox_not_allowed');
  });

  it.each(['support-paid', 'lead-paid', 'owner-paid'])('%s (an Inbox role) may', async (user) => {
    const r = await call(user, 'POST', `/api/ai-agent/conversations/${CONV_PAID}/ai-say-now`, { body: 'hello' });
    expect(r.status).toBe(200);
  });

  it('a conversation the plan locked is refused', async () => {
    lockedConversations = new Set([CONV_LOCKED]);
    const say = await call('owner-paid', 'POST', `/api/ai-agent/conversations/${CONV_LOCKED}/ai-say-now`, { body: 'hello' });
    expect(say.status).toBe(403);
    expect(say.body.error).toBe('conversation_locked');
    const drafts = await call('owner-paid', 'GET', `/api/ai-agent/conversations/${CONV_LOCKED}/suggestions`);
    expect(drafts.status).toBe(403);
    expect(drafts.body.error).toBe('conversation_locked');
    expect(sayNowCalls).toEqual([]);
  });

  it('an operator withdraws an instruction given to the AI; an id that is nobody’s is not found', async () => {
    const r = await call('support-paid', 'DELETE', `/api/ai-agent/guidance/${GUIDANCE_PAID}`);
    expect(r).toMatchObject({ status: 200, body: { ok: true } });
    expect(revoked).toEqual([{ workspaceId: WS_PAID, conversationId: CONV_PAID, guidanceId: GUIDANCE_PAID }]);

    const viewer = await call('viewer-paid', 'DELETE', `/api/ai-agent/guidance/${GUIDANCE_PAID}`);
    expect(viewer).toMatchObject({ status: 403, body: { error: 'inbox_not_allowed' } });
    const nobody = await call('owner-paid', 'DELETE', `/api/ai-agent/guidance/${RUN_PAID}?workspaceId=${WS_PAID}`);
    expect(nobody.status).toBe(404);
    expect(revoked).toHaveLength(1);
  });

  it('nor is it taken over, or read for a suggested reply', async () => {
    lockedConversations = new Set([CONV_LOCKED]);
    const take = await call('lead-paid', 'POST', `/api/ai-agent/conversations/${CONV_LOCKED}/take-over`, { workspaceId: WS_PAID });
    expect(take).toMatchObject({ status: 403, body: { error: 'conversation_locked' } });
    expect(takeOverCalls).toEqual([]);
    const assist = await call('lead-paid', 'POST', '/api/ai-agent/operator/suggest-reply', {
      workspaceId: WS_PAID, conversationId: CONV_LOCKED, callLLM: false,
    });
    expect(assist).toMatchObject({ status: 403, body: { error: 'conversation_locked' } });

    // An open one is taken over as before.
    const open = await call('lead-paid', 'POST', `/api/ai-agent/conversations/${CONV_PAID}/take-over`, { workspaceId: WS_PAID });
    expect(open.status).toBe(200);
    expect(takeOverCalls).toEqual([CONV_PAID]);
  });
});

describe('what visitors wrote, in the AI section: the owner’s and admins’', () => {
  const READS = [
    `/api/ai-agent/runs?workspaceId=${WS_PAID}&limit=200`,
    `/api/ai-agent/runs?workspaceId=${WS_PAID}&page=1&search=VISITOR`,
    `/api/ai-agent/learning-candidates?workspaceId=${WS_PAID}`,
    `/api/ai-agent/diagnostics?workspaceId=${WS_PAID}`,
    `/api/ai-agent/overview?workspaceId=${WS_PAID}`,
  ];

  it.each(['viewer-paid', 'billing-paid', 'support-paid', 'lead-paid'])('%s, who has no AI section, is refused every one', async (user) => {
    for (const path of READS) {
      const r = await call(user, 'GET', path);
      expect([path, r.status, r.body]).toEqual([path, 403, { error: 'owner_or_admin_required' }]);
    }
  });

  it.each(['owner-paid', 'admin-paid'])('%s reads the run log and the learning list', async (user) => {
    const runs = await call(user, 'GET', READS[0]);
    expect(runs.status).toBe(200);
    const [run] = runs.body.runs as Row[];
    expect(run).toMatchObject({
      id: RUN_PAID, run_type: 'auto_reply', status: 'handoff', input_text: 'VISITOR WORDS', output_text: 'AI REPLY', confidence: 0.3,
      // What the Analytics page counts.
      metadata: { handoffReason: 'low_confidence', topics: { detectedTopics: [{ slug: 'billing', name: 'Billing' }] } },
    });
    const learning = await call(user, 'GET', READS[2]);
    expect(learning).toMatchObject({ status: 200, body: { items: [{ question_text: 'VISITOR QUESTION' }] } });
  });

  it('the run log carries no prompt and no model: those are the inspector’s', async () => {
    const runs = await call('owner-paid', 'GET', READS[0]);
    expect(runs.body.runs).toHaveLength(1);
    expect(JSON.stringify(runs.body)).not.toMatch(/SYSTEM PROMPT|USER PROMPT|model-x/);
  });
});

describe('ai-8: suggest-reply follows the Inbox roles', () => {
  it.each(['owner', 'admin', 'agent', 'team_lead', 'support_agent', 'sales_agent'])('%s is an operator', (role) => {
    expect(e7_isOperator(role, false)).toBe(true);
  });
  it.each(['viewer', 'billing', 'analyst', 'seo_manager', 'developer', 'marketing_manager', null])(
    '%s is not',
    (role) => {
      expect(e7_isOperator(role, false)).toBe(false);
    },
  );
  it('a platform admin is', () => {
    expect(e7_isOperator(null, true)).toBe(true);
  });
});
