// @vitest-environment node
/**
 * GET /qna: every Q&A entry of the workspace can be reached, a page at a
 * time, by its language or by a text in it. What the assistant answers from
 * is what the panel can find, correct and delete.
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
  authorizeMember: async () => ({ userId: 'member', isAdmin: false, role: 'agent' }),
}));

import { knowledgeRouter } from '../../../server/routes/ai-agent/knowledge';

const app = express();
app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = {}; next(); });
app.use(knowledgeRouter);

const list = (query: Record<string, string | number> = {}) => request(app).get('/qna').query({ workspaceId: WS, ...query });
const questions = (res: request.Response) => (res.body.items as Row[]).map((r) => r.question);

/** 1,200 entries of six imports: the 200 of one import have one created_at. */
const entry = (n: number): Row => ({
  id: `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`,
  workspace_id: WS, question: `Question ${n}`, answer: `Answer ${n}`, locale: n % 2 ? 'fa' : 'en', enabled: n >= 10,
  created_at: new Date(Date.UTC(2026, 0, 1 + Math.floor(n / 200))).toISOString(),
});

beforeEach(() => {
  db = new KnowledgeTables({
    ai_agent_qna: [
      ...Array.from({ length: 1200 }, (_, n) => entry(n)),
      { ...entry(5000), id: 'other', workspace_id: 'another-workspace', question: 'Question of another workspace' },
    ],
  });
});

describe('the Q&A list', () => {
  it('without a page: the newest 500, and how many there are', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(questions(res)).toHaveLength(500);
    expect(questions(res)[0]).toBe('Question 1199');
    expect(res.body).toMatchObject({ total: 1200, counts: { all: 1200, enabled: 1190 } });
  });

  it('page by page: every entry once, the oldest last', async () => {
    const seen: unknown[] = [];
    for (let offset = 0; offset < 1200; offset += 350) seen.push(...questions(await list({ offset, limit: 350 })));
    expect(seen).toHaveLength(1200);
    expect(new Set(seen).size).toBe(1200);
    expect(seen.at(-1)).toBe('Question 0');
  });

  it('a page past the end is an empty one: entries were deleted meanwhile', async () => {
    const res = await list({ q: 'answer 119', offset: 100 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], total: 11, counts: { all: 1200, enabled: 1190 } }); // 119, 1190-1199
  });

  it('a text finds an entry of any age, in its question or its answer', async () => {
    expect(questions(await list({ q: 'question 7 ' }))).toContain('Question 7');
    const res = await list({ q: 'ANSWER 11', limit: 5 });
    expect(questions(res)).toEqual([1199, 1198, 1197, 1196, 1195].map((n) => `Question ${n}`));
    expect(res.body).toMatchObject({ total: 111, counts: { all: 1200 } }); // 11, 110-119, 1100-1199
    expect(questions(await list({ q: 'another workspace' }))).toEqual([]);
  });

  it('characters of the filter syntax are looked for, not read as it', async () => {
    db.table('ai_agent_qna').push(
      { ...entry(1), id: 'a', question: 'Is it 50% off (today, only)?' },
      { ...entry(1), id: 'b', question: 'C:\\temp *.txt "quoted"' },
    );
    expect(questions(await list({ q: '50% off (today, only)' }))).toEqual(['Is it 50% off (today, only)?']);
    expect(questions(await list({ q: '\\temp *.txt "quoted"' }))).toEqual(['C:\\temp *.txt "quoted"']);
  });

  it('Arabic letters, half spaces, vowel marks and any digits find the same words', async () => {
    db.table('ai_agent_qna').push(
      { ...entry(1), id: 'a', question: 'هزینهٔ ارسال چقدر است؟', answer: 'برای پیگیری، می‌توانید با شمارهٔ ۲۱۵ تماس بگیرید' },
      { ...entry(1), id: 'b', question: 'İade koşulları', answer: 'كتاب الشحن (٣٠ يوم) [a^b]' },
    );
    const found = async (q: string) => ((await list({ q })).body.items as Row[]).map((r) => r.id);
    for (const q of ['پيگيري', 'هزینه ارسال', 'هزينه‌ٔ  '.trim(), 'میتوانید', 'شماره 215', '٢١٥ تماس']) expect([q, await found(q)]).toEqual([q, ['a']]);
    for (const q of ['iade', 'İADE', 'کتاب', '(30 یوم) [a^b]']) expect([q, await found(q)]).toEqual([q, ['b']]);
    expect(await found('هزینه‌ها')).toEqual([]);
    // Only a joiner: nothing to look for, so the whole list.
    expect((await list({ q: '\u200c' })).body.total).toBe(1202);
  });

  it('of one language', async () => {
    const res = await list({ locale: 'fa', limit: 2 });
    expect(questions(res)).toEqual(['Question 1199', 'Question 1197']);
    expect(res.body.total).toBe(600);
  });

  it.each([['limit', '0'], ['limit', '99999'], ['limit', 'x'], ['offset', '-1'], ['offset', '1e9']])('%s=%s stays within its bounds', async (name, value) => {
    const res = await list({ [name]: value });
    expect(res.status).toBe(200);
    expect(questions(res)[0]).toBe('Question 1199');
    expect(questions(res).length).toBeLessThanOrEqual(500);
  });

  it('a count that cannot be read is a failed list', async () => {
    db.failOn.add('ai_agent_qna:select');
    expect((await list()).status).toBe(500);
  });
});
