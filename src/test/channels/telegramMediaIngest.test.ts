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
 *     entitlement gate, canonical row lifecycle, and redacted failures;
 *  3. a file that could not be stored for the moment is an error (the worker
 *     sends it again), and one sent again is stored once.
 *
 * And what the message says of its files afterwards: one that arrived is the
 * message's own, one that did not is kept with why, for every screen to tell.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { instagramToBotUpdates } from '../../../server/services/channels/instagram/toBotUpdate.js';
import { normalizeTelegramUpdate } from '../../../server/services/channels/telegram/normalize.js';
import { whatsappToBotUpdates } from '../../../server/services/channels/whatsapp/toBotUpdate.js';

type Row = Record<string, unknown>;
type Answer = { data: Row | Row[] | null; error: { code?: string; message: string } | null };

const state: {
  attachmentRows: Row[];
  operations: Row[];
  /** The one conversation_messages row, or null when it is gone. */
  message: Row | null;
  queueOk: boolean;
  gateAllow: boolean;
  /** What the limit answers when it does not allow. */
  gateStatus: number;
  uploadOk: boolean;
  /** Updates that fail before one goes through. */
  failUpdates: number;
  /** The error of the next insert. */
  insertError: Answer['error'];
  /** Files deleted from storage. */
  deleted: string[];
} = {
  attachmentRows: [], operations: [], message: null, queueOk: true, gateAllow: true, gateStatus: 403, uploadOk: true,
  failUpdates: 0, insertError: null, deleted: [],
};

const DB_DOWN: Answer = { data: null, error: { message: 'db down' } };

/** `conversation_attachments`, filtered as the code asks; any other table is empty. */
const sbMock = {
  from: (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let patch: Row | null = null;
    const run = (): Answer => {
      if (patch && state.failUpdates > 0) {
        state.failUpdates -= 1;
        return DB_DOWN;
      }
      const kept = table === 'conversation_attachments' ? state.attachmentRows : table === 'conversation_messages' && state.message ? [state.message] : [];
      const rows = kept.filter((row) => filters.every((f) => f(row)));
      if (patch) for (const row of rows) Object.assign(row, patch);
      return { data: rows.map((row) => ({ ...row })), error: null };
    };
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
      maybeSingle: async (): Promise<Answer> => ({ data: (run().data as Row[])[0] ?? null, error: null }),
      insert: (row: Row) => ({
        select: () => ({
          single: async (): Promise<Answer> => {
            const error = state.insertError;
            state.insertError = null;
            if (error) return { data: null, error };
            state.attachmentRows.push({ ...row });
            return { data: { ...row }, error: null };
          },
        }),
      }),
      update: (values: Row) => { patch = values; return builder; },
      then: <T,>(done: (answer: Answer) => T) => Promise.resolve(run()).then(done),
    };
    return builder;
  },
};

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => sbMock }));

vi.mock('../../../server/services/channels/operations.js', () => ({
  requestProviderOperation: async (_config: unknown, input: Row) => {
    if (!state.queueOk) throw new Error('provider operation insert failed');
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
  resolveStorageConfig: async () => ({ provider: 'local', localPath: '/tmp/storage', maxFileSizeMB: 20 }),
  getFileUrlWithConfig: (_c: unknown, key: string) => `https://cdn.example.com/${key}`,
}));

vi.mock('../../../server/middleware/featureGating.js', () => ({
  requireLimit: () => async (_req: unknown, res: { status: (c: number) => { json: (b: unknown) => void } }, next: () => void) => {
    if (state.gateAllow) return next();
    res.status(state.gateStatus).json({ error: state.gateStatus === 403 ? 'storage_mb limit reached' : 'usage_status_unavailable' });
  },
}));
vi.mock('../../../server/services/billing/usageResolvers.js', () => ({
  usageFnForLimit: () => () => 0,
}));

const { publishOperatorEvent } = vi.hoisted(() => ({ publishOperatorEvent: vi.fn(async () => undefined) }));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent }));

