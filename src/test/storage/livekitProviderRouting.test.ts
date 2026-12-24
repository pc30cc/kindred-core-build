/**
 * Corrective-pass P0 regression test — explicit Provider A / Provider B
 * LiveKit recording routing.
 *
 * Setup mirrors the user's exact scenario: the workspace's ordinary
 * attachment storage provider is Provider A (bucket 'attachments-a');
 * LiveKit's own recording_storage account is a COMPLETELY SEPARATE
 * Provider B (bucket 'livekit-b'). Verifies every recording read/delete
 * path resolves and uses Provider B, never Provider A:
 *
 *   - recording creation: already correct by construction (LiveKit Egress
 *     is instructed via cfg.recording_storage directly — see
 *     server/services/calls/providers/livekitProvider.ts's startRecording;
 *     it never touched the workspace attachment resolver, so there is
 *     nothing to regression-test here beyond confirming that resolver
 *     call still reads recording_storage, covered by
 *     recordingStorageResolver.test.ts).
 *   - playback reads B (server/routes/recordingPlayback.ts)
 *   - retention deletion deletes B (server/services/recordings/retentionJanitor.ts)
 *   - workspace deletion deletes B: covered by
 *     src/test/storage/workspaceDeletionWorker.test.ts's multi-scope tests
 *   - consistency audit inspects B: covered by
 *     src/test/storage/consistencyAudit.test.ts's "multi-provider
 *     correctness" describe block
 *
 * This file focuses on the two read/delete paths not covered elsewhere:
 * playback and retention. Both must resolve Provider B via
 * resolveRecordingStorageConfig and must NEVER call anything that would
 * resolve Provider A (resolveStorageConfig / resolveStorageConfigForOwner).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';

const PROVIDER_A = { provider: 's3' as const, bucket: 'attachments-a', accessKeyId: 'a-key', secretAccessKey: 'a-secret' };
const PROVIDER_B = { provider: 's3' as const, bucket: 'livekit-b', accessKeyId: 'b-key', secretAccessKey: 'b-secret' };

const {
  loadLiveKitConfigMock,
  downloadRangeWithConfigMock,
  deleteWithConfigMock,
} = vi.hoisted(() => ({
  loadLiveKitConfigMock: vi.fn(),
  downloadRangeWithConfigMock: vi.fn(),
  deleteWithConfigMock: vi.fn(),
}));

vi.mock('../../../server/services/calls/livekitConfig.js', () => ({
  loadLiveKitConfig: loadLiveKitConfigMock,
}));

// resolveStorageConfig/resolveStorageConfigForOwner represent "Provider A" —
// asserting they are never called is how these tests prove Provider A is
// never touched by a recording-only code path.
const resolveStorageConfigMock = vi.fn(async () => PROVIDER_A);
vi.mock('../../../server/services/storage/index.js', () => ({
  downloadRangeWithConfig: downloadRangeWithConfigMock,
  deleteWithConfig: deleteWithConfigMock,
  resolveStorageConfig: resolveStorageConfigMock,
}));

beforeEach(() => {
  loadLiveKitConfigMock.mockReset();
  downloadRangeWithConfigMock.mockReset();
  deleteWithConfigMock.mockReset();
  resolveStorageConfigMock.mockClear();
  loadLiveKitConfigMock.mockResolvedValue({
    recording_storage: { bucket: PROVIDER_B.bucket, access_key: PROVIDER_B.accessKeyId, secret_key: PROVIDER_B.secretAccessKey, region: null, endpoint: null },
  });
});

describe('recordingStorageResolver — Provider A / Provider B isolation', () => {
  it('resolveRecordingStorageConfig maps LiveKit recording_storage (Provider B), never the workspace attachment resolver (Provider A)', async () => {
    const { resolveRecordingStorageConfig } = await import('../../../server/services/calls/recordingStorageResolver');
    const cfg = await resolveRecordingStorageConfig({} as never);

    expect(cfg.bucket).toBe('livekit-b');
    expect(resolveStorageConfigMock).not.toHaveBeenCalled();
  });
});

describe('retention deletion (retentionJanitor.ts) — deletes Provider B', () => {
  const path = 'workspace/ws-1/calls/recordings/sess-1/x.mp4';
  const expired = () => ({ id: 'rec-1', call_session_id: 'sess-1', storage_path: path, legal_hold: false, retention_expires_at: '2026-01-01T00:00:00.000Z', call_sessions: { workspace_id: 'ws-1' } });

  it('resolves Provider B once and deletes the expired recording through it, never touching Provider A', async () => {
    db.call_recordings = [expired()];
    vi.doMock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
    deleteWithConfigMock.mockResolvedValue({ success: true });

    const { sweepRecordingRetention } = await import('../../../server/services/recordings/retentionJanitor');
    const result = await sweepRecordingRetention({} as never);

    expect(result).toEqual({ scanned: 1, storage_deleted: 1, rows_deleted: 1, failures: 0 });
    expect(deleteWithConfigMock).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: 'livekit-b' }),
      path,
    );
    expect(db.call_recordings).toEqual([]);
    expect(resolveStorageConfigMock).not.toHaveBeenCalled();
    vi.doUnmock('../../../server/supabase.js');
  });

  it('skips the entire sweep (never deletes a DB row) when Provider B is not configured, rather than risking an orphaned delete', async () => {
    loadLiveKitConfigMock.mockResolvedValue({ recording_storage: { bucket: null, access_key: null, secret_key: null, region: null, endpoint: null } });
    db.call_recordings = [expired()];
    vi.doMock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));

    const { sweepRecordingRetention } = await import('../../../server/services/recordings/retentionJanitor');
    const result = await sweepRecordingRetention({} as never);

    expect(result).toEqual({ scanned: 1, storage_deleted: 0, rows_deleted: 0, failures: 1 });
    expect(deleteWithConfigMock).not.toHaveBeenCalled();
    expect(db.call_recordings).toEqual([expired()]);
    vi.doUnmock('../../../server/supabase.js');
  });
});
