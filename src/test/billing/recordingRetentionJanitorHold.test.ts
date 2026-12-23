// @vitest-environment node
/**
 * The retention janitor deletes a batch file by file, which takes as long as
 * the storage does. A recording put on legal hold, or given a longer
 * retention, after its batch was read is protected like any other: each one
 * is looked at again just before its file is deleted, and its row goes only
 * while it is still expired and not held (docs/CALL_RECORDING_RETENTION.md).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';

const storage = vi.hoisted(() => ({ deleted: [] as string[], onDelete: (_path: string) => {}, answer: (_path: string): { success: boolean; error?: string } => ({ success: true }) }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
vi.mock('../../../server/services/storage/index.js', () => ({
  deleteWithConfig: async (_config: unknown, path: string) => {
    storage.deleted.push(path);
    storage.onDelete(path);
    return storage.answer(path);
  },
}));
vi.mock('../../../server/services/calls/recordingStorageResolver.js', () => ({
  resolveRecordingStorageConfig: async () => ({ provider: 'local' }),
  RecordingStorageNotConfigured: class extends Error {},
}));

const { sweepRecordingRetention } = await import('../../../server/services/recordings/retentionJanitor.js');
const sweep = () => sweepRecordingRetention({} as never);
const ids = () => db.call_recordings.map((r) => r.id);
const recording = (id: string, over: Record<string, unknown> = {}) => ({
  id, call_session_id: 'c', workspace_id: 'w', storage_path: `${id}.mp4`, legal_hold: false, retention_policy: '30d',
  retention_expires_at: '2026-11-01T10:00:00.000Z', call_sessions: { workspace_id: 'w' }, ...over,
});
const row = (id: string) => db.call_recordings.find((r) => r.id === id)!;

beforeEach(() => {
  storage.deleted = [];
  storage.onDelete = () => {};
  storage.answer = () => ({ success: true });
  db.call_recordings = [recording('r1'), recording('r2'), recording('r3'), recording('r4', { legal_hold: true })];
});

describe('the retention janitor and a recording protected while it works', () => {
  it('deletes what is expired and not held, file and row', async () => {
    expect(await sweep()).toEqual({ scanned: 3, storage_deleted: 3, rows_deleted: 3, failures: 0 });
    expect(storage.deleted).toEqual(['r1.mp4', 'r2.mp4', 'r3.mp4']);
    expect(ids()).toEqual(['r4']);
  });

  it.each<[string, Record<string, unknown>]>([
    ['put on legal hold', { legal_hold: true }],
    ['given a longer retention', { retention_expires_at: '2099-01-01T00:00:00.000Z', retention_policy: 'override:exact' }],
    ['kept for good', { retention_expires_at: null, retention_policy: 'override:unlimited' }],
  ])('leaves the file and the row of one %s after the batch was read', async (_what, change) => {
    storage.onDelete = (path) => { if (path === 'r1.mp4') Object.assign(row('r2'), change); };
    expect(await sweep()).toEqual({ scanned: 3, storage_deleted: 2, rows_deleted: 2, failures: 0 });
    expect(storage.deleted).toEqual(['r1.mp4', 'r3.mp4']);
    expect(ids()).toEqual(['r2', 'r4']);
  });

  it('never deletes the row of one held while its own file was being deleted', async () => {
    storage.onDelete = (path) => { if (path === 'r2.mp4') row('r2').legal_hold = true; };
    expect(await sweep()).toMatchObject({ rows_deleted: 2, failures: 1 });
    expect(ids()).toEqual(['r2', 'r4']);
  });

  it('touches nothing it cannot look at again', async () => {
    const from = fakeClient.from;
    let reads = 0;
    const spy = vi.spyOn(fakeClient, 'from').mockImplementation((table: string) => {
      const b = from(table);
      const one = b.maybeSingle;
      b.maybeSingle = async () => (++reads === 1 ? { data: null, error: { message: 'connection lost' } as never } : one());
      return b;
    });
    try {
      expect(await sweep()).toMatchObject({ rows_deleted: 2, failures: 1 });
      expect(storage.deleted).toEqual(['r2.mp4', 'r3.mp4']);
      expect(ids()).toEqual(['r1', 'r4']);
    } finally { spy.mockRestore(); }
  });
});
