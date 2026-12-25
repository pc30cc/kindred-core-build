// @vitest-environment node
/**
 * A mail carries files of every type, so the mail's own uploads (a received
 * mail's files, a file added to a mail being written) keep them all. In the
 * bucket a type outside the storage's list is `application/octet-stream`; the
 * file's own type and name stay on the mail's row and come back with it, as a
 * download. Every other upload keeps the list, which names no page, script or
 * stylesheet.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db), getAnonClient: () => ({}) }));
vi.mock('../../../server/services/storage/writerLease.js', () => ({
  withOwnerWriteLease: async (_c: unknown, _k: string, _id: string, _p: string, run: () => Promise<unknown>) => ({ ok: true, result: await run() }),
}));
vi.mock('../../../server/services/billing/planStops.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/billing/planStops.js')>()),
  checkStorageUpload: async () => ({ allowed: true }),
  storageUploadAllowed: async () => true,
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'member-1', role: 'owner' }),
}));
vi.mock('../../../server/middleware/featureGating.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/middleware/featureGating.js')>()),
  enforceModule: async () => true,
}));

const { uploadFile } = await import('../../../server/services/storage/index.js');
const { emailAttachmentKey } = await import('../../../server/services/storage/keys.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { emailInboxRouter } = await import('../../../server/routes/emailInbox.js');
const { jsonBodyParser } = await import('../../../server/middleware/bodyParsers.js');

const SECRET = 'internal-secret-value';
const WS = randomUUID();
const MAILBOX = randomUUID();
const THREAD = randomUUID();
const MESSAGE = randomUUID();
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const config = { coreInternalSecret: SECRET } as unknown as ServerConfig;

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: ServerConfig }).serverConfig = config;
  next();
});
app.use(jsonBodyParser());
app.use('/internal/channels', internalChannelsRouter);
app.use('/api/email-inbox', emailInboxRouter);

/** The bucket: what each object was stored as. */
const bucket = new Map<string, { type: string; bytes: Buffer }>();

