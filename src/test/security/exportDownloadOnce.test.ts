// @vitest-environment node
/**
 * The two exports a workspace downloads through a single-use token: the
 * privacy export (routes/privacy.ts) and the export of locked data
 * (services/billing/locks/exportWorker.ts).
 *
 *   - the token is spent before the file is read, so one token reads one file
 *     however many requests carry it;
 *   - a file that could not be read is not counted as a download;
 *   - what the storage answers is read up to the length the export has;
 *   - the row forgets the file only once the file is gone: one that could not
 *     be deleted stays with the expiry sweep.
 *
 * The real routers, resolver and storage layer run; the database is in
 * memory and `fetch` answers for the workspace's own S3 storage.
 */
import { randomUUID, createHash } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));

const { privacyRouter } = await import('../../../server/routes/privacy.js');
const { readLockExportArtifact } = await import('../../../server/services/billing/locks/exportWorker.js');

const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/privacy', privacyRouter);

const WS = randomUUID();
const JOB = randomUUID();
const FILE = Buffer.from('the exported zip');
const KEY = `workspace/${WS}/exports/privacy/${JOB}.zip`;
const sha = (token: string) => createHash('sha256').update(token).digest('hex');

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const calls = (method: string) => fetchMock.mock.calls.filter(([, init]) => init.method === method).length;

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.provider_configs = [{
    workspace_id: WS, provider_type: 'privacy_export_storage', is_active: true, provider_name: 's3',
    config: { endpoint: 'https://93.184.216.34', bucket: 'exports', access_key_id: 'a', secret_access_key: 's' },
  }];
  state.db.tables.privacy_jobs = [{
    id: JOB, workspace_id: WS, actor_user_id: randomUUID(), subject_type: 'contact', subject_id: 'c', action: 'export', status: 'completed',
    artifact_path: KEY, artifact_storage_key: KEY, artifact_storage_provider: 's3', artifact_size_bytes: FILE.length, artifact_hash: 'h',
    download_count: 0, download_token_hash: sha('token'), expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  }];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_url, init) => (init.method === 'GET' ? new Response(FILE) : new Response(null, { status: 204 })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

const job = () => state.db.tables.privacy_jobs[0];
const download = (token = 'token') => request(app).get(`/api/privacy/exports/${JOB}/download`).query({ token });

describe('the privacy export', () => {
  it('is streamed, deleted and forgotten', async () => {
    const res = await download().buffer(true).parse((r, cb) => { const parts: Buffer[] = []; r.on('data', (c: Buffer) => parts.push(c)); r.on('end', () => cb(null, Buffer.concat(parts))); });
    expect(res.status).toBe(200);
    expect((res.body as Buffer).equals(FILE)).toBe(true);
    expect(calls('DELETE')).toBe(1);
    expect(job()).toMatchObject({ download_count: 1, download_token_hash: null, artifact_path: null, artifact_storage_key: null });
    expect(state.db.tables.storage_usage_logs).toHaveLength(1);
  });

  it('one token reads the file once, however many requests carry it', async () => {
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => download()));
    expect(answers.map((a) => a.status).filter((s) => s === 200)).toHaveLength(1);
    expect(calls('GET')).toBe(1);
  });

  it('an answer longer than the export is not the export, and is not counted as a download', async () => {
    fetchMock.mockImplementation(async () => new Response(Buffer.alloc(FILE.length + 1)));
    expect((await download()).status).toBe(410);
    expect(job()).toMatchObject({ download_count: 0, download_token_hash: null, artifact_storage_key: KEY });
  });

  it('a file that could not be deleted stays with the expiry sweep', async () => {
    fetchMock.mockImplementation(async (_url, init) => (init.method === 'GET' ? new Response(FILE) : new Response('busy', { status: 503 })));
    expect((await download()).status).toBe(200);
    expect(job()).toMatchObject({ download_count: 1, artifact_path: KEY, artifact_storage_key: KEY });
    expect(state.db.tables.storage_usage_logs ?? []).toHaveLength(0);
  });
});

describe('the export of locked data', () => {
  const row = { workspace_id: WS, artifact_storage_provider: 's3', artifact_storage_key: KEY, artifact_size_bytes: FILE.length } as never;

  it('is read up to its own length', async () => {
    expect((await readLockExportArtifact({} as never, row))?.equals(FILE)).toBe(true);
    fetchMock.mockImplementation(async () => new Response(Buffer.alloc(FILE.length + 1)));
    expect(await readLockExportArtifact({} as never, row)).toBeNull();
  });
});
