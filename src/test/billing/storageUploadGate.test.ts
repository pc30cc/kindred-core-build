// @vitest-environment node
/**
 * A workspace over its plan's storage limit stores no new file, whatever the
 * file is for: a file staged for a mail, the AI assistant's avatar, the
 * widget's launcher image. The quota's own answer is the route's, and nothing
 * reaches storage. (docs/STORAGE_LIMIT_POLICY.md)
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const state = vi.hoisted(() => ({ full: false, asked: [] as string[], uploaded: [] as string[] }));

vi.mock('../../../server/services/billing/planStops.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  storageUploadAllowed: async (_c: unknown, workspaceId: string, res: { status(code: number): { json(body: unknown): unknown } }) => {
    state.asked.push(workspaceId);
    if (state.full) res.status(403).json({ error: 'limit_reached', limit_key: 'storage_mb' });
    return !state.full;
  },
}));
vi.mock('../../../server/services/storage/index.js', async (importOriginal) => {
  const store = async (_c: unknown, input: { fileKey: string }) => {
    state.uploaded.push(input.fileKey);
    return { success: true, fileKey: input.fileKey, url: `https://files.test/${input.fileKey}` };
  };
  return { ...(await importOriginal<object>()), uploadFile: store, uploadForOwner: store };
});
vi.mock('../../../server/supabase.js', () => {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit', 'update', 'insert', 'upsert']) b[m] = () => b;
  b.single = async () => ({ data: { workspace_id: WS, metadata: {} }, error: null });
  b.maybeSingle = b.single;
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
  const client = { from: () => b, rpc: async () => ({ data: null, error: null }) };
  return { getServiceClient: () => client, getAnonClient: () => client };
});
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', isAdmin: false, role: 'owner' }),
  serverConfigOf: () => ({}),
}));
vi.mock('../../../server/routes/ai-agent/shared.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeMember: async () => ({ userId: 'u1', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  enforceModule: async () => true,
  requireModule: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({ assertPhoneVerificationSatisfied: async () => {} }));
vi.mock('../../../server/services/widget/entitlements.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveWidgetEntitlements: async () => ({ features: {}, maxDomains: 10 }),
}));
vi.mock('../../../server/services/email/inbox.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isLiveInbox: async () => false,
}));

const { emailInboxRouter } = await import('../../../server/routes/emailInbox.js');
const { assistantRouter } = await import('../../../server/routes/ai-agent/assistant.js');
const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use('/api/email-inbox', emailInboxRouter);
app.use('/api/ai-agent', assistantRouter);
app.use('/api/widget-settings', widgetSettingsRouter);

const uploads: Array<[string, () => request.Test]> = [
  ['a file staged for a mail', () => request(app)
    .post(`/api/email-inbox/${WS}/attachments?filename=offer.pdf&content_type=application/pdf`)
    .set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4'))],
  ['the AI assistant\'s avatar', () => request(app)
    .post('/api/ai-agent/settings/avatar')
    .send({ workspaceId: WS, filename: 'a.png', mimeType: 'image/png', dataBase64: PNG.toString('base64') })],
  ['the widget\'s launcher image', () => request(app)
    .post(`/api/widget-settings/${WS}/fab-image`)
    .send({ contentType: 'image/png', data: PNG.toString('base64') })],
];

beforeEach(() => {
  state.full = false;
  state.asked = [];
  state.uploaded = [];
});

describe('an upload that counts toward storage_mb', () => {
  it.each(uploads)('%s: refused over the limit, with nothing stored', async (_name, upload) => {
    state.full = true;
    const res = await upload();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'limit_reached', limit_key: 'storage_mb' });
    expect(state.asked).toEqual([WS]);
    expect(state.uploaded).toEqual([]);
  });

  it.each(uploads)('%s: stored under the limit', async (_name, upload) => {
    const res = await upload();
    expect(res.status).toBe(200);
    expect(state.uploaded).toHaveLength(1);
  });
});
