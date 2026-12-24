/**
 * Inbound Telegram media — CORE SIDE behaviour after provider isolation.
 *
 * Core no longer downloads anything: the worker fetches the bytes and hands
 * them over. These tests pin the two halves Core still owns:
 *
 *  1. `requestTelegramMediaFetch` only ENQUEUES — it must never open a socket
 *     and must never place a credential in the job/operation payload;
 *  2. `persistInboundAttachment` keeps every guarantee the old in-Core
 *     download had: size cap, mime allow-list, the shared storage_mb
 *     entitlement gate, canonical row lifecycle, and redacted failures.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { instagramToBotUpdates } from '../../../server/services/channels/instagram/toBotUpdate.js';
import { normalizeTelegramUpdate } from '../../../server/services/channels/telegram/normalize.js';
import { whatsappToBotUpdates } from '../../../server/services/channels/whatsapp/toBotUpdate.js';

type Row = Record<string, unknown>;
type Updated = { data: Row[] | null; error: { message: string } | null };
type UpdateAnswer = Promise<Updated> & { select: () => Promise<Updated> };
interface MockQueryBuilder {
  select: () => MockQueryBuilder;
  eq: () => MockQueryBuilder;
  order: () => MockQueryBuilder;
  limit: () => MockQueryBuilder;
  maybeSingle: () => Promise<{ data: null; error: null }>;
  insert: (payload: Row) => { select: () => { single: () => Promise<{ data: Row | null; error: null }> } };
  update: (patch: Row) => { eq: () => UpdateAnswer };
}

const state: {
  attachmentRows: Row[];
  operations: Row[];
  gateAllow: boolean;
  uploadOk: boolean;
  /** Updates that fail before one goes through. */
  failUpdates: number;
  /** Files deleted from storage. */
  deleted: string[];
} = { attachmentRows: [], operations: [], gateAllow: true, uploadOk: true, failUpdates: 0, deleted: [] };

const sbMock = {
  from: (table: string) => {
    const builder: MockQueryBuilder = {
      select: () => builder,
      eq: () => builder,
      order: () => builder,
      limit: () => builder,
      maybeSingle: async () => ({ data: null, error: null }),
      insert: (payload: Row) => ({
        select: () => ({
          single: async () => {
            if (table === 'conversation_attachments') {
              const row: Row = { id: `att-${state.attachmentRows.length + 1}`, ...payload };
              state.attachmentRows.push(row);
              return { data: row, error: null };
            }
            return { data: null, error: null };
          },
        }),
      }),
      update: (patch: Row) => ({
        eq: () => {
          const row = table === 'conversation_attachments' ? state.attachmentRows.at(-1) : undefined;
          const failed = state.failUpdates > 0;
          if (failed) state.failUpdates -= 1;
          else if (row) Object.assign(row, patch);
          const answer: Updated = failed ? { data: null, error: { message: 'db down' } } : { data: row ? [row] : [], error: null };
          return Object.assign(Promise.resolve(answer), { select: async () => answer });
        },
      }),
    };
    return builder;
  },
};

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => sbMock }));

vi.mock('../../../server/services/channels/operations.js', () => ({
  requestProviderOperation: async (_config: unknown, input: Row) => {
    const operation: Row = { id: `op-${state.operations.length + 1}`, ...input };
    state.operations.push(operation);
    return operation;
  },
}));

const { uploadFileMock } = vi.hoisted(() => ({
  uploadFileMock: vi.fn(async (_config: unknown, req: { fileKey: string }): Promise<{ success: boolean; url?: string; error?: string }> => ({
    success: true,
    url: `https://cdn.example.com/${req.fileKey}`,
  })),
}));
vi.mock('../../../server/services/storage/index.js', () => ({
  uploadFile: uploadFileMock,
  deleteFile: async (_config: unknown, _workspaceId: string, key: string) => { state.deleted.push(key); return { success: true }; },
  resolveStorageConfig: async () => ({ provider: 'local', localPath: '/tmp/storage' }),
  getFileUrlWithConfig: (_c: unknown, key: string) => `https://cdn.example.com/${key}`,
}));

