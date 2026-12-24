// @vitest-environment node
/**
 * An uploaded file is ready for the assistant once its text is in the index
 * (server/services/ai-agent/files/fileIngestion.ts). When its chunks could
 * not be written the file says so and its job is queued again, as many times
 * as a job is tried. Only the stored file and the embeddings are stood in
 * for; the worker, the parser and the indexer are the real ones.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeTables } from './helpers/knowledgeTables';

const WS = 'ws-1';
const FILE = 'aaaaaaaa-0000-4000-8000-000000000001';
let db: KnowledgeTables;
let stored: Buffer;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/services/storage/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/storage/index.js')>()),
  downloadFile: async () => ({ success: true, data: stored }),
}));
vi.mock('../../../server/services/ai-agent/embeddings/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/embeddings/index.js')>()),
  resolveEmbeddingProvider: async () => null,
}));
// The claim's filter is PostgREST's `or`; here the one job is taken when it waits.
vi.mock('../../../server/services/ai-agent/sourceJobs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/sourceJobs.js')>()),
  claimNextSourceSyncJob: async (_config: unknown, args: { workerId: string }) => {
    const job = db.table('ai_source_sync_jobs')[0];
    if (job.status !== 'queued') return null;
    return { ...Object.assign(job, { status: 'running', locked_by: args.workerId, attempts: Number(job.attempts) + 1 }) };
  },
}));

import { processOne } from '../../../server/services/ai-agent/sourceWorker';

const file = () => db.table('ai_data_sources')[0];
const job = () => db.table('ai_source_sync_jobs')[0];
const known = () => db.table('ai_knowledge_chunks').filter((c) => c.status === 'active').map((c) => String(c.content));

beforeEach(() => {
  stored = Buffer.from('Opening hours: every day from 9 to 18.');
  db = new KnowledgeTables({
    ai_data_sources: [{
      id: FILE, workspace_id: WS, source_type: 'file', name: 'hours.txt', status: 'syncing',
      metadata: { storage_path: 'k', original_file_name: 'hours.txt', mime_type: 'text/plain' },
    }],
    ai_source_sync_jobs: [{
      id: 'job', workspace_id: WS, source_id: FILE, job_type: 'file_ingest', status: 'queued', attempts: 0, max_attempts: 3,
    }],
  });
});

describe('an uploaded file whose chunks cannot be written', () => {
  it('is failed, not ready, and is read again with the next job run', async () => {
    db.failOn.add('ai_knowledge_chunks:upsert');
    await processOne({} as never);
    expect(file()).toMatchObject({ status: 'failed', last_error: 'index_failed' });
    expect(job()).toMatchObject({ status: 'queued', last_error: 'index_failed', attempts: 1 });

    db.failOn.clear();
    await processOne({} as never);
    expect(file()).toMatchObject({ status: 'active', last_error: null });
    expect(job()).toMatchObject({ status: 'completed', attempts: 2 });
    expect(known()).toEqual(['Opening hours: every day from 9 to 18.']);
  });

  it('is tried as often as a job is, then stays failed', async () => {
    db.failOn.add('ai_knowledge_chunks:upsert');
    for (let i = 0; i < 4; i += 1) await processOne({} as never);
    expect(job()).toMatchObject({ status: 'failed', attempts: 3 });
    expect(file()).toMatchObject({ status: 'failed', last_error: 'index_failed' });
  });
});
