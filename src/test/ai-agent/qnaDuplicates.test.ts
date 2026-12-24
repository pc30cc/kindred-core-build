// @vitest-environment node
/**
 * A Q&A question is in a workspace once per language: added by hand, edited,
 * imported from a file or made from a learned answer. The check reads every
 * entry the workspace has, past the data layer's rows per read (1000), and
 * when they cannot be read nothing is written: unseen is not absent.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeTables, type Row } from './helpers/knowledgeTables';

const WS = '11111111-1111-4111-8111-111111111111';
let db: KnowledgeTables;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/routes/ai-agent/shared.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/routes/ai-agent/shared.js')>()),
  authorizeMember: async () => ({ userId: 'owner', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/ai-agent/knowledgeIndex/sync.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/knowledgeIndex/sync.js')>()),
  syncKnowledgeSource: async () => {},
}));

import '../../../server/lib/asyncErrors'; // as server/index.ts: a rejected handler answers 500
import { knowledgeRouter } from '../../../server/routes/ai-agent/knowledge';

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = {}; next(); });
app.use(knowledgeRouter);

const qna = () => db.table('ai_agent_qna');
const entryId = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** 1,200 entries; the last ones are past the first read. */
const entry = (n: number): Row => ({
  id: entryId(n), workspace_id: WS, question: `Question number ${n}`, answer: `Answer ${n}`, locale: 'en', enabled: true,
});
const LAST = 1199;

const WAYS: Record<string, (question: string) => PromiseLike<request.Response>> = {
  'added by hand': (question) => request(app).post('/qna').send({ workspaceId: WS, question, answer: 'A', locale: 'en' }),
  edited: (question) => request(app).patch(`/qna/${entryId(0)}`).send({ question }),
};

beforeEach(() => {
  db = new KnowledgeTables({
    ai_agent_qna: Array.from({ length: LAST + 1 }, (_, n) => entry(n)),
    ai_agent_learning_candidates: [{
      id: 'cand', workspace_id: WS, status: 'pending', question_text: `Question number ${LAST}`, answer_text: 'B', locale: 'en', metadata: {},
    }],
  });
});

describe('Q&A: one entry per question and language', () => {
  it.each(Object.entries(WAYS))('%s: a question past the first thousand entries is a duplicate', async (_name, send) => {
    const res = await send(`Question number ${LAST}?`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'duplicate_qna', existing_id: entryId(LAST) });
    expect(qna()).toHaveLength(LAST + 1);
  });

  it('imported again: every entry of the file is skipped', async () => {
    const res = await request(app).post('/qna/bulk').send({
      workspaceId: WS,
      items: [LAST - 1, LAST].map((n) => ({ question: `Question number ${n}`, answer: 'A' })).concat({ question: 'A new one', answer: 'A' }),
    });
    expect(res.body).toMatchObject({ created: 1, skipped: 2, errors: 0 });
    expect(qna()).toHaveLength(LAST + 2);
  });

  it('a learned answer joins the entry that is there', async () => {
    const res = await request(app).post('/learning-candidates/cand/convert-to-qna').send({});
    expect(res.body).toMatchObject({ ok: true, qna_id: entryId(LAST), deduped: true });
    expect(qna()).toHaveLength(LAST + 1);
  });

  it.each([
    ...Object.entries(WAYS),
    ['imported', () => request(app).post('/qna/bulk').send({ workspaceId: WS, items: [{ question: 'New', answer: 'A' }] })] as const,
    ['a learned answer', () => request(app).post('/learning-candidates/cand/convert-to-qna').send({})] as const,
  ])('%s: entries that cannot be read answer 500 and write nothing', async (_name, send) => {
    // The edit reads its own entry first; only the list of questions fails.
    const before = JSON.stringify(qna());
    db.failReadsOfMany.add('ai_agent_qna');
    expect((await send('A question nobody asked')).status).toBe(500);
    expect(JSON.stringify(qna())).toBe(before);
    expect(db.table('ai_agent_learning_candidates')[0].status).toBe('pending');
  });
});
