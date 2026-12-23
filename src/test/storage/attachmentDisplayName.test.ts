// @vitest-environment node
/**
 * A chat attachment keeps the name it was given, in any language: what the
 * thread shows, what a download is saved as and what a messenger receives.
 * Only its storage key is ASCII. The widget's upload, the operator's upload
 * and a file a messenger channel delivered store it by the same rule.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createInMemoryWidgetDb, type Row } from '../security/helpers/inMemoryWidgetDb';

const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const db = createInMemoryWidgetDb();

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  serverConfigOf: () => ({}),
  requireUser: async () => 'u-operator',
  authorizeWorkspaceAccess: async () => ({ userId: 'u-operator', isAdmin: false, role: 'agent' }),
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  requireLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../server/services/widget/planGate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/widget/planGate.js')>()),
  widgetPlanDenied: async () => new Set(),
}));
vi.mock('../../../server/services/storage/index.js', () => ({
  uploadFile: async (_c: unknown, o: { fileKey: string }) => ({ success: true, provider: 'local', fileKey: o.fileKey }),
  resolveStorageConfig: async () => ({ provider: 'local' }),
  downloadFile: async () => ({ success: true, data: Buffer.from('bytes') }),
  downloadFileRange: async () => ({ success: true, data: Buffer.from('bytes'), status: 200, contentLength: 5 }),
}));
vi.mock('../../../server/services/widget/security.js', async (importOriginal) => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return {
    ...(await importOriginal<typeof import('../../../server/services/widget/security.js')>()),
    enforceWidgetToken: pass,
    enforceOrigin: pass,
    widgetRateLimit: () => pass,
    resolveWorkspaceId: () => WS,
    verifyConversationOwnership: async () => ({ valid: true }),
  };
});
vi.mock('../../../server/services/widget/visitorIdentity.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/widget/visitorIdentity.js')>()),
  readVisitorCookie: () => ({ v: 'visitor-1', w: WS, exp: Math.floor(Date.now() / 1000) + 3600 }),
}));

const { attachmentDisplayName, attachmentKeyName } = await import('../../../server/services/attachmentFileName.js');
const { conversationAttachmentsRouter } = await import('../../../server/routes/conversationAttachments.js');
const { widgetAttachmentsRouter } = await import('../../../server/routes/widgetAttachments.js');
const { platformSupportRouter } = await import('../../../server/routes/platformSupport.js');
const { persistInboundAttachment } = await import('../../../server/services/channels/telegram/mediaIngest.js');

const app = express();
app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = {}; next(); });
app.use(express.json());
app.use('/inbox', conversationAttachmentsRouter);
app.use('/widget', widgetAttachmentsRouter);
app.use('/support', platformSupportRouter);

const stored = () => db.rows('conversation_attachments').at(-1) as Row;

beforeEach(() => {
  db.reset();
  db.rows('widget_settings').push({ workspace_id: WS, attachments_enabled: true, enabled: true, chat_enabled: true });
});

describe('the name people see', () => {
  it.each([
    ['گزارش.pdf', 'application/pdf', 'گزارش.pdf'],
    ['فاکتور مهر ۱۴۰۵.pdf', 'application/pdf', 'فاکتور مهر ۱۴۰۵.pdf'],
    ['عکس 1.png', 'image/png', 'عکس 1.png'],
    ['می\u200cخواهم.pdf', 'application/pdf', 'می\u200cخواهم.pdf'], // the half-space is spelling
    ['Ödeme şikâyeti (2).pdf', 'application/pdf', 'Ödeme şikâyeti (2).pdf'],
    ['report.final.pdf', 'application/pdf', 'report.final.pdf'],
    // An extension from the type, when the name has none.
    ['گزارش', 'application/pdf', 'گزارش.pdf'],
    ['report v1.2', 'application/pdf', 'report v1.2.pdf'],
    ['.png', 'image/png', 'file.png'],
    ['', 'image/jpeg', 'file.jpg'],
    ['...', 'text/plain', 'file.txt'],
    // What no file name may hold.
    ['../../etc/pass"wd.txt', 'text/plain', 'etc_pass_wd.txt'],
    ['a\r\nb\u0000c.pdf', 'application/pdf', 'a bc.pdf'],
    ['cut \ud83d.pdf', 'application/pdf', 'cut.pdf'],
    // A mark that turns the reading direction would show another extension.
    ['photo\u202egnp.exe', 'image/png', 'photognp.exe'],
  ])('%j (%s) is %j', (given, mime, shown) => {
    expect(attachmentDisplayName(given, mime)).toBe(shown);
  });

  it('is cut before its extension, never inside a letter', () => {
    const long = attachmentDisplayName(`${'گزارش '.repeat(40)}.pdf`, 'application/pdf');
    expect([...long].length).toBeLessThanOrEqual(80);
    expect(long).toMatch(/^گزارش .*\.pdf$/);
    const emoji = attachmentDisplayName(`${'😀'.repeat(100)}.png`, 'image/png');
    expect(emoji).toBe(`${'😀'.repeat(76)}.png`);
  });

  it('has an ASCII form for the storage key, with the same extension', () => {
    expect(attachmentKeyName('گزارش.pdf', 'application/pdf')).toBe('file.pdf');
    expect(attachmentKeyName('فاکتور-نهایی 2.pdf', 'application/pdf')).toMatch(/^[\w.-]+\.pdf$/);
    expect(attachmentKeyName('my report.pdf', 'application/pdf')).toBe('my_report.pdf');
  });
});

describe('every place that stores a file keeps its name', () => {
  const NAME = 'فاکتور مهر ۱۴۰۵.pdf';
  const expectStored = () => {
    expect(stored().file_name).toBe(NAME);
    expect(String(stored().storage_path)).toMatch(/^[\x21-\x7e]+\.pdf$/);
  };

  it('the widget, and its download', async () => {
    const res = await request(app).post('/widget/init').send({ file_name: NAME, mime_type: 'application/pdf', size_bytes: 5 });
    expect(res.status).toBe(200);
    expect(res.body.file_name).toBe(NAME);
    expectStored();
    Object.assign(stored(), { status: 'attached', conversation_id: 'c-1' });
    const file = await request(app).get(`/widget/${stored().id}`);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toMatch(/^inline; filename="[\x20-\x7e]+\.pdf"; /);
    expect(file.headers['content-disposition']).toContain(`filename*=UTF-8''${encodeURIComponent(NAME)}`);
  });

  it('the operator\'s upload, and its download', async () => {
    const res = await request(app).post('/inbox/init').send({ workspace_id: WS, file_name: NAME, mime_type: 'application/pdf', size_bytes: 5 });
    expect(res.status).toBe(200);
    expectStored();
    stored().status = 'attached';
    const file = await request(app).get(`/inbox/${stored().id}/file?workspace_id=${WS}&disposition=attachment`);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain(`filename*=UTF-8''${encodeURIComponent(NAME)}`);
  });

  it('a file the platform\'s support team sent, opened by the customer', async () => {
    await request(app).post('/inbox/init').send({ workspace_id: WS, file_name: NAME, mime_type: 'application/pdf', size_bytes: 5 });
    const conversationId = '1a2b3c4d-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
    Object.assign(stored(), { status: 'attached', conversation_id: conversationId });
    db.rows('platform_support_threads').push({ id: 't-1', conversation_id: conversationId, user_id: 'u-operator', support_workspace_id: WS, thread_number: 1001 });
    const file = await request(app).get(`/support/attachments/${stored().id}`);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain(`filename*=UTF-8''${encodeURIComponent(NAME)}`);
  });

  it('a messenger channel', async () => {
    await persistInboundAttachment({} as never, {
      workspaceId: WS, conversationId: 'c-1', messageId: 'm-1', fileId: 'f-1', kind: 'document', fileName: NAME, mimeType: 'application/pdf', bytes: Buffer.from('bytes'),
    } as never);
    expectStored();
  });
});
