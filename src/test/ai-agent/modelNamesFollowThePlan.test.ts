// @vitest-environment node
/**
 * A workspace whose plan has no `ai_model_choice` is never told which AI model
 * answers it (owner decision 5; server/services/ai/modelNames.ts): not as a
 * provider or model, and not inside a raw AI error. With the plan key, and to
 * the Super Admin, both are answered as they are.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const WS = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';
const CONV = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
  allowed: false,
  isAdmin: false,
  aiFails: false,
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  written: [] as Array<Record<string, unknown>>,
}));
/** What a provider answers when it refuses: its sentence names the model. */
const RAW = 'All 2 AI attempts failed; last: The model `model-x` does not exist (vendor-x)';

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const rows = () => h.tables[table] ?? [];
      let written: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'neq', 'is', 'in', 'not', 'gte', 'lt', 'lte', 'ilike', 'order', 'limit', 'update', 'delete', 'contains', 'or']) q[m] = () => q;
      let from = 0;
      q.range = (start: number) => { from = start; return q; };
      q.insert = (row: Record<string, unknown>) => { written = { id: ID, ...row }; h.written.push({ table, ...row }); return q; };
      q.maybeSingle = async () => ({ data: written ?? rows()[0] ?? null, error: null });
      q.single = q.maybeSingle;
      q.then = (res: (v: unknown) => unknown) => res({ data: rows().slice(from), error: null, count: rows().length });
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u-1', role: 'owner', isAdmin: h.isAdmin }),
  authorizeWorkspaceAccessFor: async () => ({ userId: 'u-1', role: 'owner', isAdmin: h.isAdmin }),
  requireUser: async () => 'u-1',
}));
vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/middleware/featureGating.js')>()),
  requireModule: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  checkModuleAccess: async () => ({ allowed: true, plan: 'business' }),
  checkEntitlementFromDB: async () => ({ allowed: true, plan: 'business', reason: 'ok' }),
}));
vi.mock('../../../server/services/ai/workspaceModelChoice.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai/workspaceModelChoice.js')>()),
  workspacePlanAllowsChoice: async () => h.allowed,
}));
vi.mock('../../../server/services/ai/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai/index.js')>()),
  resolveAIConfig: async () => ({ provider: 'vendor-x', model: 'model-x', maxTokens: 600, temperature: 0.2 }),
  executeAICompletion: async () => {
    if (h.aiFails) throw new Error(RAW);
    return { text: 'A reply.', provider: 'vendor-x', model: 'model-x' };
  },
}));
vi.mock('../../../server/services/ai-agent/settings.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/settings.js')>()),
  getOrCreateSettings: async () => ({ workspace_id: WS, enabled: true, mode: 'off', allowed_locales: ['en'], instructions: {}, metadata: {}, handoff_keywords: [], answer_guidance: 'balanced', show_sources_to_operator: true }),
}));
vi.mock('../../../server/services/ai-agent/retrievalHybrid.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/retrievalHybrid.js')>()),
  retrieveHybridSources: async () => ({ sources: [], hybridUsed: false, retrievalDebug: {}, excludedSummary: {}, pageContextDebug: null }),
}));
vi.mock('../../../server/services/ai-agent/retrieval.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/retrieval.js')>()),
  getKnowledgeStatus: async () => ({ published: 1, has_any: true }),
}));
vi.mock('../../../server/services/ai-agent/availability.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/availability.js')>()),
  describeOperatorAvailability: async () => null,
}));
vi.mock('../../../server/services/ai-billing/runContext.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-billing/runContext.js')>()),
  beginAiRunGuarded: async () => null, settleAiRun: async () => undefined, failAiRun: async () => undefined,
}));

