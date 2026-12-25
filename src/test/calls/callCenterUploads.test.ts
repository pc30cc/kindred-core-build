/**
 * The files the call center stores (the workspace's avatar, the platform's
 * ringback audio), through the real routes: a stored file's name ends with
 * its own type, never with an ending the upload names, and an avatar is an
 * image by its bytes. The storage is recorded, never written to.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';
import { startTestServer } from '../callWidget/callWidgetHttp';

type Upload = { fileKey: string; contentType: string; data: Buffer };
const h = vi.hoisted(() => ({ stored: [] as Array<{ fileKey: string; contentType: string; data: Buffer }> }));

const client = {
  from: (table: string) => fakeClient.from(table),
  rpc: async (fn: string) => (fn === 'get_workspace_role' ? { data: 'owner', error: null } : fakeClient.rpc(fn)),
};
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: OWNER, isAdmin: false, role: 'owner' }),
  requirePlatformAdmin: async () => OWNER,
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => true }));
vi.mock('../../../server/services/storage/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/storage/index.js')>()),
  resolveStorageConfig: async () => ({ provider: 'local' }),
  resolveGlobalStorageConfig: async () => ({ provider: 'local' }),
  uploadFile: async (_c: unknown, f: Upload) => { h.stored.push(f); return { success: true, url: `https://files.example/${f.fileKey}` }; },
  uploadPlatformFile: async (_c: unknown, _s: unknown, f: Upload) => { h.stored.push(f); return { success: true }; },
  getFileUrlWithConfig: (_s: unknown, key: string) => `https://files.example/${key}`,
  deleteFile: async () => {},
  deletePlatformFile: async () => {},
}));
vi.mock('../../../server/services/billing/planStops.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/billing/planStops.js')>()),
  storageUploadAllowed: async () => true,
}));

const WS = '22222222-2222-4222-8222-222222222222';
const OWNER = '00000000-0000-4000-8000-00000000000a';
const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const server = startTestServer('/api/call-center', callCenterRouter, {}, { authUserId: OWNER });
afterAll(() => server.close());

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const WEBP = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1');
const uploadAvatar = (fileName: string, contentType: string, data: Buffer) =>
  server.post(`/api/call-center/settings/avatar?workspaceId=${WS}`, { fileName, contentType, data: data.toString('base64') });

beforeEach(() => {
  h.stored.length = 0;
  db.call_center_settings = [{ id: 'cc1', workspace_id: WS, avatar_storage_path: null }];
  db.platform_call_center_settings = [{ singleton: true }];
  db.workspaces = [{ id: WS }];
});

describe('the call center avatar', () => {
  it.each([
    ['photo.png', 'image/png', PNG, 'png', 'image/png'],
    ['Photo 1.JPEG', 'image/jpeg', JPEG, 'jpg', 'image/jpeg'],
    ['logo', 'image/webp', WEBP, 'webp', 'image/webp'],
    // A picture saved under another picture's ending is stored as what it is.
    ['photo.jpg', 'image/jpeg', PNG, 'png', 'image/png'],
    ['page.html', 'image/png', PNG, 'png', 'image/png'],
  ])('%s (%s) is stored under its own type', async (fileName, declared, data, ext, mime) => {
    const r = await uploadAvatar(fileName, declared, data);
    expect(r.status).toBe(200);
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0].fileKey).toMatch(new RegExp(`^workspace/${WS}/avatars/call-center/[0-9a-f-]{36}-avatar\\.${ext}$`));
    expect(h.stored[0].contentType).toBe(mime);
  });

  it.each([
    ['a page', 'image/png', Buffer.from('<!doctype html><title>x</title>')],
    ['an SVG', 'image/png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['a GIF', 'image/png', Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')],
    ['a type that is not a picture', 'text/html', PNG],
  ])('%s is refused, nothing stored', async (_what, declared, data) => {
    const r = await uploadAvatar('photo.png', declared, data);
    expect(r.status).toBe(415);
    expect(r.body).toEqual({ error: 'unsupported_media_type' });
    expect(h.stored).toEqual([]);
  });
});

describe('the platform\'s ringback audio', () => {
  it.each([
    ['hold.mp3', 'audio/mpeg', 'mp3'],
    ['page.html', 'audio/wav', 'wav'],
    ['hold.m4a', 'audio/mp4', 'm4a'],
  ])('%s (%s) is stored under its own type', async (fileName, contentType, ext) => {
    const r = await server.post('/api/call-center/admin/platform/ringback-audio', {
      kind: 'music', fileName, contentType, data: Buffer.from('ID3').toString('base64'),
    });
    expect(r.status).toBe(200);
    expect(h.stored[0].fileKey).toMatch(new RegExp(`^platform/call-center/ringback/music/[0-9a-f-]{36}-music\\.${ext}$`));
    expect(h.stored[0].contentType).toBe(contentType);
  });
});