vi.mock('../../../server/middleware/featureGating.js', () => ({
  requireLimit: () => async (_req: unknown, res: { status: (c: number) => { json: (b: unknown) => void } }, next: () => void) => {
    if (state.gateAllow) return next();
    res.status(403).json({ error: 'storage_mb limit reached' });
  },
}));
vi.mock('../../../server/services/billing/usageResolvers.js', () => ({
  usageFnForLimit: () => () => 0,
}));

const { requestTelegramMediaFetch, persistInboundAttachment, HARD_MAX_BYTES } = await import(
  '../../../server/services/channels/telegram/mediaIngest.js'
);

const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as unknown as import('../../../server/config.js').ServerConfig;
const TOKEN = '123456:AAABBBCCCDDDEEEFFFGGGHHHIIIJJJKKK';

const baseInput = {
  // A real UUID — persistInboundAttachment's storage key now goes through
  // the central chatAttachmentKey() builder (server/services/storage/keys.ts),
  // which validates workspaceId as a UUID (it previously accepted any
  // string via ad-hoc interpolation with no validation at all).
  workspaceId: '11111111-1111-1111-1111-111111111111',
  integrationId: 'integ-1',
  conversationId: 'conv-1',
  messageId: 'msg-1',
};

function bytes(size: number): Buffer {
  return Buffer.alloc(size, 1);
}

beforeEach(() => {
  state.attachmentRows = [];
  state.operations = [];
  state.gateAllow = true;
  state.uploadOk = true;
  state.failUpdates = 0;
  state.deleted = [];
  uploadFileMock.mockClear();
  uploadFileMock.mockImplementation(async (_config, req) =>
    state.uploadOk
      ? { success: true, url: `https://cdn.example.com/${req.fileKey}` }
      : { success: false, error: 'disk full' },
  );
});

describe('requestTelegramMediaFetch (no provider I/O in Core)', () => {
  it('queues one operation and reports the attachments as pending', async () => {
    const { outcomes, operation } = await requestTelegramMediaFetch(CONFIG, {
      ...baseInput,
      attachments: [{ fileId: 'f1', kind: 'photo', size: 100 }],
    });

    expect(operation?.operation).toBe('media_fetch');
    expect(outcomes).toEqual([{ fileId: 'f1', kind: 'photo', status: 'pending' }]);
    expect(state.attachmentRows).toHaveLength(0); // nothing persisted yet
  });

  it('never puts a credential in the operation payload', async () => {
    await requestTelegramMediaFetch(CONFIG, {
      ...baseInput,
      attachments: [{ fileId: 'f1', kind: 'document', fileName: 'a.pdf', mimeType: 'application/pdf' }],
    });
    expect(JSON.stringify(state.operations)).not.toContain(TOKEN);
    expect(JSON.stringify(state.operations)).not.toContain('bot');
  });

  it('does nothing at all when there are no attachments', async () => {
    const { operation, outcomes } = await requestTelegramMediaFetch(CONFIG, { ...baseInput, attachments: [] });
    expect(operation).toBeNull();
    expect(outcomes).toEqual([]);
  });
});