const { internalQaRouter } = await import('../../../server/routes/ai-agent/internalQa.js');
const { activityRouter } = await import('../../../server/routes/ai-agent/activity.js');
const { assistantRouter } = await import('../../../server/routes/ai-agent/assistant.js');
const { operatorAssistRouter } = await import('../../../server/routes/ai-agent/operatorAssist.js');
const { aiRouter } = await import('../../../server/routes/ai.js');
const { workspacesRouter } = await import('../../../server/routes/workspaces.js');
const { suggestFromFailedTestRun } = await import('../../../server/services/ai-agent/regressionSuggestions.js');
const { getServiceClient } = await import('../../../server/supabase.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as { serverConfig?: unknown }).serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' };
  next();
});
app.use('/api/ai-agent', internalQaRouter, activityRouter, assistantRouter, operatorAssistRouter);
app.use('/api/ai', aiRouter);
app.use('/api/workspaces', workspacesRouter);

beforeEach(() => {
  Object.assign(h, { allowed: false, isAdmin: false, aiFails: false, written: [] });
  const at = new Date().toISOString();
  h.tables = {
    ai_agent_runs: [{
      id: ID, workspace_id: WS, run_type: 'auto_reply', mode: 'auto', status: 'failed', input_text: 'Hi', output_text: null,
      error_message: RAW, provider: 'vendor-x', model: 'model-x', confidence: 0.4, created_at: at, conversation_id: null, metadata: {},
    }],
    ai_agent_test_cases: [{ id: ID, workspace_id: WS, name: 'Case', input_message: 'Hi', expected_behavior: 'answer', enabled: true }],
    ai_agent_test_runs: [{
      id: ID, workspace_id: WS, test_case_id: ID, status: 'errored', input_message: 'Hi', selected_sources: [], created_at: at,
      failure_reasons: [RAW, 'expected_answer_got_failed', 'missing_text:model number'],
      metadata: { provider: 'vendor-x', model: 'model-x', safety_notes: [`llm_error:${RAW}`], runtime: { llm_called: true } },
    }],
    ai_agent_regression_batches: [{ id: ID, workspace_id: WS, status: 'completed', failed: 0, errored: 1, passed: 0, total_cases: 1, created_at: at, metadata: {} }],
    ai_usage_logs: [{
      id: ID, workspace_id: WS, provider_name: 'vendor-x', model: 'model-x', error_message: RAW, total_tokens: 12, success: false, created_at: at,
      metadata: { attempts: [{ provider: 'vendor-x', model: 'model-x', class: 'model' }] },
    }],
    conversations: [{ id: CONV, workspace_id: WS }],
    conversation_messages: [{ id: 'm1', sender_type: 'visitor', body: 'Hi', created_at: at }],
  };
});

const test = { workspaceId: WS, message: 'Hi' };
const ANSWERS: Array<[string, 'get' | 'post', string, Record<string, unknown>?]> = [
  ['the run log', 'get', `/api/ai-agent/runs?workspaceId=${WS}`],
  ['the run log, paged', 'get', `/api/ai-agent/runs?workspaceId=${WS}&page=1`],
  ['the run inspector', 'get', `/api/ai-agent/runs/${ID}/inspect`],
  ['the diagnostics', 'get', `/api/ai-agent/diagnostics?workspaceId=${WS}`],
  ['a written business description', 'post', '/api/ai-agent/generate-business-description', { workspaceId: WS }],
  ['a suggested reply', 'post', '/api/ai-agent/operator/suggest-reply', { workspaceId: WS, conversationId: CONV }],
  ['a dry run', 'post', '/api/ai-agent/debug/run-test', test],
  ['a test case', 'post', `/api/ai-agent/test-cases/${ID}/run`, {}],
  ['the test runs', 'get', `/api/ai-agent/test-runs?workspaceId=${WS}`],
  ['a test run', 'get', `/api/ai-agent/test-runs/${ID}`],
  ['the test summary', 'get', `/api/ai-agent/test-summary?workspaceId=${WS}`],
  ['a regression batch', 'get', `/api/ai-agent/regression/batches/${ID}`],
  ['the regression overview', 'get', `/api/ai-agent/regression/overview?workspaceId=${WS}`],
  ['the resolved AI settings', 'get', `/api/ai/config/${WS}`],
  ['the AI usage', 'get', `/api/workspaces/${WS}/usage/ai`],
];
/** Where a failed AI call answers its raw error. */
const FAILURES: typeof ANSWERS = [
  ['a written business description', 'post', '/api/ai-agent/generate-business-description', { workspaceId: WS }],
  ['a suggested reply', 'post', '/api/ai-agent/operator/suggest-reply', { workspaceId: WS, conversationId: CONV }],
  ['a dry run', 'post', '/api/ai-agent/debug/run-test', test],
  ['a test case', 'post', `/api/ai-agent/test-cases/${ID}/run`, {}],
  ['all test cases', 'post', '/api/ai-agent/test-cases/run-bulk', { workspaceId: WS }],
];
const NAMES = /vendor-x|model-x|AI attempts failed/;

