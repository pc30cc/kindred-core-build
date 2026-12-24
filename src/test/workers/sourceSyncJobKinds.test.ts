// @vitest-environment node
/**
 * Which jobs of ai_source_sync_jobs a source-sync container claims.
 *
 * The queue holds website syncs and uploaded AI files. `source-sync` is the
 * one kind the deployment docs name for it, so it takes both; `file-ingest`
 * is the dedicated container for files alone.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

const { processOne } = vi.hoisted(() => ({
  processOne: vi.fn(async (_config: unknown, _opts: { jobTypes?: string[] }) => ({ processed: false })),
}));
vi.mock('../../../server/services/ai-agent/sourceWorker', () => ({
  processOne,
  getWorkerInfo: () => ({ workerId: 'w', lockTtlSeconds: 180 }),
}));
vi.mock('../../../server/db/index', () => ({
  workerDatabaseConfig: () => ({ supabaseUrl: '', supabaseServiceRoleKey: '', signingSecret: 's' }),
}));

import { buildConfig, sourceJobTypesFor, startSourceSyncWorker } from '../../../worker/source-sync/index';

describe('source-sync worker: its configuration', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const names = ['AI_RUNTIME_URL', 'AI_RUNTIME_INTERNAL_SECRET', 'PLUGIN_SECRETS_MASTER_KEY'];

  it('reads the AI Runtime and the key of the stored provider keys, as the backend does', () => {
    vi.stubEnv(names[0], ' https://ai.example.com/ ');
    vi.stubEnv(names[1], 'runtime-value');
    vi.stubEnv(names[2], 'master-value');
    expect(buildConfig()).toMatchObject({
      aiRuntimeBaseUrl: 'https://ai.example.com', aiRuntimeInternalSecret: 'runtime-value', pluginSecretsMasterKey: 'master-value',
    });
  });

  it('starts without them', () => {
    for (const name of names) vi.stubEnv(name, '');
    const config = buildConfig();
    expect([config.aiRuntimeBaseUrl, config.aiRuntimeInternalSecret, config.pluginSecretsMasterKey]).toEqual([undefined, undefined, undefined]);
  });
});

const EVERY_TYPE = ['website_sync', 'website_rebuild', 'file_ingest'];

describe('source-sync worker: the job types of a WORKER_KIND', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('a container started with WORKER_KIND=source-sync asks the queue for uploaded files too', async () => {
    vi.useFakeTimers();
    vi.stubEnv('WORKER_KIND', 'source-sync');
    vi.stubEnv('AI_SOURCE_JOB_TYPES', '');
    vi.spyOn(process, 'on').mockReturnValue(process);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    startSourceSyncWorker();
    await vi.advanceTimersByTimeAsync(1500);
    expect(processOne).toHaveBeenCalled();
    expect(processOne.mock.calls[0][1].jobTypes).toEqual(EVERY_TYPE);
  });

  it('source-sync takes website syncs and uploaded files', () => {
    expect(sourceJobTypesFor('source-sync', '')).toEqual(EVERY_TYPE);
    expect(sourceJobTypesFor(undefined, undefined)).toEqual(EVERY_TYPE);
  });

  it('file-ingest takes files only, also next to other kinds', () => {
    expect(sourceJobTypesFor('file-ingest', '')).toEqual(['file_ingest']);
    expect(sourceJobTypesFor(' File-Ingest , channels', '')).toEqual(['file_ingest']);
  });

  it('a list with source-sync, and "all", leave nothing in the queue', () => {
    expect(sourceJobTypesFor('intelligence,source-sync,regression-runner', '')).toEqual(EVERY_TYPE);
    expect(sourceJobTypesFor('file-ingest,source-sync', '')).toEqual(EVERY_TYPE);
    expect(sourceJobTypesFor('all', '')).toBeUndefined();
  });

  it('AI_SOURCE_JOB_TYPES decides when it is set, and its "all" means no filter', () => {
    expect(sourceJobTypesFor('source-sync', 'website_sync, website_rebuild')).toEqual(['website_sync', 'website_rebuild']);
    expect(sourceJobTypesFor('source-sync', 'all')).toBeUndefined();
  });
});
