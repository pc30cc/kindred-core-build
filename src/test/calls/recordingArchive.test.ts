/**
 * The recording archives (services/calls/recordingArchive.ts), through the two
 * real routes over HTTP: one ZIP of the recordings chosen, streamed.
 *
 *   - a recording is read from storage in pieces, never as a whole, and one
 *     past the size cap is not read at all;
 *   - the archive that arrives is whole, with the length announced; one that
 *     cannot be finished breaks off;
 *   - a reader who leaves stops the reading.
 *
 * Storage is a virtual one (no file is as large as it says until it is read);
 * the database is ../callWidget/fakeDb.ts.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32, inflateRawSync } from 'node:zlib';
import express from 'express';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

type Row = Record<string, unknown>;
const MB = 1024 * 1024;

const h = vi.hoisted(() => ({
  sizes: new Map<string, number>(),
  /** Every read: the file and how many bytes came back. */
  reads: [] as Array<{ key: string; bytes: number }>,
  /** Files whose bytes end here. */
  brokenAt: new Map<string, number>(),
}));

/** A virtual file's bytes: each says where it is (period 251), so a misplaced piece shows. */
const PATTERN = Buffer.from(Array.from({ length: 251 }, (_, i) => i));
function bytesOf(from: number, length: number): Buffer {
  return Buffer.alloc(length + (from % 251), PATTERN).subarray(from % 251);
}

function read(key: string, from: number, to: number) {
  const size = h.sizes.get(key);
  if (size === undefined) return { success: false, status: 404, error: 'missing' };
  if (to >= (h.brokenAt.get(key) ?? Infinity)) return { success: false, status: 503, error: 'unavailable' };
  const data = bytesOf(from, to - from + 1);
  h.reads.push({ key, bytes: data.length });
  return { success: true, status: 206, data, contentRange: `bytes ${from}-${to}/${size}` };
}
vi.mock('../../../server/services/storage/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/storage/index.js')>()),
  downloadWithConfig: async (_c: unknown, key: string) => read(key, 0, (h.sizes.get(key) ?? 1) - 1),
  downloadRangeWithConfig: async (_c: unknown, key: string, range: string) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(range)!;
    return read(key, Number(m[1]), Number(m[2]));
  },
}));
vi.mock('../../../server/services/calls/recordingStorageResolver.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/recordingStorageResolver.js')>()),
  resolveRecordingStorageConfig: async () => ({ provider: 's3' }),
}));
const client = {
  from: (table: string) => fakeClient.from(table),
  rpc: async (fn: string) => (fn === 'get_workspace_role' ? { data: 'agent', error: null } : fakeClient.rpc(fn)),
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: OPERATOR, isAdmin: false, role: 'agent' }),
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));

const WS = '22222222-2222-4222-8222-222222222222';
const OTHER_WS = '33333333-3333-4333-8333-333333333333';
const OPERATOR = '00000000-0000-4000-8000-00000000000a';
const CALL = 'c0ffee00-0000-4000-8000-000000000001';
const CALL_2 = 'c0ffee11-0000-4000-8000-000000000002';

const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' }, authUser: { id: OPERATOR } });
  next();
});
app.use(express.json());
app.use('/api/call-center', callCenterRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.closeAllConnections(); server.close(); });

let seq = 0;
function recording(size: number, extra: Row = {}): string {
  const n = String(++seq).padStart(3, '0');
  const id = `ddddd${n}-${n}0-4000-8000-000000000${n}`;
  const key = `rec/${id}.mp4`;
  h.sizes.set(key, size);
  db.call_recordings.push({
    id, call_session_id: CALL, storage_path: key, recording_type: 'composite', created_at: '2026-12-01T10:00:00Z', size_bytes: size,
    call_sessions: { workspace_id: WS }, ...extra,
  });
  return id;
}

/** Ask for an archive; `onChunk` may leave early. */
function archive(path: string, body: Row, onChunk?: (req: http.ClientRequest) => void) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer; complete: boolean }>((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: (server.address() as AddressInfo).port, method: 'POST', path: `/api/call-center/${path}?workspaceId=${WS}`,
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) },
      // A connection of its own: the one before may have been broken off on purpose.
      agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      const done = () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks), complete: res.complete });
      res.on('data', (c: Buffer) => { chunks.push(c); onChunk?.(req); });
      res.on('end', done);
      res.on('error', done);
    });
    req.on('error', (e) => { if (!req.destroyed) reject(e); });
    req.end(payload);
  });
}
const ofCall = (ids: string[], onChunk?: (req: http.ClientRequest) => void) => archive(`calls/${CALL}/recordings/archive`, { recording_ids: ids }, onChunk);

