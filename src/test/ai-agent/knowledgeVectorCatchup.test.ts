// @vitest-environment node
/**
 * A file or a website read while the embedding provider was down is ready with
 * its text, and asks the worker for the pass that embeds what has no vector
 * (knowledgeIndex/sync.ts), once its job has let the source go. Nothing is
 * asked for when every chunk has its vector, nor for a text the provider
 * refuses for good. The worker, the crawler, the parser and the indexer are
 * the real ones.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiRuntimeError } from '../../../server/services/ai/runtimeClient';
import { KnowledgeTables } from './helpers/knowledgeTables';

const WS = 'ws-1';
const SOURCE = 'aaaaaaaa-0000-4000-8000-000000000001';
let db: KnowledgeTables;
let embedTexts: (texts: string[]) => Promise<number[][]>;
/** The status the source had when a pass was asked for. */
let asked: unknown[];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/services/storage/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/storage/index.js')>()),
  downloadFile: async () => ({ success: true, data: Buffer.from('Opening hours: every day from 9 to 18.') }),
}));
vi.mock('../../../server/services/ai-agent/crawler/safeCrawlFetch.js', () => ({
  safeCrawlFetch: async (url: string) => ({ ok: true, status: 200, finalUrl: url, html: `<html><body><p>${'Shipping and returns. '.repeat(20)}</p></body></html>` }),
}));
vi.mock('../../../server/services/ai-agent/crawler/robots.js', () => ({
  getRobotsRules: async () => ({ allow: [], disallow: [] }),
  isPathAllowedByRobots: () => true,
}));
vi.mock('../../../server/services/ai-agent/limits.js', () => ({
  resolveAiAgentDataLimits: async () => ({ limits: { ai_kb_max_pages: 50, ai_kb_max_depth: 3 } }),
}));
vi.mock('../../../server/services/ai-billing/runContext.js', () => ({ beginAiRunGuarded: async () => null }));
vi.mock('../../../server/services/ai-agent/embeddings/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/embeddings/index.js')>()),
  resolveEmbeddingProvider: async () => ({ name: 'fake', model: 'fake-2', dimensions: 2, scope: 'platform', embedTexts: (texts: string[]) => embedTexts(texts) }),
}));
vi.mock('../../../server/services/ai-agent/knowledgeIndex/kbEvents.js', () => ({
  enqueueKnowledgeBaseCatchup: async (_config: unknown, workspaceId: string) => {
    asked.push([workspaceId, db.table('ai_data_sources')[0].status]);
    return { ok: true, enqueued: 1 };
  },
}));
// The claim's filter is PostgREST's `or`; here the one job is taken when it waits.
vi.mock('../../../server/services/ai-agent/sourceJobs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/sourceJobs.js')>()),
  claimNextSourceSyncJob: async (_config: unknown, args: { workerId: string }) => (
    { ...Object.assign(db.table('ai_source_sync_jobs')[0], { status: 'running', locked_by: args.workerId }) }),
}));

import { processOne } from '../../../server/services/ai-agent/sourceWorker';

const vectors = () => db.table('ai_knowledge_chunks').map((c) => [c.status, !!c.embedding]);

beforeEach(() => { asked = []; });

describe.each([
  ['an uploaded file', 'file', 'file_ingest', { metadata: { storage_path: 'k', original_file_name: 'hours.txt', mime_type: 'text/plain' } }],
  ['a website', 'website', 'website_sync', { base_url: 'https://shop.example/' }],
] as const)('%s', (_what, sourceType, jobType, over) => {
  beforeEach(() => {
    db = new KnowledgeTables({
      ai_data_sources: [{ id: SOURCE, workspace_id: WS, source_type: sourceType, name: 'x', status: 'syncing', ...over }],
      ai_source_sync_jobs: [{ id: 'job', workspace_id: WS, source_id: SOURCE, job_type: jobType, status: 'queued', attempts: 1, max_attempts: 3 }],
      workspace_domains: [{ workspace_id: WS, domain: 'shop.example' }],
    });
  });

  it('read while the provider is down is ready with its text, and asks for its vectors', async () => {
    embedTexts = async () => { throw new Error('provider_unavailable'); };
    await processOne({} as never);
    expect(db.table('ai_data_sources')[0]).toMatchObject({ status: 'active', last_error: null });
    expect(vectors()).toEqual([['active', false]]);
    expect(asked).toEqual([[WS, 'active']]);
  });

  it('asks for nothing when it has them', async () => {
    embedTexts = async (texts) => texts.map(() => [0, 1]);
    await processOne({} as never);
    expect(vectors()).toEqual([['active', true]]);
    expect(asked).toEqual([]);
  });

  it('nor when the provider refuses its text for good', async () => {
    embedTexts = async (texts) => {
      if (texts[0] === 'Hello') return [[0, 1]];
      throw new AiRuntimeError('provider_error', 'refused', { providerStatus: 400, errorClass: 'bad_request' });
    };
    await processOne({} as never);
    expect(vectors()).toEqual([['active', false]]);
    expect(asked).toEqual([]);
  });
});
