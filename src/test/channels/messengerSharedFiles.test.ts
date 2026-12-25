// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the provider payloads and test doubles are intentionally untyped. */
/**
 * Several files in one message of a customer. The shared update holds one
 * file, as Telegram's does (an album is one update per file), so a message of
 * Instagram or X with more becomes one update per file: each is stored, and
 * the text comes once, with the first.
 */
import { describe, expect, it } from 'vitest';
import { instagramToBotUpdates } from '../../../server/services/channels/instagram/toBotUpdate.js';
import { xDmEventsToBotUpdates } from '../../../server/services/channels/x/toBotUpdate.js';
import { normalizeTelegramUpdate } from '../../../server/services/channels/telegram/normalize.js';

const read = (updates: Record<string, any>[]) => updates.map((update) => {
  const message = normalizeTelegramUpdate(update, { workspaceId: 'w', integrationId: 'i', provider: 'instagram' });
  return {
    event: message?.providerEventId,
    chat: message?.externalChatId,
    text: message?.text,
    files: message?.attachments.map((file) => [file.kind, file.fileId]),
  };
});

const instagram = (attachments: Array<[string, string]>, text?: string) => instagramToBotUpdates({
  entry: [{ messaging: [{
    sender: { id: '778' }, timestamp: 1_760_000_000_000,
    message: { mid: 'mid.1', ...(text ? { text } : {}), attachments: attachments.map(([type, url]) => ({ type, payload: { url } })) },
  }] }],
});
const x = (mediaUrls: Array<{ kind: 'photo' | 'video'; url: string }>, text: string | null) => xDmEventsToBotUpdates([{
  id: '9001', text, senderId: '5', senderUsername: 'sara', dmConversationId: '5-9', createdAt: '2026-10-01T10:00:00Z', mediaUrls,
} as never], '9');

describe('several files in one message', () => {
  it('Instagram: each picture and the video are read, the text once', () => {
    expect(read(instagram([['image', 'https://cdn/1'], ['image', 'https://cdn/2'], ['video', 'https://cdn/3'], ['image', 'https://cdn/4']], 'My receipts'))).toEqual([
      { event: 'mid.1', chat: '778', text: 'My receipts', files: [['photo', 'https://cdn/1']] },
      { event: 'mid.1:2', chat: '778', text: '', files: [['photo', 'https://cdn/2']] },
      { event: 'mid.1:3', chat: '778', text: '', files: [['video', 'https://cdn/3']] },
      { event: 'mid.1:4', chat: '778', text: '', files: [['photo', 'https://cdn/4']] },
    ]);
  });

  it('X: each picture is read, the text once', () => {
    expect(read(x([{ kind: 'photo', url: 'https://pbs/1' }, { kind: 'photo', url: 'https://pbs/2' }], 'Two photos'))).toEqual([
      { event: '9001', chat: '5-9', text: 'Two photos', files: [['photo', 'https://pbs/1']] },
      { event: '9001:2', chat: '5-9', text: '', files: [['photo', 'https://pbs/2']] },
    ]);
  });

  it('one file, or text alone, is one update as before', () => {
    expect(read(instagram([['image', 'https://cdn/1']]))).toEqual([{ event: 'mid.1', chat: '778', text: '', files: [['photo', 'https://cdn/1']] }]);
    expect(read(instagram([], 'Hi'))).toEqual([{ event: 'mid.1', chat: '778', text: 'Hi', files: [] }]);
    expect(read(x([{ kind: 'video', url: 'https://pbs/1' }], null))).toEqual([{ event: '9001', chat: '5-9', text: '', files: [['video', 'https://pbs/1']] }]);
    expect(read(x([], 'Hi'))).toEqual([{ event: '9001', chat: '5-9', text: 'Hi', files: [] }]);
    // Nothing in it that can be read: the team is told so (messengerSharedContent.test.ts).
    expect(instagram([])).toMatchObject([{ message: { notice: { kind: 'unsupported' } } }]);
  });
});
