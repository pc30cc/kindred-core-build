// @vitest-environment node
/**
 * A stored file opens under the name it was given, in whatever language that
 * is: every route that streams an attachment names it in a header an HTTP
 * client accepts, with the real name percent-encoded beside a plain one
 * (RFC 6266). A plain ASCII name is sent as it always was.
 *
 *   - the operator's own chat with the platform's support team
 *   - the Inbox and team chat, and the signed link a channel provider fetches
 *   - the chat widget
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { FakeDb, fakeSupabase } from '../../../server/services/platformSupport/testing/fakeSupabase.js';

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSupabase(state.db as FakeDb) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  serverConfigOf: () => ({}),
  requireUser: async () => 'u-operator',
  authorizeWorkspaceAccess: async () => ({ userId: 'u-operator', isAdmin: false, role: 'agent' }),
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  requireLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../server/services/storage/index.js', () => ({
  uploadFile: async () => ({ success: true, provider: 'local' }),
  resolveStorageConfig: async () => ({ provider: 'local' }),
  downloadFile: async () => ({ success: true, data: Buffer.from('bytes') }),
  downloadFileRange: async () => ({ success: true, data: Buffer.from('bytes'), status: 200, contentLength: 5 }),
}));
vi.mock('../../../server/services/channels/mediaOutbound.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/channels/mediaOutbound.js')>()),
  verifyAttachmentAccess: () => true,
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

const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const CONV = '1a2b3c4d-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const FILE = '2b3c4d5e-1f2a-4b3c-9d4e-5f6a7b8c9d0e';

const { platformSupportRouter } = await import('../../../server/routes/platformSupport.js');
const { conversationAttachmentsRouter } = await import('../../../server/routes/conversationAttachments.js');
const { widgetAttachmentsRouter } = await import('../../../server/routes/widgetAttachments.js');
const { contentDisposition } = await import('../../../server/utils/contentDisposition.js');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: unknown }).serverConfig = {};
  next();
});
app.use('/support', platformSupportRouter);
app.use('/inbox', conversationAttachmentsRouter);
app.use('/widget', widgetAttachmentsRouter);

/** One stored file of the operator's support chat, called `fileName`. */
function store(fileName: string) {
  const db = new FakeDb();
  db.tables.platform_support_threads = [
    { id: 't-1', conversation_id: CONV, user_id: 'u-operator', support_workspace_id: WS, thread_number: 1001 },
  ];
  db.tables.conversation_attachments = [{
    id: FILE,
    workspace_id: WS,
    conversation_id: CONV,
    storage_path: `workspace/${WS}/attachments/chat/2026/12/x-file.pdf`,
    file_name: fileName,
    mime_type: 'application/pdf',
    size_bytes: 5,
    status: 'attached',
    uploaded_by_type: 'contact',
  }];
  state.db = db;
}

const ROUTES = [
  ['the operator’s support chat', `/support/attachments/${FILE}`],
  ['the Inbox', `/inbox/${FILE}/file?workspace_id=${WS}`],
  ['the signed link', `/inbox/${FILE}/public?exp=1&sig=x`],
  ['the chat widget', `/widget/${FILE}`],
] as const;

/** The name a browser saves the file under (RFC 6266: filename* wins). */
function savedAs(header: string): string {
  const extended = /filename\*=UTF-8''([^;]+)/.exec(header);
  return extended ? decodeURIComponent(extended[1]) : /filename="([^"]*)"/.exec(header)![1];
}

describe('a stored file opens under its own name', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));

  for (const [where, url] of ROUTES) {
    it.each(['گزارش خطا.pdf', 'Ödeme şikâyeti.pdf', 'Rechnung – März (2).pdf'])(`${where}: %s`, async (name) => {
      store(name);
      const res = await request(app).get(url);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(savedAs(res.headers['content-disposition'])).toBe(name);
    });

    it(`${where}: a plain name is sent as before`, async () => {
      store('invoice 12.pdf');
      const res = await request(app).get(url);
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toBe('inline; filename="invoice 12.pdf"');
    });
  }

  it('the Inbox’s download keeps the name too', async () => {
    store('گزارش خطا.pdf');
    const res = await request(app).get(`/inbox/${FILE}/file?workspace_id=${WS}&disposition=attachment`);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="/);
    expect(savedAs(res.headers['content-disposition'])).toBe('گزارش خطا.pdf');
  });
});

describe('contentDisposition', () => {
  it('gives an old client a readable plain name with the same extension', () => {
    expect(contentDisposition('inline', 'گزارش خطا.pdf')).toMatch(/^inline; filename="file\.pdf"; filename\*=UTF-8''/);
    expect(contentDisposition('attachment', 'Ödeme 2.pdf')).toMatch(/^attachment; filename="_deme 2\.pdf"; filename\*=UTF-8''/);
  });

  it('writes one well-formed header whatever the name holds', () => {
    for (const name of ['a"b\\c.pdf', 'line\r\nX-Other: 1.pdf', 'cut \ud83d.pdf', "it's (1)*;.pdf", 'گزارش;"x".pdf', '', null, undefined]) {
      const header = contentDisposition('inline', name);
      expect(header).toMatch(/^inline; filename="[\x20-\x21\x23-\x5b\x5d-\x7e]+"(; filename\*=UTF-8''[A-Za-z0-9!#$&+.^_`|~%-]+)?$/);
    }
    expect(savedAs(contentDisposition('inline', "گزارش (1)'*.pdf"))).toBe("گزارش (1)'*.pdf");
    expect(contentDisposition('inline', null)).toBe('inline; filename="file"');
  });
});
