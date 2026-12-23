/**
 * The recording archives of the call center: several recordings a member may
 * already download one by one, in one ZIP (POST
 * /api/call-center/calls/:id/recordings/archive and
 * /api/call-center/workspaces/recordings/archive).
 *
 *   - each recording is checked on its own: its call must be the one named
 *     and in this workspace; any other answer is a uniform `not_found`, so
 *     nothing says whether it exists elsewhere;
 *   - what cannot be packaged (missing, another call's, unreadable, past the
 *     size cap) is left out and listed with its reason in `manifest.txt`;
 *     with nothing to package the answer is 404, not an empty archive;
 *   - the archive is streamed: every size is known before the first byte (so
 *     are the headers and the manifest), then the recordings are read from
 *     storage a piece at a time and written at the reader's pace. One piece
 *     is in memory, whatever the size, and other requests go on;
 *   - a recording that stops being readable halfway breaks the download off,
 *     so an archive that arrives is whole.
 *
 * Bytes come through the storage service only, never a provider's URL or
 * credentials. Nothing is written to disk or storage, and retention, legal
 * hold and deletion are untouched (the janitor's alone).
 */
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { downloadRangeWithConfig, type RangedDownloadResult, type StorageConfig } from '../storage/index.js';
import { RecordingStorageNotConfigured, resolveRecordingStorageConfig } from './recordingStorageResolver.js';
import { safeArchiveName, zipLength, zipStream, type ZipEntry } from './zipStore.js';

/** The most recordings one archive takes (the bulk download's limit too). */
export const ARCHIVE_LIMIT = 25;
/** The most bytes of recordings one archive takes. */
const ARCHIVE_MAX_TOTAL_BYTES = 500 * 1024 * 1024; // 500 MB
/** How much of a recording is read, and held, at a time. */
const PIECE_BYTES = 8 * 1024 * 1024;

export interface ArchiveItem {
  call_id: string;
  recording_id: string;
}

interface RecordingRow {
  id: string;
  call_session_id: string;
  storage_path: string | null;
  recording_type?: string | null;
  created_at?: string | null;
  size_bytes?: number | string | null;
  call_sessions?: { workspace_id: string } | null;
}

function archiveExt(row: RecordingRow): string {
  const path = String(row.storage_path || '').toLowerCase();
  const ext = path.includes('.') ? path.split('.').pop() || '' : '';
  if (['mp4', 'webm', 'mkv', 'ogg', 'm4a', 'mp3', 'wav', 'opus'].includes(ext)) return ext;
  return row.recording_type === 'audio_only' ? 'm4a' : 'mp4';
}

/** Bytes `from`..`to` of a stored file, asked for twice at most. Null when they cannot be read. */
async function readRange(storage: StorageConfig, key: string, from: number, to: number): Promise<RangedDownloadResult & { data: Buffer } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await downloadRangeWithConfig(storage, key, `bytes=${from}-${to}`);
      if (r.success && r.data) return { ...r, data: r.data };
      if (r.status === 404 || r.status === 416) return null;
    } catch { /* asked once more */ }
  }
  return null;
}

/** A stored file's size, from the storage itself. Null when it cannot be read (or is empty). */
async function storedSize(storage: StorageConfig, key: string): Promise<number | null> {
  const first = await readRange(storage, key, 0, 0);
  if (!first) return null;
  // Anything but 206 is a storage that ignored the range: it sent the whole file.
  if (first.status !== 206) return first.data.length;
  const total = /\/(\d+)$/.exec(first.contentRange ?? '')?.[1];
  return total ? Number(total) : null;
}

async function* readStored(storage: StorageConfig, key: string, size: number): AsyncGenerator<Buffer, void, undefined> {
  for (let from = 0; from < size; from += PIECE_BYTES) {
    const piece = await readRange(storage, key, from, Math.min(from + PIECE_BYTES, size) - 1);
    if (!piece) throw new Error('recording_unreadable');
    if (piece.status !== 206) {
      yield piece.data.subarray(from);
      return;
    }
    yield piece.data;
  }
}

/**
 * Answer with the archive of `items` (validated ids, at most ARCHIVE_LIMIT).
 * `scope` is the one call they are all of, or the workspace: then each file
 * is in its call's folder, and the manifest names the calls.
 */