const {
  requestTelegramMediaFetch, persistInboundAttachment,
  recordMediaOutcomes, recordMediaFetchFailure, HARD_MAX_BYTES,
} = await import('../../../server/services/channels/telegram/mediaIngest.js');
const { inboundMediaType } = await import('../../../server/services/channels/mediaType.js');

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
  state.message = { id: 'msg-1', conversation_id: 'conv-1', body: '', metadata: { channel: 'telegram' } };
  state.queueOk = true;
  state.gateAllow = true;
  state.gateStatus = 403;
  state.uploadOk = true;
  state.failUpdates = 0;
  state.insertError = null;
  state.deleted = [];
  publishOperatorEvent.mockClear();
  uploadFileMock.mockClear();
  uploadFileMock.mockImplementation(async (_config, req) =>
    state.uploadOk
      ? { success: true, url: `https://cdn.example.com/${req.fileKey}` }
      : { success: false, error: 'disk full' },
  );
});

describe('requestTelegramMediaFetch (no provider I/O in Core)', () => {
  it('queues one operation for all the files of a message and stores nothing yet', async () => {
    await requestTelegramMediaFetch(CONFIG, {
      ...baseInput,
      provider: 'whatsapp',
      attachments: [{ fileId: 'f1', kind: 'photo', size: 100 }, { fileId: 'f2', kind: 'voice' }],
    });

    expect(state.operations).toHaveLength(1);
    expect(state.operations[0]).toMatchObject({
      operation: 'media_fetch',
      provider: 'whatsapp',
      integrationId: 'integ-1',
      request: { message_id: 'msg-1', attachments: [{ file_id: 'f1', kind: 'photo' }, { file_id: 'f2', kind: 'voice' }] },
    });
    expect(state.attachmentRows).toHaveLength(0);
  });

  it('files that could not even be queued are said to be missing', async () => {
    state.queueOk = false;
    await requestTelegramMediaFetch(CONFIG, { ...baseInput, attachments: [{ fileId: 'f1', kind: 'photo' }] });
    expect(state.message?.metadata).toMatchObject({ attachments: [{ fileId: 'f1', status: 'failed', error: 'provider operation insert failed' }] });
  });

  it('keeps the name and type of a file, which the one that does not come is told by', async () => {
    const file = { fileId: 'f1', kind: 'document', fileName: 'report.docx', mimeType: 'application/zip' };
    state.message = { id: 'msg-1', conversation_id: 'conv-1', body: '', metadata: { attachments: [{ ...file, status: 'pending' }] } };
    await requestTelegramMediaFetch(CONFIG, { ...baseInput, attachments: [file] });
    expect(state.operations[0]).toMatchObject({ request: { attachments: [{ file_name: 'report.docx', mime_type: 'application/zip' }] } });
    await recordMediaOutcomes(CONFIG, { workspaceId: baseInput.workspaceId, messageId: 'msg-1', outcomes: [{ fileId: 'f1', kind: 'document', status: 'failed', error: 'x' }] });
    expect(state.message?.metadata).toEqual({ attachments: [{ ...file, status: 'failed', error: 'x' }] });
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
    await requestTelegramMediaFetch(CONFIG, { ...baseInput, attachments: [] });
    expect(state.operations).toEqual([]);
  });
});