async function answer(method: 'get' | 'post', path: string, body?: Record<string, unknown>) {
  const res = await (method === 'get' ? request(app).get(path) : request(app).post(path).send(body));
  return { status: res.status, text: res.text };
}

describe.each([
  ['when the AI answered', ANSWERS, false],
  ['when the AI call failed', FAILURES, true],
] as const)('%s', (_when, routes, aiFails) => {
  it.each(routes as typeof ANSWERS)('%s names no model without the plan key', async (_name, method, path, body) => {
    h.aiFails = aiFails;
    const hidden = await answer(method, path, body);
    expect(hidden.text).not.toMatch(NAMES);
    // The same answer, names included, with the key and for the Super Admin.
    h.allowed = true;
    const named = await answer(method, path, body);
    expect(named.status).toBe(hidden.status);
    expect(named.text).toMatch(NAMES);
    Object.assign(h, { allowed: false, isAdmin: true });
    expect((await answer(method, path, body)).text).toMatch(NAMES);
  });
});

it('the regression export writes the reason as a code', async () => {
  const path = `/api/ai-agent/regression/batches/${ID}/export.csv`;
  const hidden = await answer('get', path);
  expect(hidden).toMatchObject({ status: 200 });
  expect(hidden.text).not.toMatch(NAMES);
  expect(hidden.text).toContain('errored|expected_answer_got_failed|missing_text:model number');
  h.allowed = true;
  expect((await answer('get', path)).text).toMatch(NAMES);
});

it('what is not a name stays: the status, the test’s own reasons, the counts', async () => {
  const { item } = JSON.parse((await answer('get', `/api/ai-agent/test-runs/${ID}`)).text);
  expect(item).toMatchObject({
    status: 'errored', failure_reasons: ['errored', 'expected_answer_got_failed', 'missing_text:model number'],
    metadata: { provider: null, model: null, safety_notes: ['llm_call_failed'], runtime: { llm_called: true } },
  });
  const { logs } = JSON.parse((await answer('get', `/api/workspaces/${WS}/usage/ai`)).text);
  expect(logs).toEqual([expect.objectContaining({ provider_name: null, model: null, error_message: 'ai_call_failed', total_tokens: 12, success: false })]);
  const diagnostics = JSON.parse((await answer('get', `/api/ai-agent/diagnostics?workspaceId=${WS}`)).text);
  expect(diagnostics).toMatchObject({ provider: null, checks: { ai_provider_configured: true } });
  expect(JSON.parse((await answer('get', `/api/ai/config/${WS}`)).text)).toEqual({ configured: true, maxTokens: 600, temperature: 0.2 });
});

it('a test case suggested from a failed run keeps the reason as a code', async () => {
  h.tables.ai_agent_suggested_test_cases = [];
  await suggestFromFailedTestRun(getServiceClient({} as never), WS, ID, 'u-1');
  const saved = h.written.find((row) => row.table === 'ai_agent_suggested_test_cases');
  expect(saved?.reason).toBe('errored; expected_answer_got_failed; missing_text:model number');
});
