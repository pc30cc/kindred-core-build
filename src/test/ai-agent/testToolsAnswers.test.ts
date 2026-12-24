// @vitest-environment node
/**
 * What the test tools' routes answer (server/routes/ai-agent/internalQa.ts):
 *   - "Test the AI agent" answers an error when the search or the AI call
 *     failed: a failed test is never shown as an answer;
 *   - the recommended "no answer" case asks something about the business that
 *     no knowledge base holds, because the assistant may answer a general
 *     question; a case seeded with the general one is moved to it;
 *   - a button pressed twice, or by two people, makes one test, one suggestion
 *     and one batch;
 *   - the recommended website test asks by the page's title;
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
  /** Holds a request at its authorization until the other one is there too. */
  together: null as (() => Promise<void>) | null,
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(h.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => {
    await h.together?.();
    return { userId: 'u-1', role: 'owner', isAdmin: false };
  },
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
  h.together = null;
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

describe('pressed twice, it is done once', () => {
  const post = (path: string, body: Record<string, unknown> = {}) => request(app).post(`/ai${path}`).send({ workspaceId: WS, ...body }).then((r) => r);
  const twice = async (path: string, body?: Record<string, unknown>) => {
    const waiting: Array<() => void> = [];
    h.together = () => new Promise((go) => { waiting.push(go); if (waiting.length === 2) waiting.forEach((g) => g()); });
    const answers = await Promise.all([post(path, body), post(path, body)]);
    h.together = null;
    return answers;
  };
  const rows = (table: string) => h.db.tables[table] || [];

  it('the recommended tests', async () => {
    const [a, b] = await twice('/test-cases/seed-recommended');
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(rows('ai_agent_test_cases')).toHaveLength(1);
  });

  it('a suggestion that is accepted makes one test', async () => {
    h.db.tables.ai_agent_suggested_test_cases = [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', workspace_id: WS, status: 'pending', name: 'A', input_message: 'How long?', expected_behavior: 'answer', metadata: {} }];
    const answers = await twice('/suggested-test-cases/aaaaaaaa-0000-4000-8000-000000000001/accept');
    expect(answers.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(rows('ai_agent_test_cases')).toHaveLength(1);
    expect(rows('ai_agent_suggested_test_cases')[0]).toMatchObject({ status: 'converted', metadata: { converted_test_case_id: rows('ai_agent_test_cases')[0].id } });
  });

  it('a suggestion whose test could not be written waits again', async () => {
    h.db.tables.ai_agent_suggested_test_cases = [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', workspace_id: WS, status: 'pending', name: 'A', input_message: 'How long?', expected_behavior: 'answer', metadata: {} }];
    h.db.failInserts = { ai_agent_test_cases: { code: 'XX000', message: 'unavailable' } };
    expect((await post('/suggested-test-cases/aaaaaaaa-0000-4000-8000-000000000001/accept')).status).toBeGreaterThanOrEqual(400);
    expect(rows('ai_agent_suggested_test_cases')[0].status).toBe('pending');
  });

  it('a suggestion from a failed run', async () => {
    h.db.tables.ai_agent_test_runs = [{ id: 'aaaaaaaa-0000-4000-8000-000000000002', workspace_id: WS, status: 'failed', input_message: 'How long?', failure_reasons: [], selected_sources: [] }];
    await twice('/suggested-test-cases/from-test-run/aaaaaaaa-0000-4000-8000-000000000002');
    expect(rows('ai_agent_suggested_test_cases')).toHaveLength(1);
  });

  it('"run now" answers with the batch that waits or runs, and starts one after it', async () => {
    const [a, b] = await twice('/regression/run-now');
    expect(a.body.batch.id).toBe(b.body.batch.id);
    const batches = () => rows('ai_agent_regression_batches');
    batches()[0].status = 'running';
    expect((await post('/regression/run-now')).body.batch.id).toBe(a.body.batch.id);
    expect(batches()).toHaveLength(1);
    batches()[0].status = 'completed';
    expect((await post('/regression/run-now')).body.batch.id).not.toBe(a.body.batch.id);
  });

  it('a retry of a batch, which is not the whole set', async () => {
    h.db.tables.ai_agent_regression_batches = [{ id: 'aaaaaaaa-0000-4000-8000-000000000003', workspace_id: WS, schedule_id: null, status: 'completed', metadata: {} }];
    h.db.tables.ai_agent_test_runs = [{ id: 'aaaaaaaa-0000-4000-8000-000000000002', workspace_id: WS, regression_batch_id: 'aaaaaaaa-0000-4000-8000-000000000003', test_case_id: 'c-1', status: 'failed' }];
    await twice('/regression/batches/aaaaaaaa-0000-4000-8000-000000000003/retry-failed');
    await post('/regression/batches/aaaaaaaa-0000-4000-8000-000000000003/retry-failed');
    expect(rows('ai_agent_regression_batches')).toHaveLength(2);
    await post('/regression/run-now');
    expect(rows('ai_agent_regression_batches')).toHaveLength(3);
  });
});

describe('the recommended website test', () => {
  const SITE = 'site-1';
  const seed = () => request(app).post('/ai/test-cases/seed-recommended').send({ workspaceId: WS });
  const chunk = (id: string, over: Record<string, unknown>) => ({
    workspace_id: WS, status: 'active', embedding: '[1]', source_type: 'web_page', source_id: `${SITE}:${id}`, title: null, source_url: null, metadata: { parent_source_id: SITE }, ...over,
  });
  const website = () => h.db.tables.ai_agent_test_cases.filter((c) => c.expected_source_type === 'web_page');
  beforeEach(() => {
    h.db.tables.workspaces = [{ id: WS, default_locale: 'en' }];
    h.db.tables.ai_data_sources = [{ id: SITE, workspace_id: WS, source_type: 'website', status: 'active', name: 'Site' }];
  });

  it('asks by the title of the page', async () => {
    h.db.tables.ai_knowledge_chunks = [chunk('a', { source_url: 'https://shop.example/a' }), chunk('b', { title: 'Shipping', source_url: 'https://shop.example/b' })];
    await seed();
    expect(website()).toMatchObject([{ input_message: 'Tell me about Shipping', expected_source_id: `${SITE}:b`, expected_source_url: 'https://shop.example/b' }]);
  });

  it('gives a test seeded without a title its question', async () => {
    h.db.tables.ai_knowledge_chunks = [chunk('b', { title: 'Shipping' })];
    h.db.tables.ai_agent_test_cases = [{ id: 'old', workspace_id: WS, input_message: 'Tell me about this page', expected_behavior: 'answer', expected_source_type: 'web_page', expected_source_id: `${SITE}:b`, metadata: { seeded: true } }];
    await seed();
    expect(website()).toMatchObject([{ id: 'old', input_message: 'Tell me about Shipping' }]);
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
