// @vitest-environment node
/**
 * POST /api/ai-agent/topics (server/routes/ai-agent/automation.ts): a topic's
 * slug is made from its name in the name's own letters, so a Persian name has
 * one too, and a second topic of the same name gets a number. The table keeps
 * one topic per workspace and slug (uq_ai_topics_workspace_slug).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

type Row = { workspace_id: string; slug: string; name: string };
const db = vi.hoisted(() => ({ topics: [] as Row[], hiddenFromReads: [] as string[] }));

const DUPLICATE = { code: '23505', message: 'duplicate key value violates unique constraint "uq_ai_topics_workspace_slug"' };

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      let ws = '';
      let row: Row | null = null;
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (_c: string, v: string) => { ws = v; return q; },
        insert: (r: Row) => { row = r; return q; },
        single: async () => {
          if (db.topics.some((t) => t.workspace_id === row!.workspace_id && t.slug === row!.slug)) return { data: null, error: DUPLICATE };
          db.topics.push(row!);
          return { data: row, error: null };
        },
        then: (res: (v: unknown) => unknown) => res({
          data: db.topics.filter((t) => t.workspace_id === ws && !db.hiddenFromReads.includes(t.slug)), error: null,
        }),
      };
      return q;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u-1', role: 'owner', isAdmin: false }),
}));

const { automationRouter } = await import('../../../server/routes/ai-agent/automation.js');

const app = express();
app.use(express.json());
app.use('/ai', automationRouter);

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const create = async (name: string, extra: Record<string, unknown> = {}) => {
  const r = await request(app).post('/ai/topics').send({ workspaceId: WS, name, ...extra });
  return { status: r.status, slug: r.body.item?.slug, error: r.body.error };
};

beforeEach(() => { db.topics = []; db.hiddenFromReads = []; });

describe('a topic\'s slug', () => {
  it('is in the letters of the name', async () => {
    expect(await create('گارانتی محصولات')).toMatchObject({ status: 201, slug: 'گارانتی-محصولات' });
    expect(await create('ارسال و تحویل')).toMatchObject({ status: 201, slug: 'ارسال-و-تحویل' });
    expect(await create('İade / Değişim')).toMatchObject({ status: 201, slug: 'iade-değişim' });
    expect(await create('Warranty & Repairs')).toMatchObject({ status: 201, slug: 'warranty-repairs' });
    // A name with no letter at all.
    expect(await create('***')).toMatchObject({ status: 201, slug: 'topic' });
    expect(await create('؟؟')).toMatchObject({ status: 201, slug: 'topic-2' });
  });

  it('is numbered when another topic of the workspace has it', async () => {
    db.topics.push({ workspace_id: OTHER, slug: 'ارسال', name: 'x' });
    expect(await create('ارسال')).toMatchObject({ status: 201, slug: 'ارسال' });
    expect(await create('ارسال')).toMatchObject({ status: 201, slug: 'ارسال-2' });
    // Taken by a request that ran at the same moment.
    db.topics.push({ workspace_id: WS, slug: 'ارسال-3', name: 'x' });
    db.hiddenFromReads = ['ارسال-3'];
    expect(await create('ارسال')).toMatchObject({ status: 201, slug: 'ارسال-4' });
  });

  it('chosen by the caller is used, or refused when it is taken', async () => {
    expect(await create('A', { slug: 'mine' })).toMatchObject({ status: 201, slug: 'mine' });
    expect(await create('B', { slug: 'mine' })).toMatchObject({ status: 409, error: 'topic_slug_taken' });
  });
});
