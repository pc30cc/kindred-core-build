// @vitest-environment node
/**
 * "Embedded" next to "active" is the part of the knowledge the assistant
 * answers from that has its embedding: retired chunks (stale, deleted) keep
 * their vectors and are in neither number, on the overview, the training page
 * and the index status alike.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeTables, type Row } from './helpers/knowledgeTables';

const WS = 'ws-1';
let db: KnowledgeTables;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/services/ai-agent/embeddings/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/embeddings/index.js')>()),
  resolveEmbeddingProvider: async () => null,
}));

import { getKnowledgeIndexStatus } from '../../../server/services/ai-agent/knowledgeIndex/sync';
import { buildOverview } from '../../../server/services/ai-agent/overview';
import { buildTrainOverview } from '../../../server/services/ai-agent/train';

const chunk = (status: string, embedded: boolean, workspace = WS): Row => ({
  id: `${workspace}-${status}-${embedded}-${Math.random()}`, workspace_id: workspace, source_type: 'qna', locale: 'en', status,
  embedding: embedded ? '[0.1]' : null, embedding_provider: null, updated_at: null,
});

const PAGES = {
  'the overview': async () => {
    const { counts, warnings } = await buildOverview({} as never, WS);
    return { active: counts.activeChunks, embedded: counts.embeddedChunks, warnings: warnings.map((w) => w.code) };
  },
  'the training page': async () => {
    const { counts, warnings } = await buildTrainOverview({} as never, WS);
    return { active: counts.activeChunks, embedded: counts.embeddedChunks, warnings: warnings.map((w) => w.code) };
  },
};

beforeEach(() => {
  db = new KnowledgeTables({
    ai_knowledge_chunks: [
      chunk('active', true), chunk('active', false), chunk('active', false),
      ...Array.from({ length: 5 }, () => chunk('deleted', true)), chunk('stale', true), chunk('active', true, 'ws-2'),
    ],
  });
});

describe('embedded chunks', () => {
  it.each(Object.entries(PAGES))('%s counts the active ones', async (_name, read) => {
    expect(await read()).toMatchObject({ active: 3, embedded: 1 });
  });

  it('the index status counts the active ones', async () => {
    expect(await getKnowledgeIndexStatus({} as never, WS)).toMatchObject({
      activeChunks: 3, embeddedChunks: 1, staleChunks: 1, deletedChunks: 5,
    });
  });

  it.each(Object.entries(PAGES))('%s warns when only retired chunks are embedded', async (_name, read) => {
    for (const row of db.table('ai_knowledge_chunks')) if (row.status === 'active') row.embedding = null;
    expect((await read()).warnings).toContain('no_embedded_chunks');
  });
});