/** The archive's files, read the way an unzip program does (from the directory at the end), each checksum checked. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  const files = new Map<string, Buffer>();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const [method, crc, packed, size, nameLength, offset] = [
      zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    expect(zip.readUInt32LE(offset)).toBe(0x04034b50);
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const raw = zip.subarray(start, start + packed);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    expect(data.length, name).toBe(size);
    expect(crc32(data), name).toBe(crc);
    files.set(name, data);
    at += 46 + nameLength;
  }
  return files;
}

beforeEach(() => {
  h.sizes.clear(); h.reads.length = 0; h.brokenAt.clear();
  db.workspace_members = [{ workspace_id: WS, user_id: OPERATOR, role: 'agent', suspended_at: null }];
  db.call_recordings = [];
});

describe('a recording archive', () => {
  it('holds every recording as it is stored, read in pieces of at most 8 MB, with the length announced', async () => {
    const [a, b, tiny] = [recording(20 * MB + 5), recording(8 * MB), recording(3)];
    const r = await ofCall([a, b, tiny]);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="call-c0ffee00-recordings-[\w-]+\.zip"$/);
    expect([r.headers['x-archive-included'], r.headers['x-archive-excluded']]).toEqual(['3', '0']);
    expect(Number(r.headers['content-length'])).toBe(r.body.length);
    const files = unzip(r.body);
    const name = (id: string) => `call-recording-${id.slice(0, 12)}-2026-12-01T10-00-00-000Z.mp4`;
    expect([...files.keys()]).toEqual([name(a), name(b), name(tiny), 'manifest.txt']);
    for (const [id, size] of [[a, 20 * MB + 5], [b, 8 * MB], [tiny, 3]] as Array<[string, number]>) {
      expect(files.get(name(id))!.equals(bytesOf(0, size)), id).toBe(true);
    }
    expect(files.get('manifest.txt')!.toString()).toContain(`INCLUDED ${a}  file=${name(a)}  bytes=${20 * MB + 5}`);
    expect(Math.max(...h.reads.map((x) => x.bytes))).toBeLessThanOrEqual(8 * MB);
  });

  it('a recording past the size cap is not read, and the rest still comes', async () => {
    const small = recording(MB);
    const big = recording(501 * MB);
    const r = await ofCall([big, small]);
    expect(r.status).toBe(200);
    expect([r.headers['x-archive-included'], r.headers['x-archive-excluded']]).toEqual(['1', '1']);
    expect(unzip(r.body).get('manifest.txt')!.toString()).toContain(`EXCLUDED ${big}  reason=archive_size_cap_exceeded`);
    expect(h.reads.filter((x) => x.key.includes(big))).toEqual([]);
  });

  it('the storage\'s own size counts when the row has none', async () => {
    const big = recording(501 * MB, { size_bytes: null });
    const r = await ofCall([big]);
    expect(r.status).toBe(404);
    expect(JSON.parse(r.body.toString())).toEqual({ error: 'no_recordings_available', excluded: 1 });
    expect(h.reads.reduce((n, x) => n + x.bytes, 0)).toBeLessThanOrEqual(1);
  });

  it('several calls: a folder for each; another workspace\'s, another call\'s and a missing file are left out', async () => {
    const one = recording(10);
    const two = recording(20, { call_session_id: CALL_2 });
    const foreign = recording(30, { call_sessions: { workspace_id: OTHER_WS } });
    const gone = recording(40);
    h.sizes.delete(`rec/${gone}.mp4`);
    const r = await archive('workspaces/recordings/archive', {
      items: [[CALL, one], [CALL_2, two], [CALL, foreign], [CALL_2, one], [CALL, gone]].map(([call_id, recording_id]) => ({ call_id, recording_id })),
    });
    expect(r.status).toBe(200);
    expect(['included', 'excluded', 'calls'].map((k) => r.headers[`x-archive-${k}`])).toEqual(['2', '3', '2']);
    const files = unzip(r.body);
    expect([...files.keys()]).toEqual([
      `call-c0ffee00/recording-${one.slice(0, 12)}-2026-12-01T10-00-00-000Z.mp4`,
      `call-c0ffee11/recording-${two.slice(0, 12)}-2026-12-01T10-00-00-000Z.mp4`,
      'manifest.txt',
    ]);
    const manifest = files.get('manifest.txt')!.toString();
    expect(manifest).toContain(`EXCLUDED call=${CALL} rec=${foreign}  reason=not_found`);
    expect(manifest).toContain(`EXCLUDED call=${CALL_2} rec=${one}  reason=not_found`);
    expect(manifest).toContain(`EXCLUDED call=${CALL} rec=${gone}  reason=download_failed`);
    expect(manifest).toContain('summary: calls=2 included=2 excluded=3 bytes=30');
  });

  it('a recording that stops being readable halfway breaks the download off', async () => {
    const id = recording(24 * MB);
    h.brokenAt.set(`rec/${id}.mp4`, 16 * MB);
    const r = await ofCall([id]);
    expect(r.status).toBe(200);
    expect(r.complete).toBe(false);
    expect(r.body.length).toBeLessThan(Number(r.headers['content-length']));
  });

  it('a reader who leaves stops the reading', async () => {
    const ids = Array.from({ length: 6 }, () => recording(64 * MB));
    let left = false;
    const r = await ofCall(ids, (req) => { if (!left) { left = true; req.destroy(); } });
    expect([r.status, r.complete, left]).toEqual([200, false, true]);
    await new Promise((r) => setTimeout(r, 300));
    const read = h.reads.reduce((n, x) => n + x.bytes, 0);
    await new Promise((r) => setTimeout(r, 300));
    expect(h.reads.reduce((n, x) => n + x.bytes, 0)).toBe(read);
    expect(read).toBeLessThan(64 * MB);
  });
});
