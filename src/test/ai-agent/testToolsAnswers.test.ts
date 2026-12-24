// @vitest-environment node
/**
 * What the test tools' routes answer (server/routes/ai-agent/internalQa.ts):
 *   - "Test the AI agent" answers an error when the search or the AI call
 *     failed: a failed test is never shown as an answer;
 *   - the recommended "no answer" case asks something about the business that
 *     no knowledge base holds, because the assistant may answer a general
 *     question; a case seeded with the general one is moved to it;
 *   - "Run all" starts no further (billed) test once nobody waits for the answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb.js';

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  result: {} as Record<string, unknown>,
  runs: 0,
  onRun: null as (() => Promise<void>) | null,
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(h.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u-1', role: 'owner', isAdmin: false }),
}));
vi.mock('../../../server/services/ai-agent/settings.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/settings.js')>()),
  getOrCreateSettings: async () => ({ show_sources_to_operator: true }),
}));
vi.mock('../../../server/services/ai-agent/testHarness.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/testHarness.js')>()),
  runDryRunTest: async () => {
    h.runs += 1;
    await h.onRun?.();
    return h.result;
  },
}));
vi.mock('../../../server/services/ai/workspaceModelChoice.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai/workspaceModelChoice.js')>()),
  workspacePlanAllowsChoice: async () => false,
}));

const { internalQaRouter } = await import('../../../server/routes/ai-agent/internalQa.js');
const { automationRouter } = await import('../../../server/routes/ai-agent/automation.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as { serverConfig?: unknown }).serverConfig = {}; next(); });
app.use('/ai', internalQaRouter);
app.use('/ai', automationRouter);

/** What the harness returns for a question it could answer. */
const REPLIED = {
  status: 'replied', output_text: 'Two days.', confidence: 0.8, selected_sources: [{ title: 'Shipping', source_type: 'kb_article' }],
  answer_strategy: { action: 'answer' }, safety_notes: [], provider: 'vendor-x', model: 'model-x',
};

beforeEach(() => {
  h.db = createFakeServiceDb();
  h.result = REPLIED;
  h.runs = 0;
  h.onRun = null;
});

describe('"Test the AI agent"', () => {
  const ask = () => request(app).post('/ai/test-ai').send({ workspaceId: WS, message: 'How long is shipping?' });

  it('answers the reply, its confidence and its sources', async () => {
    const res = await ask();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ action: 'answer', answer: 'Two days.', confidence_bucket: 'high', sources: [{ title: 'Shipping' }] });
  });

  it.each([
    ['the AI call', { answer_strategy: { action: 'answer' }, confidence: 0.42, error: 'The model `model-x` does not exist' }],
    ['the search', { answer_strategy: { action: 'no_answer' }, confidence: 0, error: 'retrieval_failed' }],
  ])('a failure of %s is an error, not an answer', async (_what, failure) => {
    h.result = { ...REPLIED, status: 'failed', output_text: null, ...failure };
    const res = await ask();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'test_ai_failed' });
  });
});

describe('the recommended "no answer" case', () => {
  const seed = () => request(app).post('/ai/test-cases/seed-recommended').send({ workspaceId: WS });
  const unknown = (workspace: string) => h.db.tables.ai_agent_test_cases
    .filter((c) => c.workspace_id === workspace && c.expected_behavior === 'no_answer').map((c) => c.input_message);
  const GENERAL = 'What is the airspeed velocity of an unladen swallow on a Tuesday in 1842?';
  const BUSINESS = 'What was the full name of your very first customer?';

  it('asks about the business, once', async () => {
    expect((await seed()).body.inserted).toBe(1);
    expect((await seed()).body.inserted).toBe(0);
    expect(unknown(WS)).toEqual([BUSINESS]);
  });

  it('takes the place of the general question it asked before, and only there', async () => {
    const row = { input_message: GENERAL, expected_behavior: 'no_answer', expected_source_type: null, expected_source_id: null };
    h.db.tables.ai_agent_test_cases = [
      { id: 'seeded', workspace_id: WS, metadata: { seeded: true }, ...row },
      { id: 'own', workspace_id: WS, metadata: {}, ...row },
      { id: 'other', workspace_id: OTHER, metadata: { seeded: true }, ...row },
    ];
    expect((await seed()).body.inserted).toBe(0);
    expect(unknown(WS)).toEqual([BUSINESS, GENERAL]);
    expect(unknown(OTHER)).toEqual([GENERAL]);
  });
});

describe('what is added in one click is in the workspace\'s language', () => {
  const seed = () => request(app).post('/ai/test-cases/seed-recommended').send({ workspaceId: WS });
  const speaks = (locale: string) => { h.db.tables.workspaces = [{ id: WS, default_locale: locale }]; };
  const asked = () => h.db.tables.ai_agent_test_cases.map((c) => c.input_message);

  it.each([
    ['fa', 'نام کامل اولین مشتری شما چه بود؟', 'فروش'],
    ['tr', 'İlk müşterinizin tam adı neydi?', 'Satış'],
    ['en', 'What was the full name of your very first customer?', 'Sales'],
  ])('%s', async (locale, question, sales) => {
    speaks(locale);
    await seed();
    expect(asked()).toEqual([question]);
    await request(app).post('/ai/topics/seed-defaults').send({ workspaceId: WS });
    const topics = h.db.tables.ai_agent_topics;
    expect(topics.find((t) => t.slug === 'sales')?.name).toBe(sales);
    if (locale === 'fa') for (const t of topics) expect(`${t.name} ${t.description}`, String(t.slug)).not.toMatch(/[A-Za-z]/);
  });

  it('a case made before in another language stays, and is not made twice', async () => {
    speaks('en');
    await seed();
    speaks('fa');
    expect((await seed()).body.inserted).toBe(0);
    expect(asked()).toEqual(['What was the full name of your very first customer?']);
  });
});

describe('"Run all"', () => {
  beforeEach(() => {
    h.db.tables.ai_agent_test_cases = Array.from({ length: 4 }, (_, i) => ({
      id: `case-${i}`, workspace_id: WS, name: `Case ${i}`, input_message: 'Hi', expected_behavior: 'answer', enabled: true,
    }));
  });

  it('runs every enabled case and counts them', async () => {
    const res = await request(app).post('/ai/test-cases/run-bulk').send({ workspaceId: WS });
    expect(res.body).toMatchObject({ total: 4, passed: 4, failed: 0, errored: 0, capped: false });
  });

  it('stops when the request is gone', async () => {
    const server = http.createServer(app).listen(0);
    const body = JSON.stringify({ workspaceId: WS });
    const req = http.request({
      port: (server.address() as AddressInfo).port, method: 'POST', path: '/ai/test-cases/run-bulk',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    });
    req.on('error', () => undefined);
    h.onRun = async () => {
      req.destroy();
      await new Promise((done) => { setTimeout(done, 30); });
    };
    req.end(body);
    await vi.waitFor(() => expect(h.db.tables.ai_agent_test_runs).toHaveLength(1));
    await new Promise((done) => { setTimeout(done, 100); });
    server.close();
    // The case that was running is kept; no other one starts.
    expect(h.runs).toBe(1);
  });
});