describe('persistInboundAttachment (Core owns validation + storage)', () => {
  it('stores an allowed file and finalizes the canonical row', async () => {
    const outcome = await persistInboundAttachment(CONFIG, {
      workspaceId: '11111111-1111-1111-1111-111111111111',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      fileId: 'f1',
      kind: 'photo',
      filePath: 'photos/a.jpg',
      mimeType: 'image/jpeg',
      bytes: bytes(1024),
    });

    expect(outcome.status).toBe('stored');
    expect(outcome.mimeType).toBe('image/jpeg');
    expect(outcome.sizeBytes).toBe(1024);
    const row = state.attachmentRows[0];
    expect(row.status).toBe('uploaded');
    expect(row.uploaded_by_type).toBe('contact');
    // Now built via the central chatAttachmentKey() builder — shares its
    // shape with conversationAttachments.ts/widgetAttachments.ts (see that
    // file's own doc comment: "Identical convention").
    expect(row.storage_path).toContain('workspace/11111111-1111-1111-1111-111111111111/attachments/chat/');
  });

  it('a file whose row could not be written is not one that was stored', async () => {
    state.failUpdates = 2;
    const outcome = await persistInboundAttachment(CONFIG, {
      workspaceId: '11111111-1111-1111-1111-111111111111',
      conversationId: 'conv-1', messageId: 'msg-1', fileId: 'f1', kind: 'photo', mimeType: 'image/jpeg', bytes: bytes(8),
    });
    expect(outcome).toMatchObject({ status: 'failed', error: 'attachment_row_update_failed' });
    expect(state.deleted).toEqual([state.attachmentRows[0].storage_path]);
  });

  it('rejects a disallowed mime type without touching storage', async () => {
    const outcome = await persistInboundAttachment(CONFIG, {
      workspaceId: '11111111-1111-1111-1111-111111111111',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      fileId: 'f1',
      kind: 'document',
      fileName: 'evil.exe',
      mimeType: 'application/x-msdownload',
      bytes: bytes(10),
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.error).toContain('mime_type_not_allowed');
    expect(uploadFileMock).not.toHaveBeenCalled();
    expect(state.attachmentRows).toHaveLength(0);
  });

  it('rejects a file above the hard size cap', async () => {
    const outcome = await persistInboundAttachment(CONFIG, {
      workspaceId: '11111111-1111-1111-1111-111111111111',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      fileId: 'f1',
      kind: 'document',
      mimeType: 'application/pdf',
      bytes: bytes(HARD_MAX_BYTES + 1),
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.error).toContain('file_too_large');
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it('honours the SHARED storage_mb entitlement gate', async () => {
    state.gateAllow = false;
    const outcome = await persistInboundAttachment(CONFIG, {
      workspaceId: '11111111-1111-1111-1111-111111111111',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      fileId: 'f1',
      kind: 'photo',
      mimeType: 'image/png',
      bytes: bytes(10),
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.error).toContain('storage_mb');
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it('marks the row failed when the upload itself fails', async () => {
    state.uploadOk = false;
    const outcome = await persistInboundAttachment(CONFIG, {
      workspaceId: '11111111-1111-1111-1111-111111111111',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      fileId: 'f1',
      kind: 'photo',
      mimeType: 'image/png',
      bytes: bytes(10),
    });

    expect(outcome.status).toBe('failed');
    expect(state.attachmentRows[0].status).toBe('failed');
  });

  it('never leaks a bot token into a row or an outcome', async () => {
    const outcome = await persistInboundAttachment(CONFIG, {
      workspaceId: '11111111-1111-1111-1111-111111111111',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      fileId: 'f1',
      kind: 'photo',
      fileName: `${TOKEN}.jpg`,
      mimeType: 'image/jpeg',
      bytes: bytes(10),
    });

    const dump = JSON.stringify({ outcome, rows: state.attachmentRows });
    expect(dump).not.toContain(TOKEN);
  });
});

describe('the type of a file a customer sent', () => {
  const file = (head: string | number[], size = 64) => {
    const start = typeof head === 'string' ? Buffer.from(head, 'latin1') : Buffer.from(head);
    return Buffer.concat([start, Buffer.alloc(size)]);
  };
  const MP4 = file('\0\0\0\x18ftypmp42');
  const M4A = file('\0\0\0\x18ftypM4A ');
  const PNG = file([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  /** One attachment of a webhook body, read as the pipeline reads it and stored with the bytes the worker fetched. */
  const store = (updates: Record<string, unknown>[], provider: string, content: Buffer, filePath?: string) => {
    const attachment = normalizeTelegramUpdate(updates[0], { workspaceId: 'w', integrationId: 'i', provider })!.attachments![0];
    return persistInboundAttachment(CONFIG, {
      ...baseInput,
      fileId: attachment.fileId,
      kind: attachment.kind,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      filePath: filePath ?? attachment.fileId,
      bytes: content,
    });
  };
  const whatsapp = (type: string, media: Record<string, unknown>) => whatsappToBotUpdates({
    entry: [{ changes: [{ value: { messages: [{ id: 'wamid.1', from: '491700000001', timestamp: '1760000000', type, [type]: { id: '99', ...media } }] } }] }],
  });
  const instagram = (type: string) => instagramToBotUpdates({
    entry: [{ messaging: [{
      sender: { id: '778' }, timestamp: 1_760_000_000_000,
      message: { mid: 'mid.1', attachments: [{ type, payload: { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=12&signature=Ab.Cd' } }] },
    }] }],
  });

  it('a WhatsApp voice note is stored: the type is read without its parameters', async () => {
    const outcome = await store(whatsapp('audio', { mime_type: 'audio/ogg; codecs=opus', voice: true }), 'whatsapp', file('OggS'), 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1&ext=2&hash=Ab.Cd');
    expect(outcome).toMatchObject({ status: 'stored', mimeType: 'audio/ogg', fileName: 'audio.ogg' });
    expect(state.attachmentRows[0]).toMatchObject({ mime_type: 'audio/ogg', status: 'uploaded' });
  });

  it.each([
    ['video', MP4, 'video/mp4', 'video.mp4'],
    ['audio', MP4, 'audio/mp4', 'audio.m4a'],
    ['audio', M4A, 'audio/mp4', 'audio.m4a'],
    ['file', file('%PDF-1.7'), 'application/pdf', 'document.pdf'],
    ['image', file([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg', 'photo.jpg'],
    ['image', PNG, 'image/png', 'photo.png'],
    // Bytes that name no type: what Instagram called it decides.
    ['video', file('????'), 'video/mp4', 'video.mp4'],
    ['audio', file('????'), 'audio/mp4', 'audio.m4a'],
  ])('an Instagram %s, which comes with an address only, is what its bytes are', async (type, content, mimeType, fileName) => {
    expect(await store(instagram(type), 'instagram', content)).toMatchObject({ status: 'stored', mimeType, fileName });
  });

  it('a file named by its address keeps that name, without the query', async () => {
    const outcome = await persistInboundAttachment(CONFIG, {
      ...baseInput, fileId: 'x', kind: 'video', filePath: 'https://video.twimg.com/dm_video/1/vid/clip-7.mp4?tag=12', bytes: file('????'),
    });
    expect(outcome).toMatchObject({ status: 'stored', mimeType: 'video/mp4', fileName: 'clip-7.mp4' });
  });

  it.each([
    ['an unknown document', { kind: 'document', bytes: file('????') }],
    ['a program sent as a plain file', { kind: 'document', mimeType: 'application/octet-stream', fileName: 'setup.exe', bytes: file('MZ') }],
    ['a WebM video', { kind: 'video', bytes: file([0x1a, 0x45, 0xdf, 0xa3]) }],
  ])('%s is still refused', async (_name, input) => {
    const outcome = await persistInboundAttachment(CONFIG, { ...baseInput, fileId: 'x', ...input });
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toContain('mime_type_not_allowed');
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it('a PDF its sender called a plain file is a PDF', async () => {
    const outcome = await persistInboundAttachment(CONFIG, {
      ...baseInput, fileId: 'x', kind: 'document', mimeType: 'application/octet-stream', fileName: 'invoice', bytes: file('%PDF-1.4'),
    });
    expect(outcome).toMatchObject({ status: 'stored', mimeType: 'application/pdf', fileName: 'invoice.pdf' });
  });
});
