// @vitest-environment node
/**
 * The AI Overview says there is no knowledge only when the assistant has
 * nothing to answer from: a published help article it may use, an approved
 * learned answer, a Q&A, a file or a website each count, and a source that
 * was deleted or paused does not.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeTables, type Row } from './helpers/knowledgeTables';

const WS = 'ws-1';
let db: KnowledgeTables;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/services/ai-agent/settings.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/settings.js')>()),
  getOrCreateSettings: async () => ({ workspace_id: WS, enabled: true }),
}));

import { buildOverview } from '../../../server/services/ai-agent/overview';

const codes = async () => (await buildOverview({} as never, WS)).warnings.map((w) => w.code);

beforeEach(() => { db = new KnowledgeTables(); });

describe('the overview\'s warning about knowledge', () => {
  it('is there while there is nothing to answer from', async () => {
    expect(await codes()).toContain('no_knowledge_sources');
  });

  it.each<[string, string, Row]>([
    ['a published article', 'knowledge_base_articles', { status: 'published', used_by_ai: true }],
    ['an approved learned answer', 'ai_agent_learning_candidates', { status: 'approved' }],
    ['a Q&A', 'ai_agent_qna', { enabled: true }],
    ['a file', 'ai_data_sources', { status: 'active', source_type: 'file' }],
  ])('is not there with %s', async (_name, table, row) => {
    db.table(table).push({ id: 'x', workspace_id: WS, ...row });
    expect(await codes()).not.toContain('no_knowledge_sources');
  });

  it.each<[string, string, Row]>([
    ['a draft', 'knowledge_base_articles', { status: 'draft', used_by_ai: true }],
    ['an article the assistant may not use', 'knowledge_base_articles', { status: 'published', used_by_ai: false }],
    ['another workspace\'s article', 'knowledge_base_articles', { status: 'published', used_by_ai: true, workspace_id: 'ws-2' }],
    ['a deleted website', 'ai_data_sources', { status: 'deleted', source_type: 'website' }],
  ])('stays with %s', async (_name, table, row) => {
    db.table(table).push({ id: 'x', workspace_id: WS, ...row });
    expect(await codes()).toContain('no_knowledge_sources');
  });

  it('a deleted website is not said to wait for its first sync', async () => {
    db.table('ai_data_sources').push({ id: 'x', workspace_id: WS, status: 'deleted', source_type: 'website', name: 'Old', last_synced_at: null });
    expect(await codes()).not.toContain('website_not_synced');
  });

  it('a count that could not be read is not "no knowledge"', async () => {
    db.failOn.add('knowledge_base_articles:select');
    expect(await codes()).not.toContain('no_knowledge_sources');
  });
});