export async function sendRecordingArchive(
  config: ServerConfig,
  res: Response,
  args: { workspaceId: string; items: ArchiveItem[]; scope: 'call' | 'workspace' },
): Promise<void> {
  const { workspaceId, items, scope } = args;
  let storage: StorageConfig;
  try {
    storage = await resolveRecordingStorageConfig(config);
  } catch (err) {
    if (err instanceof RecordingStorageNotConfigured) {
      res.status(502).json({ error: 'recording_storage_not_configured' });
      return;
    }
    console.error('[recording-archive] storage config resolution failed:', err);
    res.status(500).json({ error: 'archive_failed' });
    return;
  }

  const sb = getServiceClient(config);
  const now = new Date();
  const stamp = (at: Date) => at.toISOString().replace(/[:.]/g, '-');
  const entries: ZipEntry[] = [];
  const manifest: string[] = [
    ...(scope === 'call' ? ['# Call recording archive', `call_id: ${items[0].call_id}`] : ['# Workspace recording archive']),
    `workspace_id: ${workspaceId}`,
    `generated_at: ${now.toISOString()}`,
    ``,
  ];
  let bytes = 0;
  let excluded = 0;
  const calls = new Set<string>();

  for (const { call_id: callId, recording_id: recordingId } of items) {
    const label = scope === 'call' ? recordingId : `call=${callId} rec=${recordingId}`;
    const exclude = (reason: string) => { manifest.push(`EXCLUDED ${label}  reason=${reason}`); excluded++; };

    const { data, error } = await sb
      .from('call_recordings')
      .select('id, storage_path, recording_type, created_at, size_bytes, call_session_id, call_sessions!inner(workspace_id)')
      .eq('id', recordingId)
      .maybeSingle();
    if (error) { exclude('lookup_failed'); continue; }
    const row = data as unknown as RecordingRow | null;
    if (!row || row.call_session_id !== callId || row.call_sessions?.workspace_id !== workspaceId) { exclude('not_found'); continue; }
    const key = row.storage_path;
    if (!key) { exclude('missing_storage_path'); continue; }
    if (bytes + Number(row.size_bytes || 0) > ARCHIVE_MAX_TOTAL_BYTES) { exclude('archive_size_cap_exceeded'); continue; }
    const size = await storedSize(storage, key);
    if (size === null) { exclude('download_failed'); continue; }
    if (bytes + size > ARCHIVE_MAX_TOTAL_BYTES) { exclude('archive_size_cap_exceeded'); continue; }

    const ext = archiveExt(row);
    const file = safeArchiveName(
      `${scope === 'call' ? 'call-recording' : 'recording'}-${String(row.id || 'unknown').slice(0, 12)}-${row.created_at ? stamp(new Date(row.created_at)) : 'recording'}.${ext}`,
      `recording-${recordingId.slice(0, 8)}.${ext}`,
    );
    const name = scope === 'call' ? file : `call-${callId.slice(0, 8)}/${file}`;
    entries.push({ name, size, data: readStored(storage, key, size) });
    manifest.push(`INCLUDED ${label}  file=${name}  bytes=${size}`);
    bytes += size;
    calls.add(callId);
  }

  const included = entries.length;
  if (included === 0) {
    res.status(404).json({ error: 'no_recordings_available', excluded });
    return;
  }

  manifest.push(``, `summary: ${scope === 'call' ? '' : `calls=${calls.size} `}included=${included} excluded=${excluded} bytes=${bytes}`);
  const listing = Buffer.from(manifest.join('\n') + '\n', 'utf8');
  entries.push({ name: 'manifest.txt', size: listing.length, data: [listing] });

  const owner = scope === 'call' ? `call-${items[0].call_id.slice(0, 8)}` : `workspace-${workspaceId.slice(0, 8)}`;
  res.status(200);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${owner}-recordings-${stamp(now)}.zip"`);
  res.setHeader('Content-Length', String(zipLength(entries)));
  res.setHeader('X-Archive-Included', String(included));
  res.setHeader('X-Archive-Excluded', String(excluded));
  if (scope === 'workspace') res.setHeader('X-Archive-Calls', String(calls.size));
  try {
    await pipeline(zipStream(entries), res);
  } catch (e) {
    // The headers are gone: the connection is broken off, by us (a recording
    // became unreadable) or by a reader who left.
    if ((e as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.warn('[recording-archive] broken off:', e instanceof Error ? e.message : e);
    }
  }
}
