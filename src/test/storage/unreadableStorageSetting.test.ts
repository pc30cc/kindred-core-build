// @vitest-environment node
/**
 * A storage setting that cannot be read is unknown, never "not set". The
 * default for an unset one is another storage than the one that holds the
 * files, so a deletion there would answer "gone" for a file nobody touched:
 *
 *   - a delete, an upload, a download and a listing fail, ask no provider and
 *     write no usage row;
 *   - workspace and account deletion do not take the storage for one that is
 *     not configured (which skips it), they try again;
 *   - a privacy erasure fails before the row that names the file goes;
 *   - "nothing configured" keeps meaning the local storage, whose own errors
 *     are failures too: only a file that is not there is already deleted.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/cacheBus.js')>()),
  publishCacheInvalidation: () => undefined,
}));
vi.mock('../../../server/services/notificationEmail/erasure.js', () => ({
  deleteNotificationJobsAboutConversations: async () => ({ count: 0, error: null }),
  deleteNotificationJobsOfUser: async () => ({ count: 0, error: null }),
}));
vi.mock('../../../server/services/storage/writerLease.js', () => ({
  withOwnerWriteLease: async (_c: unknown, _k: string, _id: string, _p: string, run: () => Promise<unknown>) => ({ ok: true, result: await run() }),
}));

const storage = await import('../../../server/services/storage/index.js');
const { workspaceStorageScopes } = await import('../../../server/services/storage/workspaceScopes.js');
const { userStorageScopes } = await import('../../../server/services/storage/userScopes.js');
const { runAnonymize } = await import('../../../server/services/privacy/anonymizer.js');
const { loadLiveKitConfig, invalidateLiveKitConfigCache } = await import('../../../server/services/calls/livekitConfig.js');

const config = {} as never;
const WS = randomUUID();
const USER = randomUUID();
const KEY = `workspace/${WS}/attachments/2026/a.png`;
const BUNNY = { key: 'default_storage_provider', value: { provider_name: 'bunny_storage', config: { api_key: 'k', storage_zone: 'zone' } } };

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.app_runtime_config = [BUNNY];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  invalidateLiveKitConfigCache();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const usageRows = () => state.db.inserts.filter((i) => i.table === 'storage_usage_logs');

describe('one file', () => {
  it('is deleted at the provider that is set', async () => {
    expect((await storage.deleteFile(config, WS, KEY)).success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(`https://storage.bunnycdn.com/zone/${KEY}`);
    expect(usageRows()).toHaveLength(1);
  });

  it.each(['app_runtime_config', 'provider_configs'])('is neither deleted nor stored elsewhere while %s cannot be read', async (table) => {
    state.db.failing.add(table);
    expect((await storage.deleteFile(config, WS, KEY)).success).toBe(false);
    expect((await storage.uploadFile(config, { workspaceId: WS, fileKey: KEY, data: Buffer.from('x'), contentType: 'image/png' })).success).toBe(false);
    expect((await storage.downloadFile(config, WS, KEY)).success).toBe(false);
    expect((await storage.listForOwner(config, { kind: 'workspace', workspaceId: WS })).success).toBe(false);
    expect(await storage.getFileUrl(config, WS, KEY)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(usageRows()).toHaveLength(0);
  });

  it("a person's own file too", async () => {
    state.db.failing.add('app_runtime_config');
    const result = await storage.deleteForOwner(config, { kind: 'user', userId: USER }, `users/${USER}/avatar/a.png`);
    expect(result).toMatchObject({ success: false, error: 'The storage settings could not be read' });
  });
});

describe('the deletion of a workspace or an account', () => {
  it('does not take an unread setting for a storage that is not configured', async () => {
    // The scopes are listed first, then each is resolved when its turn comes.
    const [attachment] = await workspaceStorageScopes(config, WS);
    const [ownFiles] = await userStorageScopes(config, USER);
    state.db.failing.add('app_runtime_config');
    await expect(attachment.resolve()).rejects.toThrow(/could not be read/);
    await expect(ownFiles.resolve()).rejects.toThrow(/could not be read/);
  });

  it('nor the recordings, whose storage is in the LiveKit settings', async () => {
    const recordings = (await workspaceStorageScopes(config, WS)).find((s) => s.name === 'livekit_recording')!;
    state.db.failing.add('app_runtime_config');
    await expect(recordings.resolve()).rejects.toThrow(/could not be read/);
  });

  it('a call goes on with the LiveKit settings read last', async () => {
    state.db.tables.app_runtime_config = [{ key: 'call_livekit_config', value: { enabled: true, api_key: 'k' } }];
    const known = await loadLiveKitConfig(config);
    expect(known.enabled).toBe(true);
    state.db.failing.add('app_runtime_config');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000);
    expect(await loadLiveKitConfig(config)).toEqual(known);
    await expect(loadLiveKitConfig(config, false, { strict: true })).rejects.toThrow(/could not be read/);
  });
});

describe('a privacy erasure', () => {
  const CHAT = randomUUID();
  const job = () => ({
    id: randomUUID(), workspace_id: WS, subject_type: 'contact', subject_id: 'c1', action: 'delete', scope: {},
    resolved_identity: { contact_ids: ['c1'], visitor_ids: [], emails: [] },
  }) as never;

  beforeEach(() => {
    state.db.tables.conversations = [{ id: CHAT, workspace_id: WS, contact_id: 'c1' }];
    state.db.tables.contacts = [{ id: 'c1', workspace_id: WS, name: 'n' }];
    state.db.tables.conversation_attachments = [{ id: 'a1', workspace_id: WS, conversation_id: CHAT, uploaded_by_type: 'visitor', storage_path: KEY }];
  });

  it('deletes the file, then its row', async () => {
    const summary = await runAnonymize(config, job());
    expect(summary.attachments_deleted).toBe(1);
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['DELETE']);
    expect(state.db.tables.conversation_attachments).toHaveLength(0);
  });

  it('fails while the file cannot be deleted, and keeps the row and the link to the chat', async () => {
    state.db.failing.add('app_runtime_config');
    await expect(runAnonymize(config, job())).rejects.toThrow(/could not be deleted/);
    state.db.failing.clear();
    fetchMock.mockImplementation(async () => new Response(null, { status: 503 }));
    await expect(runAnonymize(config, job())).rejects.toThrow(/could not be deleted/);
    expect(state.db.tables.conversation_attachments).toHaveLength(1);
    expect(state.db.tables.conversations[0].contact_id).toBe('c1');
  });

  it('a file that is gone already, or a key that names none, does not hold it up', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 404 }));
    state.db.tables.conversation_attachments.push({ ...state.db.tables.conversation_attachments[0], id: 'a2', storage_path: 'elsewhere/a.png' });
    expect((await runAnonymize(config, job())).attachments_deleted).toBe(2);
    expect(state.db.tables.conversation_attachments).toHaveLength(0);
  });
});

describe('the local storage', () => {
  it('a file that is not there is already deleted; one that stays is a failure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-'));
    try {
      const local = { provider: 'local', localPath: dir };
      expect((await storage.deleteWithConfig(local, 'workspace/x/none.png')).success).toBe(true);
      expect(await storage.listWithConfig(local, 'workspace/x/')).toMatchObject({ success: true, keys: [] });
      fs.mkdirSync(path.join(dir, 'workspace/x/a.png'), { recursive: true });
      expect((await storage.deleteWithConfig(local, 'workspace/x/a.png')).success).toBe(false);
      fs.symlinkSync('round', path.join(dir, 'workspace/round')); // a folder no read ever opens
      expect((await storage.listWithConfig(local, 'workspace/round/')).success).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
