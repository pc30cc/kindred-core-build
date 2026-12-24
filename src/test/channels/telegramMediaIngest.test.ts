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
 *
 * And what the message says of its files afterwards: one that arrived is the
 * message's own, one that did not leaves a line an operator can read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, unknown>;
interface MockQueryBuilder {
  select: () => MockQueryBuilder;
  eq: (column: string, value: unknown) => MockQueryBuilder;
  in: (column: string, values: unknown[]) => Promise<{ data: Row[]; error: null }>;
  order: () => MockQueryBuilder;
  limit: () => MockQueryBuilder;
  maybeSingle: () => Promise<{ data: Row | null; error: null }>;
  insert: (payload: Row) => { select: () => { single: () => Promise<{ data: Row | null; error: null }> } };
  update: (patch: Row) => { eq: (column: string, value: unknown) => Promise<{ data: null; error: null }> };
}

const state: {
  attachmentRows: Row[];
  operations: Row[];
  /** The one conversation_messages row, or null when it is gone. */
  message: Row | null;
  queueOk: boolean;
  gateAllow: boolean;
  uploadOk: boolean;
} = { attachmentRows: [], operations: [], message: null, queueOk: true, gateAllow: true, uploadOk: true };

const sbMock = {
  from: (table: string) => {
    let wanted: unknown = null;
    const file = (id: unknown) => state.attachmentRows.find((row) => row.id === id);
    const builder: MockQueryBuilder = {
      select: () => builder,
      eq: (_column, value) => { wanted = value; return builder; },
      in: async (_column, ids) => ({ data: ids.map(file).filter((row): row is Row => !!row), error: null }),
      order: () => builder,
      limit: () => builder,
      maybeSingle: async () => ({
        data: table === 'conversation_messages' ? state.message : table === 'conversation_attachments' ? file(wanted) ?? null : null,
        error: null,
      }),
      insert: (payload: Row) => ({
        select: () => ({
          single: async () => {
            if (table === 'conversation_attachments') {
              const row: Row = { ...payload };
              state.attachmentRows.push(row);
              return { data: row, error: null };
            }
            return { data: null, error: null };
          },
        }),
      }),
      update: (patch: Row) => ({
        eq: async (_column, id) => {
          if (table === 'conversation_attachments') Object.assign(file(id) ?? {}, patch);
          if (table === 'conversation_messages' && state.message) Object.assign(state.message, patch);
          return { data: null, error: null };
        },
      }),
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

const { publishOperatorEvent } = vi.hoisted(() => ({ publishOperatorEvent: vi.fn(async () => undefined) }));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent }));

const operatorLocale = vi.hoisted(() => ({ current: 'en' as 'en' | 'fa' | 'tr' }));
vi.mock('../../../server/services/operatorLocale.js', () => ({ operatorFallbackLocale: async () => operatorLocale.current }));

const {
  requestTelegramMediaFetch, persistInboundAttachment, resolveInboundMimeType,
  recordMediaOutcomes, recordMediaFetchFailure, HARD_MAX_BYTES,
} = await import('../../../server/services/channels/telegram/mediaIngest.js');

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
  state.message = { conversation_id: 'conv-1', body: '', metadata: { channel: 'telegram' } };
  state.queueOk = true;
  state.gateAllow = true;
  state.uploadOk = true;
  operatorLocale.current = 'en';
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
    expect(state.message?.body).toContain('could not be received');
    expect(state.message?.metadata).toMatchObject({ attachments: [{ fileId: 'f1', status: 'failed' }] });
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

    it('one that was not finished is finished, whatever room is left by now', async () => {
      state.uploadOk = false;
      expect(await persistInboundAttachment(CONFIG, file)).toMatchObject({ status: 'failed', temporary: true });
      const key = state.attachmentRows[0].storage_path;

      state.uploadOk = true;
      state.gateAllow = false;
      expect(await persistInboundAttachment(CONFIG, file)).toMatchObject({ status: 'stored' });
      expect(state.attachmentRows).toMatchObject([{ status: 'uploaded', storage_path: key, error_message: null }]);
      expect(uploadFileMock.mock.lastCall?.[1]).toMatchObject({ fileKey: key });
    });

    it('two files of a message, and one file of two messages, are files of their own', async () => {
      await persistInboundAttachment(CONFIG, file);
      await persistInboundAttachment(CONFIG, { ...file, fileId: 'f2' });
      await persistInboundAttachment(CONFIG, { ...file, messageId: 'msg-2' });
      expect(new Set(state.attachmentRows.map((row) => row.id)).size).toBe(3);
    });

    it('only what may be over in a moment is worth another try', async () => {
      state.gateAllow = false;
      expect(await persistInboundAttachment(CONFIG, file)).not.toHaveProperty('temporary');
      expect(await persistInboundAttachment(CONFIG, { ...file, mimeType: 'application/zip' })).not.toHaveProperty('temporary');
      expect(await persistInboundAttachment(CONFIG, { ...file, bytes: bytes(HARD_MAX_BYTES + 1) })).not.toHaveProperty('temporary');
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
    expect(resolveInboundMimeType(input)).toBe(expected);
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
    state.message = { conversation_id: 'conv-1', body: '', metadata: { attachments: [{ fileId: 'f1', kind: 'photo', status: 'pending' }] } };
    await report([{ fileId: 'f1', kind: 'photo', status: 'stored', attachmentId: 'att-1' }]);
    expect(state.message).toMatchObject({
      body: '',
      metadata: { attachment_id: 'att-1', attachments: [{ fileId: 'f1', status: 'stored' }] },
    });
    expect(publishOperatorEvent).toHaveBeenCalledWith(CONFIG, expect.objectContaining({
      kind: 'conversation_updated', conversation_id: 'conv-1', workspace_id: baseInput.workspaceId, message_id: 'msg-1',
    }));
  });

  it('a file that did not arrive leaves a line, once, however often it is reported', async () => {
    await report(failed('download failed'));
    await report(failed('download failed'));
    expect(state.message?.body).toBe('📎 The customer sent a file that could not be received. If you need it, ask them to send it again.');
  });

  it('the line follows what the customer wrote and says what was wrong', async () => {
    state.message = { conversation_id: 'conv-1', body: 'my receipt', metadata: null };
    await report(failed('file_too_large'));
    expect(state.message.body).toMatch(/^my receipt\n\n📎 .*too large/);

    for (const [error, words] of [
      ['mime_type_not_allowed:application/zip', 'not supported'],
      ['storage_mb_limit_reached', 'storage is full'],
    ] as const) {
      state.message = { conversation_id: 'conv-1', body: '', metadata: null };
      await report(failed(error));
      expect(state.message.body).toContain(words);
    }
  });

  it('speaks the team\'s language', async () => {
    operatorLocale.current = 'fa';
    await report(failed('download failed'));
    expect(state.message?.body).toContain('مشتری فایلی فرستاد');
  });

  it('a fetch that failed as a whole reports every file it was for', async () => {
    await recordMediaFetchFailure(CONFIG, {
      workspace_id: baseInput.workspaceId,
      request: { message_id: 'msg-1', attachments: [{ file_id: 'f1', kind: 'photo' }, { file_id: 'f2', kind: 'video' }] },
    }, 'credential_missing');
    expect((state.message?.metadata as { attachments: Row[] }).attachments).toMatchObject([
      { fileId: 'f1', status: 'failed' }, { fileId: 'f2', status: 'failed' },
    ]);
    expect(state.message?.body).toContain('📎');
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