beforeEach(() => {
  bucket.clear();
  state.db = createFakeServiceDb();
  state.db.tables.app_runtime_config = [{
    key: 'default_storage_provider',
    value: { provider_name: 's3', config: { bucket: 'b', region: 'eu-west-1', access_key_id: 'a', secret_access_key: 's' } },
  }];
  state.db.tables.workspace_plugin_installations = [{ id: 'installed', workspace_id: WS, plugin_id: 'yahoomail', instance_key: 'default' }];
  state.db.tables.channel_integrations = [{ id: MAILBOX, installation_id: 'installed', workspace_id: WS, provider: 'yahoo', status: 'connected', created_at: '2026-01-01T00:00:00Z', metadata: {} }];
  state.db.tables.email_threads = [{ id: THREAD, workspace_id: WS, integration_id: MAILBOX }];
  state.db.tables.email_messages = [{ id: MESSAGE, workspace_id: WS, thread_id: THREAD }];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const key = decodeURIComponent(new URL(String(url)).pathname).slice(1).replace(/^b\//, '');
    if (init.method === 'PUT') {
      const type = Object.entries(init.headers as Record<string, string>).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
      bucket.set(key, { type, bytes: Buffer.from(init.body as ArrayBuffer) });
      return new Response(null, { status: 200 });
    }
    const object = bucket.get(key);
    return object
      ? new Response(new Uint8Array(object.bytes), { status: 200, headers: { 'Content-Type': object.type } })
      : new Response('NoSuchKey', { status: 404 });
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const receive = (filename: string, type: string, bytes = 'bytes') => request(app)
  .post('/internal/channels/yahoo/attachment-ingest')
  .query({ message_id: MESSAGE, filename, content_type: type })
  .set('x-core-internal-secret', SECRET)
  .set('Content-Type', 'application/octet-stream')
  .send(Buffer.from(bytes));

const attach = (filename: string, type: string, bytes = 'bytes') => request(app)
  .post(`/api/email-inbox/${WS}/attachments`)
  .query({ filename, content_type: type })
  .set('Content-Type', type)
  // As the browser sends a file: these bytes, under the file's own type.
  .serialize((body) => body as unknown as string)
  .send(bytes);

const everyday: Array<[string, string]> = [
  ['letter.docx', DOCX],
  ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['old.doc', 'application/msword'],
  ['photo.heic', 'image/heic'],
  ['archive.rar', 'application/vnd.rar'],
  ['unknown.bin', 'application/octet-stream'],
];

describe('a file of a received mail', () => {
  it.each(everyday)('%s is kept with its own type on its row', async (name, type) => {
    const res = await receive(name, type);
    expect([res.status, res.body]).toEqual([200, { ok: true }]);
    const [row] = state.db.tables.email_attachments;
    expect(row).toMatchObject({ filename: name, content_type: type, size_bytes: 5 });
    expect(bucket.get(row.storage_key as string)?.type).toBe('application/octet-stream');
  });

  it('of a type on the list is stored as that type', async () => {
    await receive('invoice.pdf', 'application/pdf');
    expect([...bucket.values()].map((o) => o.type)).toEqual(['application/pdf']);
  });

  it('that is a page is stored as bytes, under a name that does not say page', async () => {
    await receive('offer.html', 'text/html', '<p>hi</p>');
    const [[key, object]] = [...bucket];
    expect(object.type).toBe('application/octet-stream');
    expect(key).toMatch(/-offer\.html\.bin$/);
    expect(state.db.tables.email_attachments[0]).toMatchObject({ filename: 'offer.html', content_type: 'text/html' });
  });

  it('that is an SVG, which may hold scripts, is stored the same way', async () => {
    await receive('logo.svg', 'image/svg+xml', '<svg/>');
    const [[key, object]] = [...bucket];
    expect([key.endsWith('-logo.svg.bin'), object.type]).toEqual([true, 'application/octet-stream']);
    expect(state.db.tables.email_attachments[0]).toMatchObject({ filename: 'logo.svg', content_type: 'image/svg+xml' });
  });

  it('comes back under its own name and type, as a download', async () => {
    await receive('letter.docx', DOCX, 'the letter');
    const id = state.db.tables.email_attachments[0].id as string;
    const res = await request(app).get(`/api/email-inbox/${WS}/attachments/${id}/file`).buffer(true);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe(DOCX);
    expect(res.headers['content-disposition']).toBe("attachment; filename*=UTF-8''letter.docx");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-length']).toBe('10');
  });

  it('whose type no header can carry comes back as bytes', async () => {
    await receive('x.dat', 'application/نامه\nx');
    const id = state.db.tables.email_attachments[0].id as string;
    const res = await request(app).get(`/api/email-inbox/${WS}/attachments/${id}/file`);
    expect([res.status, res.headers['content-type']]).toEqual([200, 'application/octet-stream']);
  });
});

describe('a file added to a mail being written', () => {
  it.each([...everyday, ['data.json', 'application/json'] as [string, string]])('%s is staged with its own type', async (name, type) => {
    const res = await attach(name, type, '{"a":1}');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ filename: name, contentType: type, sizeBytes: 7 });
    expect(bucket.get(res.body.storageKey)?.bytes.toString()).toBe('{"a":1}');
  });
});

describe('every other upload', () => {
  it.each(['text/html', 'text/css', 'application/javascript', DOCX, 'application/octet-stream'])('of %s is refused', async (contentType) => {
    const res = await uploadFile(config, { workspaceId: WS, fileKey: `workspace/${WS}/files/a`, data: Buffer.from('x'), contentType });
    expect(res).toEqual({ success: false, error: `File type not allowed: ${contentType}` });
    expect(bucket.size).toBe(0);
  });
});

describe('the name a mail file is stored under', () => {
  it.each(['a.html', 'a.HTM', 'a.xhtml', 'a.mhtml', 'a.xml', 'a.js', 'a.mjs', 'a.css', 'a.svg', 'a.SVGZ'])('%s does not end as a page or a script', (fileName) => {
    expect(emailAttachmentKey({ workspaceId: WS, fileName })).toMatch(/\.bin$/);
  });
  it.each(['a.pdf', 'a.docx', 'a.json', 'a.png', 'html'])('%s keeps its end', (fileName) => {
    expect(emailAttachmentKey({ workspaceId: WS, fileName }).endsWith(`-${fileName}`)).toBe(true);
  });
});
