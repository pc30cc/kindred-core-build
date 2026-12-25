// @vitest-environment node
/**
 * Reviewing a learned answer (POST /learning-candidates/:id/...): the route
 * says it is done only when it is. The candidate's new state and the
 * assistant's knowledge are both written, or the review answers 500, the
 * candidate stays where it was and what the assistant knew is still there.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeTables, type Row } from './helpers/knowledgeTables';

const WS = '11111111-1111-4111-8111-111111111111';
let db: KnowledgeTables;
let embedder: { embedTexts: () => Promise<number[][]>; [key: string]: unknown } | null = null;
/** The status the candidate had when the worker was asked for the missing vectors. */
let asked: unknown[] = [];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/routes/ai-agent/shared.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/routes/ai-agent/shared.js')>()),
  authorizeMember: async () => ({ userId: 'owner', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/ai-agent/knowledgeIndex/sync.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/knowledgeIndex/sync.js')>()),
  syncKnowledgeSource: async () => {},
}));
vi.mock('../../../server/services/ai-agent/embeddings/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/embeddings/index.js')>()),
  resolveEmbeddingProvider: async () => embedder,
}));
vi.mock('../../../server/services/ai-billing/runContext.js', () => ({ beginAiRunGuarded: async () => null }));
vi.mock('../../../server/services/ai-agent/knowledgeIndex/kbEvents.js', () => ({
  enqueueKnowledgeBaseCatchup: async (_config: unknown, workspaceId: string) => {
    asked.push([workspaceId, db.table('ai_agent_learning_candidates')[0].status]);
    return { ok: true, enqueued: 1 };
  },
}));
vi.mock('../../../server/services/billing/kbArticleQuota.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/billing/kbArticleQuota.js')>()),
  resolveKbArticleQuota: async () => ({ ok: true }),
}));

import '../../../server/lib/asyncErrors'; // as server/index.ts: a rejected handler answers 500
import { knowledgeRouter } from '../../../server/routes/ai-agent/knowledge';

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = {}; next(); });
app.use(knowledgeRouter);

const candidate = () => db.table('ai_agent_learning_candidates')[0];
const seed = (status: 'pending' | 'approved') => {
  db = new KnowledgeTables({
    ai_agent_learning_candidates: [{
      id: 'cand', workspace_id: WS, status, question_text: 'Do you ship abroad?', answer_text: 'No', locale: 'en', metadata: {},
    }],
  });
};
/** What the assistant can say from the learned answer. */
const learned = () => db.table('ai_knowledge_chunks')
  .filter((c) => c.source_type === 'learned_qna' && c.source_id === 'cand' && c.status === 'active')
  .map((c: Row) => String(c.content));

const approve = (answer = 'Yes, everywhere') => request(app).post('/learning-candidates/cand/approve').send({ final_answer: answer });
const edit = (answer: string) => request(app).patch('/learning-candidates/cand').send({ suggested_answer: answer });
const REVIEWS: Record<string, () => PromiseLike<request.Response>> = {
  approve: () => approve(),
  'convert to Q&A': () => request(app).post('/learning-candidates/cand/convert-to-qna').send({ answer: 'Yes' }),
  'convert to an article': () => request(app).post('/learning-candidates/cand/convert-to-kb').send({ answer: 'Yes' }),
  reject: () => request(app).post('/learning-candidates/cand/reject').send({}),
};

beforeEach(() => { seed('pending'); embedder = null; asked = []; });

describe('a learned answer', () => {
  it('approved, then approved again with another text: the assistant knows the last one only', async () => {
    expect((await approve()).body).toEqual({ ok: true, candidate_id: 'cand' });
    expect(candidate().status).toBe('approved');
    expect((await approve('Only in Europe')).status).toBe(200);
    expect(learned()).toHaveLength(1);
    expect(learned()[0]).toContain('Only in Europe');
  });

  it('approved or edited while the embedding provider is down is known by its words, and the worker is asked for its vector', async () => {
    embedder = { name: 'fake', model: 'fake-2', dimensions: 2, scope: 'platform', embedTexts: async () => { throw new Error('provider_unavailable'); } };
    expect((await approve()).status).toBe(200);
    expect(asked).toEqual([[WS, 'approved']]);
    expect((await edit('Only in Europe')).status).toBe(200);
    expect(asked).toHaveLength(2);
    expect(learned()[0]).toContain('Only in Europe');
    embedder.embedTexts = async () => [[0, 1]];
    expect((await edit('Everywhere again')).status).toBe(200);
    expect(asked).toHaveLength(2);
  });

  it.each(Object.entries(REVIEWS))('%s: a state that was not stored is not reported as done', async (_name, review) => {
    db.failOn.add('ai_agent_learning_candidates:update');
    const res = await review();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'candidate_update_failed' });
    expect(candidate().status).toBe('pending');
    // Nothing the next try would find as a duplicate or add a second time.
    expect(db.table('ai_agent_qna')).toEqual([]);
    expect(db.table('knowledge_base_articles')).toEqual([]);
    db.failOn.clear();
    expect((await review()).status).toBe(200);
  });

  it('approved while the index cannot be written: 500, and it stays pending for another try', async () => {
    db.failOn.add('ai_knowledge_chunks:upsert');
    const res = await approve();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'index_failed' });
    expect(candidate().status).toBe('pending');
  });

  it.each([['approved again', approve], ['edited', edit]])('%s while the index cannot be written: the answer it has stays', async (_name, change) => {
    await approve('Yes, everywhere');
    db.failOn.add('ai_knowledge_chunks:upsert');
    const res = await change('Only in Europe');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'index_failed' });
    expect(learned()).toHaveLength(1);
    expect(learned()[0]).toContain('Yes, everywhere');
    expect(candidate().suggested_answer).toBe('Yes, everywhere');
  });

  describe('converted to Q&A when that question is already there', () => {
    const entry = (over: Row = {}): Row => ({
      id: 'qna', workspace_id: WS, question: 'do you ship abroad', answer: 'No', locale: 'en', enabled: true, ...over,
    });
    const seedEntry = (over: Row = {}) => db.table('ai_agent_qna').push(entry(over));

    it('the reviewed answer replaces the old one, and the answer says so', async () => {
      seedEntry();
      const res = await REVIEWS['convert to Q&A']();
      expect(res.body).toMatchObject({ ok: true, qna_id: 'qna', deduped: true, answer_replaced: true });
      expect(db.table('ai_agent_qna')).toEqual([entry({ answer: 'Yes' })]);
    });

    it('a switched-off entry is used again', async () => {
      seedEntry({ answer: 'Yes', enabled: false });
      expect((await REVIEWS['convert to Q&A']()).body).toMatchObject({ answer_replaced: true });
      expect(db.table('ai_agent_qna')).toEqual([entry({ answer: 'Yes' })]);
    });

    it('the same answer changes nothing', async () => {
      seedEntry({ answer: 'Yes' });
      expect((await REVIEWS['convert to Q&A']()).body).toMatchObject({ deduped: true, answer_replaced: false });
    });

    it.each(['ai_agent_qna:update', 'ai_agent_learning_candidates:update'] as const)('%s fails: nothing is converted', async (op) => {
      seedEntry({ enabled: false });
      db.failOn.add(op);
      expect((await REVIEWS['convert to Q&A']()).status).toBe(500);
      expect(db.table('ai_agent_qna')).toEqual([entry({ enabled: false })]);
      expect(candidate().status).toBe('pending');
    });
  });
});