/** One photo, as the worker sends it. */
const send = (input: Partial<Parameters<typeof persistInboundAttachment>[1]> = {}) => persistInboundAttachment(CONFIG, {
  ...baseInput, fileId: 'f1', kind: 'photo', mimeType: 'image/jpeg', bytes: bytes(8), ...input,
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
    await expect(send()).rejects.toThrow('attachment_row_update_failed');
    expect(state.attachmentRows).toMatchObject([{ status: 'failed' }]);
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
    expect(outcome).toMatchObject({ error: 'file_too_large', limitMb: 25 });
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it('rejects a file larger than its storage takes', async () => {
    expect(await send({ bytes: bytes(20 * 1024 * 1024 + 1) })).toMatchObject({ status: 'failed', error: 'file_too_large', limitMb: 20 });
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

  it('marks the row failed when the upload itself fails, and says so to who sent it', async () => {
    state.uploadOk = false;
    await expect(send()).rejects.toThrow('disk full');
    expect(state.attachmentRows).toMatchObject([{ status: 'failed', error_message: 'disk full' }]);
  });

  it.each([
    ['the row could not be written', () => { state.insertError = { message: 'connection lost' }; }, 'attachment_row_insert_failed'],
    ['the limit could not be read', () => { state.gateAllow = false; state.gateStatus = 503; }, 'usage_status_unavailable'],
  ])('%s: nothing is decided about the file', async (_name, given, reason) => {
    given();
    await expect(send()).rejects.toThrow(reason);
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it.each(['23503', '22P05'])('a file whose message cannot carry it is refused for good (%s)', async (code) => {
    state.insertError = { code, message: 'refused' };
    expect(await send()).toMatchObject({ status: 'failed', error: 'attachment_row_refused' });
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  describe('handed over again (the answer of the first time was lost)', () => {
    const file = {
      workspaceId: baseInput.workspaceId, conversationId: 'conv-1', messageId: 'msg-1',
      fileId: 'f1', kind: 'photo', fileName: 'receipt.jpg', mimeType: 'image/jpeg', bytes: bytes(10),
    };

    it('a file that is here already is not stored a second time', async () => {
      const first = await persistInboundAttachment(CONFIG, file);
      const again = await persistInboundAttachment(CONFIG, file);
      expect(again).toEqual(first);
      expect(again).toMatchObject({ status: 'stored', attachmentId: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/) });
      expect(state.attachmentRows).toHaveLength(1);
      expect(uploadFileMock).toHaveBeenCalledTimes(1);
    });

    it('one that was not finished is finished, if there is still room for it', async () => {
      state.uploadOk = false;
      await expect(persistInboundAttachment(CONFIG, file)).rejects.toThrow('disk full');

      state.uploadOk = true;
      state.gateAllow = false;
      expect(await persistInboundAttachment(CONFIG, file)).toMatchObject({ status: 'failed', error: expect.stringContaining('storage_mb') });

      state.gateAllow = true;
      expect(await persistInboundAttachment(CONFIG, file)).toMatchObject({ status: 'stored' });
      expect(state.attachmentRows).toMatchObject([{ status: 'uploaded', error_message: null }]);
      expect(uploadFileMock.mock.lastCall?.[1]).toMatchObject({ fileKey: state.attachmentRows[0].storage_path });
    });

    it('two files of a message, and one file of two messages, are files of their own', async () => {
      await persistInboundAttachment(CONFIG, file);
      await persistInboundAttachment(CONFIG, { ...file, fileId: 'f2' });
      await persistInboundAttachment(CONFIG, { ...file, messageId: 'msg-2' });
      expect(new Set(state.attachmentRows.map((row) => row.id)).size).toBe(3);
    });

    it('only what may be over in a moment is worth another try', async () => {
      state.gateAllow = false;
      // Anything else is thrown, and sent again.
      expect(await persistInboundAttachment(CONFIG, file)).toMatchObject({ status: 'failed' });
      expect(await persistInboundAttachment(CONFIG, { ...file, mimeType: 'application/zip' })).toMatchObject({ status: 'failed' });
      expect(await persistInboundAttachment(CONFIG, { ...file, bytes: bytes(HARD_MAX_BYTES + 1) })).toMatchObject({ status: 'failed' });
    });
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

describe('a file sent again', () => {
  const keyOf = (call: number) => uploadFileMock.mock.calls[call][1].fileKey;

  it('is answered from its row once it is stored', async () => {
    const first = await send();
    // The limit is not asked either: its bytes are counted already.
    state.gateAllow = false;
    expect(await send()).toEqual(first);
    expect(uploadFileMock).toHaveBeenCalledTimes(1);
    expect(state.attachmentRows).toHaveLength(1);
  });

  it('takes the row of the attempt that failed, and what that one left goes', async () => {
    state.uploadOk = false;
    await expect(send()).rejects.toThrow('disk full');
    state.uploadOk = true;
    const outcome = await send();
    expect(outcome).toMatchObject({ status: 'stored', attachmentId: state.attachmentRows[0].id });
    expect(state.attachmentRows).toMatchObject([{ status: 'uploaded', error_message: null, storage_path: keyOf(1) }]);
    expect(state.deleted).toEqual([keyOf(0)]);
  });

  it('waits for the attempt that is still going on', async () => {
    let done!: () => void;
    uploadFileMock.mockImplementationOnce(() => new Promise((resolve) => { done = () => resolve({ success: true }); }));
    const first = send();
    await vi.waitFor(() => expect(uploadFileMock).toHaveBeenCalled());
    const second = send();
    done();
    expect(await second).toEqual(await first);
    expect(uploadFileMock).toHaveBeenCalledTimes(1);
    expect(state.attachmentRows).toHaveLength(1);
  });

  it('is left to the process that took it over', async () => {
    uploadFileMock.mockImplementationOnce(async () => {
      Object.assign(state.attachmentRows[0], { storage_path: 'the-other-one', status: 'uploading' });
      return { success: true };
    });
    await expect(send()).rejects.toThrow('attachment_row_update_failed');
    expect(state.attachmentRows).toMatchObject([{ storage_path: 'the-other-one', status: 'uploading' }]);
    expect(state.deleted).toEqual([keyOf(0)]);
  });

  it('is another file on another message, and another file of the same message', async () => {
    await send();
    await send({ messageId: 'msg-2' });
    await send({ fileId: 'f2' });
    expect(new Set(state.attachmentRows.map((row) => row.id)).size).toBe(3);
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

describe('what a received file is', () => {
  const jpeg = Buffer.from('ffd8ffe000104a464946', 'hex');
  const ogg = Buffer.from('OggS\0\0', 'latin1');
  const mp4 = Buffer.from('\0\0\0\x18ftypmp42', 'latin1');
  const unknown = bytes(16);

  it.each([
    ['a type with parameters (a WhatsApp voice message)', { kind: 'voice', mimeType: 'audio/ogg; codecs=opus', bytes: unknown }, 'audio/ogg'],
    ['another name for the same type', { kind: 'photo', mimeType: 'IMAGE/JPG', bytes: unknown }, 'image/jpeg'],
    ['a link without an extension: the file itself says it', { kind: 'photo', filePath: 'v/t1.0/12_n?stp=a.b', bytes: jpeg }, 'image/jpeg'],
    ['a type that says nothing: the file itself says it', { kind: 'voice', mimeType: 'binary/octet-stream', bytes: ogg }, 'audio/ogg'],
    ['a sound in a film container, sent as a voice message', { kind: 'voice', bytes: mp4 }, 'audio/mp4'],
    ['the same container sent as a video', { kind: 'video', bytes: mp4 }, 'video/mp4'],
    ['a film sent as a picture (an animated sticker)', { kind: 'photo', bytes: mp4 }, 'video/mp4'],
    ['an iPhone\'s picture, which no browser of ours shows', { kind: 'photo', bytes: Buffer.from('\0\0\0\x18ftypheic', 'latin1') }, 'image/heic'],
    ['a picture in the newest format', { kind: 'photo', bytes: Buffer.from('\0\0\0\x18ftypavif', 'latin1') }, 'image/avif'],
    ['a page where the picture should have been: an expired link', { kind: 'photo', bytes: Buffer.from('<!DOCTYPE html><title>Gone') }, 'text/html'],
    ['bytes nobody knows: its name', { kind: 'document', fileName: 'notes.txt', bytes: unknown }, 'text/plain'],
    ['a signed link: the name before the signature', { kind: 'document', filePath: 'files/bill.pdf?sig=a.png', bytes: unknown }, 'application/pdf'],
    ['nothing at all: how it was sent', { kind: 'photo', bytes: unknown }, 'image/jpeg'],
    ['nothing at all, sent as a document: not guessed', { kind: 'document', bytes: unknown }, 'application/octet-stream'],
  ])('%s', (_case, input, expected) => {
    expect(inboundMediaType({ ...input, declared: 'mimeType' in input ? input.mimeType : null })).toBe(expected);
  });

  it('keeps a readable name with an extension, whatever the provider sent', async () => {
    const stored = async (input: { kind: string; fileName?: string; filePath?: string; mimeType?: string; bytes: Buffer }) =>
      (await persistInboundAttachment(CONFIG, {
        workspaceId: baseInput.workspaceId, conversationId: 'conv-1', messageId: 'msg-1', fileId: input.filePath ?? 'f1', ...input,
      })).fileName;
    expect(await stored({ kind: 'photo', filePath: 'v/12_n?token=secret', bytes: jpeg })).toBe('12_n.jpg');
    expect(await stored({ kind: 'photo', filePath: 'media/AbC.jpg:large', bytes: jpeg })).toBe('AbC.jpg');
    expect(await stored({ kind: 'voice', mimeType: 'audio/ogg; codecs=opus', bytes: ogg })).toBe('voice.ogg');
  });
});

describe('what the message says of its files', () => {
  const report = (outcomes: Parameters<typeof recordMediaOutcomes>[1]['outcomes']) =>
    recordMediaOutcomes(CONFIG, { workspaceId: baseInput.workspaceId, messageId: 'msg-1', outcomes });
  const failed = (error: string) => [{ fileId: 'f1', kind: 'photo', status: 'failed' as const, error }];

  it('a file that arrived is the message\'s own, and no line is written', async () => {
    state.message = { id: 'msg-1', conversation_id: 'conv-1', body: '', metadata: { attachments: [{ fileId: 'f1', kind: 'photo', status: 'pending' }] } };
    await report([{ fileId: 'f1', kind: 'photo', status: 'stored', attachmentId: 'att-1' }]);
    expect(state.message).toMatchObject({
      body: '',
      metadata: { attachment_id: 'att-1', attachments: [{ fileId: 'f1', status: 'stored' }] },
    });
    expect(publishOperatorEvent).toHaveBeenCalledWith(CONFIG, expect.objectContaining({
      kind: 'conversation_updated', conversation_id: 'conv-1', workspace_id: baseInput.workspaceId, message_id: 'msg-1',
    }));
  });

  it('a file that did not arrive is kept with why, once, however often it is reported; the text stays what the customer wrote', async () => {
    state.message = { id: 'msg-1', conversation_id: 'conv-1', body: 'my receipt', metadata: null };
    await report(failed('file_too_large'));
    await report(failed('file_too_large'));
    expect(state.message).toMatchObject({ body: 'my receipt', metadata: { attachments: failed('file_too_large') } });
  });

  it('a fetch that failed as a whole reports every file it was for', async () => {
    await recordMediaFetchFailure(CONFIG, {
      workspace_id: baseInput.workspaceId,
      request: { message_id: 'msg-1', attachments: [{ file_id: 'f1', kind: 'photo' }, { file_id: 'f2', kind: 'video' }] },
    }, 'credential_missing');
    expect((state.message?.metadata as { attachments: Row[] }).attachments).toMatchObject([
      { fileId: 'f1', status: 'failed' }, { fileId: 'f2', status: 'failed' },
    ]);
    expect(state.message?.body).toBe('');
  });

  it('and says of a file that is here all the same that it is', async () => {
    const stored = await persistInboundAttachment(CONFIG, { ...baseInput, fileId: 'f1', kind: 'photo', mimeType: 'image/jpeg', bytes: bytes(10) });
    await recordMediaFetchFailure(CONFIG, {
      workspace_id: baseInput.workspaceId,
      request: { message_id: 'msg-1', attachments: [{ file_id: 'f1', kind: 'photo' }, { file_id: 'f2', kind: 'video' }] },
    }, 'operation_abandoned');
    expect(state.message?.metadata).toMatchObject({
      attachment_id: stored.attachmentId,
      attachments: [{ fileId: 'f1', status: 'stored' }, { fileId: 'f2', status: 'failed' }],
    });
  });

  it('a message that is gone is nobody\'s to write to', async () => {
    state.message = null;
    await report(failed('download failed'));
    expect(publishOperatorEvent).not.toHaveBeenCalled();
  });
});
