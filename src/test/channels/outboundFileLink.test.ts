// @vitest-environment node
/**
 * How long the link to an operator's file works: hours where the provider
 * fetches it for the message, a month where the message carries the link and
 * the customer opens it when they read it. The date is part of what is signed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, jobs: [] as Array<{ payload: { attachments: Array<{ url: string }> } }> }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/calls/rtcResolver.js', async (orig) => ({ ...(await orig<object>()), resolveSelfApiBaseUrl: async () => 'https://api.example.test' }));
vi.mock('../../../server/services/channels/jobs.js', async (orig) => ({
  ...(await orig<object>()),
  enqueueChannelJob: async (_sb: unknown, job: (typeof state.jobs)[number]) => { state.jobs.push(job); return 'job-1'; },
}));

const { dispatchOutboundFileIfChannelConversation, verifyAttachmentAccess } = await import('../../../server/services/channels/mediaOutbound.js');

const HOUR = 60 * 60 * 1000;

async function link(provider: string) {
  state.db.tables.conversations = [{ id: 'conv-1', metadata: { channel: provider, channel_integration_id: 'int-1', channel_chat_id: 'chat-1' } }];
  await expect(dispatchOutboundFileIfChannelConversation({} as never, {
    workspaceId: 'ws-1', conversationId: 'conv-1', messageId: 'm-1', attachmentId: 'att-1', caption: '',
  })).resolves.toEqual({ accepted: true, result: 'enqueued' });
  const query = new URL(state.jobs[0].payload.attachments[0].url).searchParams;
  return { exp: Number(query.get('exp')), sig: query.get('sig')! };
}

/** Whether the link still opens after `hours`. */
function opensAfter({ exp, sig }: { exp: number; sig: string }, hours: number) {
  vi.setSystemTime(Date.now() + hours * HOUR);
  return verifyAttachmentAccess('att-1', exp, sig);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  state.jobs = [];
  state.db = createFakeServiceDb();
  state.db.tables.conversation_attachments = [{ id: 'att-1', workspace_id: 'ws-1', message_id: 'm-1', mime_type: 'application/pdf', file_name: 'a.pdf', status: 'attached' }];
  return () => { vi.useRealTimers(); };
});

describe('the link to an operator\'s file', () => {
  it('X, whose message carries the link: opens for a month, and no longer', async () => {
    const given = await link('x');
    expect(opensAfter(given, 29 * 24)).toBe(true);
    expect(opensAfter(given, 2 * 24)).toBe(false);
  });

  it.each(['telegram', 'bale', 'whatsapp', 'instagram'])('%s, which fetches the file itself: some hours', async (provider) => {
    const given = await link(provider);
    expect(opensAfter(given, 5)).toBe(true);
    expect(opensAfter(given, 2)).toBe(false);
  });

  it('a later date than the signed one does not open it', async () => {
    const { exp, sig } = await link('x');
    expect(verifyAttachmentAccess('att-1', exp + 60, sig)).toBe(false);
  });
});
