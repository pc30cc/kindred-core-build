import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDb, fakeSupabase } from './testing/fakeSupabase.js';
import type { ServerConfig } from '../../config.js';
import type { PlatformSupportSettings } from './settings.js';
import type { RequesterSnapshot } from './requester.js';

/**
 * Platform support end to end against an in-memory database: an operator's
 * chat arrives in the support workspace as a customer's would, is only ever
 * read back by that operator, ends and is rated, and the team's replies and
 * changes reach them. The inactivity close (migration 286): how a closed
 * conversation is shown, and a message that raced the close.
 */

const state = vi.hoisted(() => ({
  client: null as ReturnType<typeof fakeSupabase> | null,
  settings: { enabled: true, workspaceId: 'ws-support', updatedAt: null } as PlatformSupportSettings,
  online: true,
  nextOpenAt: null as string | null,
}));

vi.mock('../../supabase.js', () => ({ getServiceClient: () => state.client }));
vi.mock('./settings.js', () => ({ loadPlatformSupportSettings: async () => state.settings }));
vi.mock('../widget/availability.js', () => ({
  resolveAvailability: vi.fn(async () => ({
    state: state.online ? 'online' : 'offline',
    next_open_at: state.online ? null : state.nextOpenAt,
  })),
}));
vi.mock('../conversationLifecycle.js', () => ({
  applyInboundConversationLifecycle: vi.fn(async () => ({ transition: 'none', reason: 'test' })),
}));
vi.mock('../conversationEvents.js', () => ({ recordConversationEvent: vi.fn(async () => ({ ok: true })) }));
vi.mock('../realtime/publish.js', () => ({
  buildMessageEnvelope: (row: unknown) => ({ type: 'message', payload: row }),
  publishConversationEvent: vi.fn(async () => ({ ok: true })),
  publishSupportEvent: vi.fn(async () => undefined),
  publishOperatorEvent: vi.fn(async () => undefined),
}));
vi.mock('../push/index.js', () => ({ notifyInboundMessage: vi.fn(), notifySupportReply: vi.fn() }));
vi.mock('../storage/urlResolver.js', () => ({
  createStorageUrlResolver: () => ({
    user: async (id: string, key: string | null) => (key ? `https://cdn.example/${id}.png` : null),
    workspace: async (id: string, key: string | null) => (key ? `https://cdn.example/workspace/${id}/${key}` : null),
  }),
}));
vi.mock('../storage/index.js', () => ({
  resolveStorageConfig: vi.fn(async () => ({ provider: 'bunny_storage' })),
  uploadFile: vi.fn(async () => ({ success: true, provider: 'arvan_storage' })),
  downloadFile: vi.fn(async () => ({ success: true, data: Buffer.from('file bytes') })),
  deleteFile: vi.fn(async () => ({ success: true })),
}));
vi.mock('../storage/keys.js', () => {
  // Every upload has a key of its own, as the real builder's uuid makes it.
  let keys = 0;
  return {
    chatAttachmentKey: ({ workspaceId, fileName }: { workspaceId: string; fileName: string }) =>
      `workspace/${workspaceId}/attachments/chat/2026/09/key${++keys}-${fileName}`,
  };
});

import {
  attachmentFile,
  markRead,
  onTeamReply,
  rateConversation,
  sendAttachment,
  sendMessage,
  supportHistory,
  supportStatus,
  SupportError,
} from './service.js';
import { onSupportConversationChanged } from './changes.js';
import { notifyInboundMessage, notifySupportReply } from '../push/index.js';
import { publishOperatorEvent, publishSupportEvent } from '../realtime/publish.js';
import { deleteFile, uploadFile } from '../storage/index.js';
import { applyInboundConversationLifecycle } from '../conversationLifecycle.js';

const config = {} as ServerConfig;
let db: FakeDb;
let seq = 0;

/** A fresh operator in a customer workspace, with a profile photo. */
function operator(name = 'Sara Ahmadi', email = `sara${++seq}@customer.example`) {
  const userId = `user-${seq}-${Math.random().toString(36).slice(2, 8)}`;
  const workspaceId = `ws-customer-${seq}`;
  db.table('profiles').push({ id: userId, full_name: name, email, avatar_storage_key: `users/${userId}/avatar/a.png` });
  db.table('workspaces').push({ id: workspaceId, name: `Shop ${seq}` });
  db.table('workspace_members').push({ workspace_id: workspaceId, user_id: userId, role: 'owner', created_at: db.now() });
  return { userId, workspaceId, email };
}

let clientSeq = 0;
const nextId = () => `client-${String(++clientSeq).padStart(4, '0')}`;

function say(
  userId: string,
  body: string,
  clientMessageId = nextId(),
  extra: Partial<{ sourceWorkspaceId: string; conversationId: string }> = {},
) {
  return sendMessage(config, userId, { body, clientMessageId, client: 'android', ...extra });
}

/** An agent's reply, as the inbox writes it. */
function teamSays(conversationId: string, body: string) {
  db.table('conversation_messages').push({
    id: `m-${Math.random().toString(36).slice(2, 10)}`,
    conversation_id: conversationId,
    sender_type: 'agent',
    sender_id: 'agent-1',
    body,
    created_at: db.now(),
    metadata: { source: 'inbox' },
  });
}

/** The conversation's messages and notices, without the team's card of who is asking. */
function messages() {
  return db.table('conversation_messages').filter((m) => (m.metadata as { kind?: string } | null)?.kind !== 'platform_support_requester');
}

function setStatus(conversationId: string, status: string) {
  const row = db.table('conversations').find((c) => c.id === conversationId)!;
  row.status = status;
  row.updated_at = db.now();
}

async function rejects(promise: Promise<unknown>, status: number, code: string) {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(SupportError);
  expect(err.status).toBe(status);
  expect(err.code).toBe(code);
}

beforeEach(() => {
  vi.clearAllMocks();
  db = new FakeDb();
  state.client = fakeSupabase(db);
  state.settings = { enabled: true, workspaceId: 'ws-support', updatedAt: null };
  state.online = true;
  state.nextOpenAt = null;
  db.table('workspaces').push({ id: 'ws-support', name: 'Webyar Support' });
  db.table('profiles').push({ id: 'agent-1', full_name: 'Reza (Support)', email: 'reza@platform.example', avatar_storage_key: null });
  db.table('workspace_members').push({ workspace_id: 'ws-support', user_id: 'agent-1', role: 'owner', created_at: db.now() });
});

describe('status', () => {
  it('is off until Super Admin turns it on and names a workspace', async () => {
    const { userId } = operator();
    state.settings = { ...state.settings, enabled: false };
    expect((await supportStatus(config, userId)).enabled).toBe(false);
    state.settings = { ...state.settings, enabled: true, workspaceId: null };
    expect((await supportStatus(config, userId)).enabled).toBe(false);
  });

  it('says whether the team is online, names it, and is offered to the team too', async () => {
    const { userId } = operator();
    expect(await supportStatus(config, userId)).toEqual({
      enabled: true,
      available: true,
      online: true,
      teamName: 'Webyar Support',
      teamAvatar: null,
      unread: 0,
      hours: null,
      nextOpenAt: null,
    });
    // With a logo in the workspace's branding, the app shows it as the team's face.
    db.table('workspace_branding').push({ workspace_id: 'ws-support', logo_url: null, logo_storage_key: 'workspace/ws-support/branding/logo.png' });
    expect((await supportStatus(config, userId)).teamAvatar).toBe(
      'https://cdn.example/workspace/ws-support/workspace/ws-support/branding/logo.png',
    );
    db.table('workspace_branding')[0].logo_url = 'https://brand.example/logo.svg';
    expect((await supportStatus(config, userId)).teamAvatar).toBe('https://brand.example/logo.svg');
    expect((await supportStatus(config, 'agent-1')).available).toBe(true);
  });

  it('while closed, gives the business hours and when it opens', async () => {
    const { userId } = operator();
    state.online = false;
    state.nextOpenAt = '2026-10-03T05:30:00.000Z';
    db.table('widget_settings').push({
      workspace_id: 'ws-support',
      business_hours: {
        enabled: true,
        timezone: 'Asia/Tehran',
        weekly: {
          sat: [{ from: '09:00', to: '17:00' }],
          thu: [{ from: '09:00', to: '13:00' }],
          fri: [],
          sun: [{ from: '25:00', to: 'x' }],
        },
      },
    });
    const status = await supportStatus(config, userId);
    expect(status.online).toBe(false);
    expect(status.nextOpenAt).toBe('2026-10-03T05:30:00.000Z');
    expect(status.hours).toEqual({
      timezone: 'Asia/Tehran',
      weekly: { sat: [{ from: '09:00', to: '17:00' }], thu: [{ from: '09:00', to: '13:00' }] },
    });
  });
});

describe('writing', () => {
  it('arrives in the support inbox as a customer conversation, from the app it was sent from', async () => {
    const { userId, workspaceId, email } = operator('Sara Ahmadi');
    const { conversation, item } = await say(userId, 'Salam, email connect nemishe', 'client-first', { sourceWorkspaceId: workspaceId });

    expect(item).toMatchObject({ kind: 'message', author: 'me', body: 'Salam, email connect nemishe', clientMessageId: 'client-first' });
    expect(conversation).toMatchObject({ status: 'open', canRate: false, rating: null });

    const [row] = db.table('conversations');
    expect(row.workspace_id).toBe('ws-support');
    expect(row.metadata).toMatchObject({ channel: 'platform_support', client_platform: 'android' });
    const [contact] = db.table('contacts');
    expect(contact).toMatchObject({ name: 'Sara Ahmadi', email, avatar_url: `https://cdn.example/${userId}.png` });
    expect(contact.metadata).toMatchObject({
      channel: 'platform_support',
      platform_user_id: userId,
      platform_workspace_id: workspaceId,
      platform_workspace_name: expect.stringMatching(/^Shop /),
      client_platform: 'android',
    });
    expect(row.contact_id).toBe(contact.id);
    expect(notifyInboundMessage).toHaveBeenCalledWith(
      config,
      expect.objectContaining({ workspaceId: 'ws-support', channel: 'platform_support', senderName: 'Sara Ahmadi', actorId: userId }),
    );
  });

  it('is safe to retry: the same client id is the same message in the same conversation', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one', 'client-retry');
    const again = await say(userId, 'one', 'client-retry');
    expect(again.item.id).toBe(first.item.id);
    expect(again.conversation.id).toBe(first.conversation.id);
    expect(messages()).toHaveLength(1);
    expect(db.table('conversations')).toHaveLength(1);
  });

  it('sent again while the first send is still running, is one message, told to the team once', async () => {
    const { userId } = operator();
    const { conversation } = await say(userId, 'hello');
    vi.clearAllMocks();
    const send = () => say(userId, 'one more thing', 'client-raced', { conversationId: conversation.id });
    const [first, second] = await Promise.all([send(), send()]);
    expect(second.item.id).toBe(first.item.id);
    expect(messages()).toHaveLength(2);
    expect(notifyInboundMessage).toHaveBeenCalledTimes(1);
    expect(applyInboundConversationLifecycle).toHaveBeenCalledTimes(1);
    expect(publishSupportEvent).toHaveBeenCalledTimes(1);
  });

  it('keeps writing to the open conversation, and starts a new one once it has ended', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    const second = await say(userId, 'two');
    expect(second.conversation.id).toBe(first.conversation.id);

    teamSays(first.conversation.id, 'Done.');
    setStatus(first.conversation.id, 'resolved');
    const third = await say(userId, 'three');
    expect(third.conversation.id).not.toBe(first.conversation.id);
    // The ended one was not reopened.
    expect(db.table('conversations').find((c) => c.id === first.conversation.id)!.status).toBe('resolved');

    const history = await supportHistory(config, userId);
    expect(history.conversations.map((c) => c.id)).toEqual([first.conversation.id, third.conversation.id]);
    expect(history.activeConversationId).toBe(third.conversation.id);
    expect(history.items.map((i) => i.body)).toEqual(['one', 'two', 'Done.', 'three']);
  });

  it('writes only to the conversation the app shows: once it has ended, the message is refused, not moved', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    const second = await say(userId, 'two', nextId(), { conversationId: first.conversation.id });
    expect(second.conversation.id).toBe(first.conversation.id);

    teamSays(first.conversation.id, 'Solved.');
    setStatus(first.conversation.id, 'resolved');
    await rejects(say(userId, 'three', nextId(), { conversationId: first.conversation.id }), 409, 'conversation_ended');
    expect(db.table('conversations')).toHaveLength(1);
    expect(messages().map((m) => m.body)).toEqual(['one', 'two', 'Solved.']);
    expect(db.table('conversations')[0].status).toBe('resolved');

    // Asked for a new conversation, the operator gets one.
    const fresh = await say(userId, 'three');
    expect(fresh.conversation.id).not.toBe(first.conversation.id);
    expect((await supportHistory(config, userId)).activeConversationId).toBe(fresh.conversation.id);
  });

  it('returns a message that landed before its conversation ended, when the app retries it', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    const sent = await say(userId, 'two', 'client-late', { conversationId: first.conversation.id });
    setStatus(first.conversation.id, 'closed');
    const again = await say(userId, 'two', 'client-late', { conversationId: first.conversation.id });
    expect(again.item.id).toBe(sent.item.id);
    expect(again.conversation.status).toBe('closed');
    expect(messages()).toHaveLength(2);
  });

  it('refuses a file for an ended conversation as it refuses a message', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    setStatus(first.conversation.id, 'resolved');
    await rejects(
      sendAttachment(config, userId, {
        fileName: 'a.png',
        mimeType: 'image/png',
        data: Buffer.from('png').toString('base64'),
        clientMessageId: nextId(),
        conversationId: first.conversation.id,
        client: 'android',
      }),
      409,
      'conversation_ended',
    );
    expect(db.table('conversation_attachments')).toHaveLength(0);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('never writes to somebody else\'s conversation', async () => {
    const sara = operator();
    const ali = operator('Ali Karimi');
    const hers = await say(sara.userId, 'mine');
    await rejects(say(ali.userId, 'hello', nextId(), { conversationId: hers.conversation.id }), 404, 'conversation_not_found');
    await rejects(say(ali.userId, 'hello', nextId(), { conversationId: 'not-a-uuid' }), 404, 'conversation_not_found');
    expect(messages().map((m) => m.body)).toEqual(['mine']);
  });

  it('treats a conversation left with the previous support team as ended', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    db.table('workspaces').push({ id: 'ws-support-2', name: 'New Support' });
    state.settings = { ...state.settings, workspaceId: 'ws-support-2' };
    expect((await supportHistory(config, userId)).activeConversationId).toBeNull();
    await rejects(say(userId, 'two', nextId(), { conversationId: first.conversation.id }), 409, 'conversation_ended');
    const fresh = await say(userId, 'two');
    expect(fresh.conversation.id).not.toBe(first.conversation.id);
    expect(db.table('conversations').find((c) => c.id === fresh.conversation.id)!.workspace_id).toBe('ws-support-2');
  });

  it('opens each new conversation with who is asking — account, workspaces, plan, usage — for the team alone', async () => {
    const { userId, workspaceId, email } = operator('Sara Ahmadi');
    const profile = db.table('profiles').find((p) => p.id === userId)!;
    Object.assign(profile, { phone: '+989121234567', company_name: 'Sara Shop', created_at: '2026-08-01T09:00:00.000Z' });
    db.table('workspace_members').push({ workspace_id: workspaceId, user_id: 'colleague-1', role: 'agent', created_at: db.now() });
    db.table('billing_plans').push({
      id: 'plan-pro',
      name: 'Startup',
      slug: 'pro',
      is_free: false,
      localized: { fa: { name: 'شروع' } },
      limits: { max_agents: 3, max_conversations: 1000, max_visitors: -1, max_contacts: 500, ai_credits_per_month: 0, storage_mb: 512 },
    });
    db.table('workspace_subscriptions').push({
      workspace_id: workspaceId,
      plan_id: 'plan-pro',
      status: 'active',
      billing_interval: 'monthly',
      current_period_start: '2026-09-15T00:00:00.000Z',
      current_period_end: '2026-10-15T00:00:00.000Z',
      trial_end: null,
      cancel_at_period_end: false,
      created_at: '2026-06-01T08:00:00.000Z',
    });
    // The card shows the subscription's own period (simple billing keeps it
    // there; billing v2's period rows are no longer read).
    db.table('workspace_usage_counters').push({
      workspace_id: workspaceId,
      period: new Date().toISOString().slice(0, 7),
      conversations_count: 42,
      messages_count: 310,
      visitors_count: 900,
      ai_credits_used: 0,
      storage_bytes: 1024,
    });
    db.table('contacts').push({ id: 'c-1', workspace_id: workspaceId, name: 'A customer' });

    const first = await say(userId, 'hello', nextId(), { sourceWorkspaceId: workspaceId });
    const rows = db.table('conversation_messages').filter((m) => m.conversation_id === first.conversation.id);
    // The card comes first, then the operator's message.
    expect(rows.map((m) => m.sender_type)).toEqual(['system', 'contact']);
    const card = rows[0].metadata as unknown as RequesterSnapshot;
    expect(card.kind).toBe('platform_support_requester');
    expect(card.internal).toBe(true);
    expect(card.user).toMatchObject({
      name: 'Sara Ahmadi',
      email,
      phone: '+989121234567',
      company: 'Sara Shop',
      member_since: '2026-08-01T09:00:00.000Z',
      client_platform: 'android',
      source_workspace: expect.stringMatching(/^Shop /),
    });
    expect(card.workspace_count).toBe(1);
    const ws = card.workspaces[0];
    expect(ws).toMatchObject({ id: workspaceId, role: 'owner' });
    expect(ws.plan).toMatchObject({
      name: 'Startup',
      names: { fa: 'شروع' },
      status: 'active',
      // Bought (or last renewed) and when it runs out.
      period_start: '2026-09-15T00:00:00.000Z',
      period_end: '2026-10-15T00:00:00.000Z',
      billing_interval: 'monthly',
      started_at: '2026-06-01T08:00:00.000Z',
    });
    expect(ws.operators).toEqual({ used: 2, limit: 3 });
    expect(ws.contacts).toEqual({ used: 1, limit: 500 });
    expect(ws.usage.conversations).toEqual({ used: 42, limit: 1000 });
    expect(ws.usage.visitors).toEqual({ used: 900, limit: -1 });
    // Storage in MB; storage_limit_gb is only a value computed from it for
    // installed native apps. The monthly AI credit is what the plan grants.
    expect(ws.usage).toMatchObject({ storage_limit_mb: 512, storage_limit_gb: 0.5, ai_monthly_credit_irr: 0 });
    expect(String(rows[0].body)).toContain('Startup (active) 2026-09-15 → 2026-10-15');

    // The operator never sees it, and the same conversation gets no second card.
    await say(userId, 'more');
    expect((await supportHistory(config, userId)).items.map((i) => i.body)).toEqual(['hello', 'more']);
    expect(db.table('conversation_messages').filter((m) => m.sender_type === 'system')).toHaveLength(1);

    // A new conversation after the end: a fresh card.
    setStatus(first.conversation.id, 'resolved');
    const next = await say(userId, 'again');
    const cards = db.table('conversation_messages').filter((m) => m.sender_type === 'system');
    expect(cards.map((m) => m.conversation_id)).toEqual([first.conversation.id, next.conversation.id]);
  });

  it('refuses an empty message', async () => {
    const { userId } = operator();
    await rejects(say(userId, '   '), 400, 'invalid_body');
  });

  it('is off when support is', async () => {
    const { userId } = operator();
    state.settings = { ...state.settings, enabled: false };
    await rejects(say(userId, 'hello'), 404, 'support_disabled');
  });
});

describe('the operator as the team\'s contact', () => {
  const contacts = () => db.table('contacts').filter((c) => c.workspace_id === 'ws-support');
  const meta = (row: Record<string, unknown>) => row.metadata as Record<string, unknown>;
  const contactOf = (conversationId: string) =>
    contacts().find((c) => c.id === db.table('conversations').find((conv) => conv.id === conversationId)!.contact_id)!;

  function addContact(fields: Record<string, unknown>) {
    const row = {
      id: `contact-${Math.random().toString(36).slice(2, 10)}`,
      workspace_id: 'ws-support', name: null, email: null, avatar_url: null, avatar_storage_key: null, metadata: {}, ...fields,
    };
    db.table('contacts').push(row);
    return row;
  }

  it('is the contact the team already keeps under their email', async () => {
    const { userId, email } = operator();
    const kept = addContact({ name: 'S. Ahmadi', email, metadata: { source: 'import', city: 'Shiraz' } });
    const { conversation } = await say(userId, 'hello');
    expect(contacts()).toHaveLength(1);
    expect(contactOf(conversation.id)).toMatchObject({ id: kept.id, name: 'Sara Ahmadi', email });
    expect(meta(contactOf(conversation.id))).toMatchObject({ platform_user_id: userId, city: 'Shiraz' });
  });

  it('is that contact however the team spelled the address', async () => {
    const { userId } = operator('Ali Karimi', 'ali.karimi@customer.example');
    const kept = addContact({ name: 'A. Karimi', email: 'Ali.Karimi@Customer.example', metadata: { source: 'import' } });
    const { conversation } = await say(userId, 'hello');
    expect(contacts()).toHaveLength(1);
    expect(contactOf(conversation.id)).toMatchObject({ id: kept.id, name: 'Ali Karimi', email: 'Ali.Karimi@Customer.example' });
    expect(meta(contactOf(conversation.id))).toMatchObject({ platform_user_id: userId, source: 'platform_support' });
    await say(userId, 'and one more', nextId(), { conversationId: conversation.id });
    expect(contacts()).toHaveLength(1);
    // Another address is another person, whatever characters it holds.
    const other = operator('A. B.', 'a_b@customer.example');
    const lookalike = addContact({ name: 'Somebody', email: 'AxB@customer.example' });
    const second = await say(other.userId, 'hello');
    expect(contactOf(second.conversation.id)).toMatchObject({ name: 'A. B.', email: other.email });
    expect(lookalike).toMatchObject({ name: 'Somebody', email: 'AxB@customer.example', metadata: {} });
  });

  it('follows their profile while somebody else\'s contact holds the address in capitals', async () => {
    const { userId } = operator('Sara Ahmadi', 'sara.a@customer.example');
    const theirs = addContact({ name: 'Somebody', email: 'Sara.A@customer.example', metadata: { source: 'widget', visitor_id: 'visitor-3' } });
    const { conversation } = await say(userId, 'hello');
    expect(contactOf(conversation.id)).toMatchObject({ name: 'Sara Ahmadi', email: null });
    db.table('profiles').find((p) => p.id === userId)!.full_name = 'Sara A.';
    await say(userId, 'again', nextId(), { conversationId: conversation.id });
    expect(contactOf(conversation.id)).toMatchObject({ name: 'Sara A.', email: null });
    expect(theirs).toMatchObject({ name: 'Somebody', email: 'Sara.A@customer.example' });
    expect(contacts()).toHaveLength(2);
  });

  it.each([
    ['who only typed that email', null],
    ['who typed that email, then another one', 'other@customer.example'],
  ])('is never a website visitor\'s, %s: theirs is a new one, and the address goes to it', async (_whose, typedLater) => {
    const { userId, email } = operator();
    const visitor = addContact({ name: 'Somebody', email, metadata: { source: 'widget', visitor_id: 'visitor-1', unverified_email: typedLater ?? email } });
    const { conversation } = await say(userId, 'about my account');
    const mine = contactOf(conversation.id);
    expect(mine.id).not.toBe(visitor.id);
    expect(mine).toMatchObject({ name: 'Sara Ahmadi', email });
    expect(meta(mine).visitor_id).toBeUndefined();
    // The visitor keeps their own contact, and the team what they typed.
    expect(contacts().find((c) => c.id === visitor.id)).toMatchObject({
      name: 'Somebody', email: null,
      metadata: { source: 'widget', visitor_id: 'visitor-1', unverified_email: email, ...(typedLater ? { other_email: typedLater } : {}) },
    });
    // The next message stays with the operator's contact.
    await say(userId, 'and one more', nextId(), { conversationId: conversation.id });
    expect(contacts()).toHaveLength(2);
  });

  it.each([
    ['a website visitor\'s contact', { source: 'widget', visitor_id: 'visitor-2' }],
    ['another channel\'s contact', { source: 'telegram', channel: 'telegram', channel_identity: 'telegram:42' }],
    ['another operator\'s contact', { source: 'platform_support', channel: 'platform_support', channel_identity: 'platform_support:user-other' }],
  ])('is not %s, whoever put the email on it: that one is left as it is', async (_whose, metadata) => {
    const { userId, email } = operator();
    const theirs = addContact({ name: 'Somebody', email, metadata });
    const before = structuredClone(theirs);
    const { conversation } = await say(userId, 'hello');
    const mine = contactOf(conversation.id);
    expect(mine.id).not.toBe(theirs.id);
    expect(mine).toMatchObject({ name: 'Sara Ahmadi', email: null });
    expect(meta(mine)).toMatchObject({ platform_user_id: userId, channel_identity: `platform_support:${userId}` });
    expect(theirs).toEqual(before);

    // Their profile still follows them while the address stays taken…
    db.table('profiles').find((p) => p.id === userId)!.full_name = 'Sara A.';
    await say(userId, 'again', nextId(), { conversationId: conversation.id });
    expect(contactOf(conversation.id)).toMatchObject({ id: mine.id, name: 'Sara A.', email: null });
    // …and the address joins it once it is free.
    theirs.email = null as never;
    await say(userId, 'and again', nextId(), { conversationId: conversation.id });
    expect(contactOf(conversation.id)).toMatchObject({ id: mine.id, email });
    expect(contacts()).toHaveLength(2);
  });
});

describe('history', () => {
  it('shows who joined, never an internal notice, and the team by name', async () => {
    const { userId } = operator();
    const { conversation } = await say(userId, 'help');
    const push = (sender_type: string, body: string, metadata: Record<string, unknown>) =>
      db.table('conversation_messages').push({
        id: `sys-${Math.random().toString(36).slice(2, 8)}`,
        conversation_id: conversation.id,
        sender_type,
        body,
        created_at: db.now(),
        metadata,
      });
    push('system', 'Reza joined the conversation.', { kind: 'routing_agent_joined', agent_name: 'Reza (Support)' });
    push('system', 'Ali unassigned this conversation', { kind: 'conversation_unassigned', internal: true });
    push('system', 'Ali transferred this conversation to Mina', { kind: 'conversation_transferred', to_name: 'Mina' });
    push('system', 'Rated 5/5', { kind: 'support_rating', internal: true, score: 5 });
    teamSays(conversation.id, 'On it!');

    const { items } = await supportHistory(config, userId);
    expect(items.map((i) => [i.kind, i.author, i.kind === 'joined' ? i.senderName : i.body])).toEqual([
      ['message', 'me', 'help'],
      ['joined', 'team', 'Reza (Support)'],
      ['joined', 'team', 'Mina'],
      ['message', 'team', 'On it!'],
    ]);
    expect(items[3].senderName).toBe('Reza (Support)');
  });

  it('counts what the team wrote until the operator reads it', async () => {
    const { userId } = operator();
    const { conversation } = await say(userId, 'help');
    teamSays(conversation.id, 'On it!');
    teamSays(conversation.id, 'Fixed.');
    expect((await supportStatus(config, userId)).unread).toBe(2);

    await markRead(config, userId);
    expect((await supportStatus(config, userId)).unread).toBe(0);
    expect(publishSupportEvent).toHaveBeenCalledWith(config, userId, expect.any(Array), expect.objectContaining({ kind: 'support_read' }));
  });

  it('is the operator\'s own and nobody else\'s', async () => {
    const sara = operator('Sara');
    const ali = operator('Ali');
    const { conversation, item } = await say(sara.userId, 'private');

    expect(await supportHistory(config, ali.userId)).toEqual({ conversations: [], items: [], activeConversationId: null });
    await rejects(rateConversation(config, ali.userId, conversation.id, { score: 5 }), 404, 'conversation_not_found');
    expect(item.author).toBe('me');
  });
});

describe('rating', () => {
  it('is offered once a conversation the team answered has ended, and taken once', async () => {
    const { userId } = operator();
    const { conversation } = await say(userId, 'help');
    await rejects(rateConversation(config, userId, conversation.id, { score: 5 }), 409, 'not_ratable');

    teamSays(conversation.id, 'Done.');
    setStatus(conversation.id, 'closed');
    expect((await supportHistory(config, userId)).conversations[0].canRate).toBe(true);

    await rejects(rateConversation(config, userId, conversation.id, { score: 6 }), 400, 'invalid_rating');
    const rated = await rateConversation(config, userId, conversation.id, { score: 4, comment: '  quick and kind  ' });
    expect(rated.conversation).toMatchObject({ canRate: false, rating: { score: 4, comment: 'quick and kind' } });
    await rejects(rateConversation(config, userId, conversation.id, { score: 5 }), 409, 'already_rated');

    // The team sees it in the conversation, the operator does not see it twice.
    const notice = db.table('conversation_messages').find((m) => (m.metadata as { kind?: string }).kind === 'support_rating')!;
    expect(notice).toMatchObject({ sender_type: 'system', body: 'Rated 4/5: quick and kind' });
    expect(notice.metadata).toMatchObject({ internal: true, score: 4, comment: 'quick and kind' });
    const { items, conversations } = await supportHistory(config, userId);
    expect(items.some((i) => i.body.startsWith('Rated'))).toBe(false);
    expect(conversations[0].rating?.score).toBe(4);
  });

  it('is not offered for a conversation nobody on the team answered', async () => {
    const { userId } = operator();
    const { conversation } = await say(userId, 'never mind');
    setStatus(conversation.id, 'resolved');
    expect((await supportHistory(config, userId)).conversations[0].canRate).toBe(false);
    await rejects(rateConversation(config, userId, conversation.id, { score: 3 }), 409, 'not_ratable');
  });
});

describe('files', () => {
  const png = (bytes: number) => Buffer.alloc(bytes, 1).toString('base64');

  it('takes a file up to 2 MB of the chat\'s types, and gives it back only to its owner', async () => {
    const { userId } = operator();
    const other = operator('Ali');
    const { conversation, item } = await sendAttachment(config, userId, {
      fileName: '../../screenshot.PNG',
      mimeType: 'image/png',
      data: png(1024),
      clientMessageId: 'file-0001',
      client: 'android',
    });
    expect(item.kind).toBe('message');
    expect(item.body).toBe('');
    expect(item.attachments).toEqual([
      expect.objectContaining({ fileName: 'screenshot.png', mimeType: 'image/png', sizeBytes: 1024, kind: 'image' }),
    ]);
    expect(uploadFile).toHaveBeenCalledWith(
      config,
      expect.objectContaining({ workspaceId: 'ws-support', contentType: 'image/png' }),
    );
    const [row] = db.table('conversation_attachments');
    expect(row).toMatchObject({ conversation_id: conversation.id, message_id: item.id, status: 'attached', uploaded_by_type: 'contact' });
    // The row names the provider the upload used, not the one resolved before it.
    expect(row.storage_provider).toBe('arvan_storage');

    const file = await attachmentFile(config, userId, item.attachments[0].id);
    expect(file.mimeType).toBe('image/png');
    expect(file.bytes.toString()).toBe('file bytes');
    await rejects(attachmentFile(config, other.userId, item.attachments[0].id), 404, 'attachment_not_found');

    // A retry stores nothing twice.
    const again = await sendAttachment(config, userId, {
      fileName: 'screenshot.png',
      mimeType: 'image/png',
      data: png(1024),
      clientMessageId: 'file-0001',
      client: 'android',
    });
    expect(again.item.id).toBe(item.id);
    expect(db.table('conversation_attachments')).toHaveLength(1);
  });

  const sendFile = (userId: string, clientMessageId: string) =>
    sendAttachment(config, userId, { fileName: 'invoice.pdf', mimeType: 'application/pdf', data: png(64), clientMessageId, client: 'android' });

  it('sent again while the first send is still running, is one message with one file, told to the team once', async () => {
    const { userId } = operator();
    await say(userId, 'hello');
    vi.clearAllMocks();
    const [first, second] = await Promise.all([sendFile(userId, 'file-0010'), sendFile(userId, 'file-0010')]);
    expect(second.item.id).toBe(first.item.id);
    expect(messages()).toHaveLength(2);

    const files = db.table('conversation_attachments');
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ message_id: first.item.id, status: 'attached' });
    for (const { item } of [first, second]) expect(item.attachments.map((a) => a.id)).toEqual([files[0].id]);
    // The second copy is not kept in storage either.
    const uploaded = vi.mocked(uploadFile).mock.calls.map(([, file]) => file.fileKey);
    expect(uploaded).toHaveLength(2);
    expect(vi.mocked(deleteFile).mock.calls).toEqual([
      [config, 'ws-support', uploaded.find((key) => key !== files[0].storage_path)],
    ]);

    expect(notifyInboundMessage).toHaveBeenCalledTimes(1);
    expect(applyInboundConversationLifecycle).toHaveBeenCalledTimes(1);
  });

  it('is no message while its file could not be recorded, and goes through when sent again', async () => {
    const { userId } = operator();
    await say(userId, 'hello');
    db.failUpdates = { conversation_attachments: 2 };
    await rejects(sendFile(userId, 'file-0012'), 500, 'attachment_failed');
    expect(messages()).toHaveLength(1);
    expect(vi.mocked(deleteFile).mock.calls).toEqual([[config, 'ws-support', db.table('conversation_attachments')[0].storage_path]]);
    const { item } = await sendFile(userId, 'file-0012');
    expect(item.attachments).toHaveLength(1);
    expect(messages()).toHaveLength(2);
  });

  it('whose first send lands during the second one\'s upload keeps the first copy only', async () => {
    const { userId } = operator();
    let first: Awaited<ReturnType<typeof sendFile>> | null = null;
    vi.mocked(uploadFile).mockImplementationOnce(async () => {
      first = await sendFile(userId, 'file-0011');
      return { success: true, provider: 'arvan_storage' };
    });
    const second = await sendFile(userId, 'file-0011');
    expect(second.item.id).toBe(first!.item.id);
    expect(db.table('conversation_attachments')).toEqual([
      expect.objectContaining({ id: first!.item.attachments[0].id, message_id: first!.item.id, status: 'attached' }),
    ]);
    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(notifyInboundMessage).toHaveBeenCalledTimes(1);
  });

  it('refuses a file over 2 MB, or of another type', async () => {
    const { userId } = operator();
    await rejects(
      sendAttachment(config, userId, { fileName: 'big.png', mimeType: 'image/png', data: png(2 * 1024 * 1024 + 1), clientMessageId: 'file-0002', client: 'android' }),
      413,
      'file_too_large',
    );
    await rejects(
      sendAttachment(config, userId, { fileName: 'a.exe', mimeType: 'application/x-msdownload', data: png(10), clientMessageId: 'file-0003', client: 'android' }),
      400,
      'file_type_not_allowed',
    );
    expect(uploadFile).not.toHaveBeenCalled();
  });
});

describe('the team\'s side', () => {
  it('a reply reaches the operator on their own channels and as a push', async () => {
    const { userId, workspaceId } = operator();
    const { conversation } = await say(userId, 'Export fails', nextId(), { sourceWorkspaceId: workspaceId });

    await onTeamReply(config, {
      workspaceId: 'ws-support',
      conversationId: conversation.id,
      messageId: 'm-reply',
      body: 'Fixed, please try again.',
      hasAttachment: false,
      senderName: 'Reza',
    });

    expect(publishSupportEvent).toHaveBeenCalledWith(config, userId, [workspaceId], {
      kind: 'support_message',
      thread_id: conversation.id,
      message_id: 'm-reply',
    });
    expect(notifySupportReply).toHaveBeenCalledWith(
      config,
      expect.objectContaining({ userId, workspaceId, threadId: conversation.id, senderName: 'Reza', text: 'Fixed, please try again.' }),
    );
  });

  it('a change in the inbox tells the operator\'s chat to read again', async () => {
    const { userId, workspaceId } = operator();
    const { conversation } = await say(userId, 'hi');
    vi.clearAllMocks();
    await onSupportConversationChanged(config, { workspaceId: 'ws-support', conversationId: conversation.id });
    expect(publishSupportEvent).toHaveBeenCalledWith(config, userId, [workspaceId], {
      kind: 'support_update',
      thread_id: conversation.id,
    });
  });

  it('ignores every other conversation', async () => {
    const { userId } = operator();
    const { conversation } = await say(userId, 'hi');
    vi.clearAllMocks();
    await onTeamReply(config, { workspaceId: 'ws-support', conversationId: 'some-other-conversation', messageId: 'm2', body: 'x', hasAttachment: false, senderName: null });
    await onTeamReply(config, { workspaceId: 'ws-elsewhere', conversationId: conversation.id, messageId: 'm3', body: 'x', hasAttachment: false, senderName: null });
    await onSupportConversationChanged(config, { workspaceId: 'ws-elsewhere', conversationId: conversation.id });
    expect(publishSupportEvent).not.toHaveBeenCalled();
    expect(notifySupportReply).not.toHaveBeenCalled();
  });
});

describe('the inactivity close (migration 286)', () => {
  const png = Buffer.from('png').toString('base64');
  const row = (conversationId: string) => db.table('conversations').find((c) => c.id === conversationId)!;
  /** The timer's close of a conversation that was `from`, `secondsAgo` before now (updated_at untouched). */
  function idleClose(conversationId: string, from = 'open', secondsAgo = 120) {
    const conv = row(conversationId);
    conv.status = 'closed';
    conv.metadata = {
      ...(conv.metadata as Record<string, unknown>),
      closed_reason: 'inactivity',
      closed_by: 'system',
      closed_from: from,
      closed_source: 'inactivity_timer',
      closed_at: new Date(Date.now() - secondsAgo * 1000).toISOString(),
    };
  }
  /** An operator's close (the Inbox's PATCH), a moment ago. */
  function operatorClose(conversationId: string) {
    setStatus(conversationId, 'closed');
    row(conversationId).metadata = { closed_reason: 'operator', closed_by: 'agent', closed_at: new Date().toISOString(), closed_from: 'open' };
  }
  const reopens = () => db.rpcs.filter((r) => r.name === 'conversation_reopen_after_idle_close');
  const supportUpdates = () =>
    vi.mocked(publishSupportEvent).mock.calls.filter(([, , , payload]) => payload.kind === 'support_update');
  const lifecycleStatuses = () =>
    vi.mocked(applyInboundConversationLifecycle).mock.calls.map(([, params]) => (params as { knownStatus?: unknown }).knownStatus);

  it('shows one it closed from open or pending as closed, ended at the close, and one the team had resolved as still resolved', async () => {
    const { userId } = operator();
    const open = await say(userId, 'one');
    teamSays(open.conversation.id, 'Anything else?');
    idleClose(open.conversation.id, 'open');
    const closedAt = (row(open.conversation.id).metadata as { closed_at: string }).closed_at;

    const resolved = await say(userId, 'two');
    teamSays(resolved.conversation.id, 'Fixed.');
    setStatus(resolved.conversation.id, 'resolved');
    const resolvedAt = row(resolved.conversation.id).updated_at;
    idleClose(resolved.conversation.id, 'resolved');

    const { conversations } = await supportHistory(config, userId);
    const byId = new Map(conversations.map((c) => [c.id, c]));
    // Ended at the close, not at the last exchange (the close never moves updated_at).
    expect(byId.get(open.conversation.id)).toMatchObject({ status: 'closed', endedAt: closedAt, canRate: true });
    expect(closedAt).not.toBe(row(open.conversation.id).updated_at);
    // Its label and icon do not change: still the resolve, at the resolve.
    expect(byId.get(resolved.conversation.id)).toMatchObject({ status: 'resolved', endedAt: resolvedAt, canRate: true });
    const rated = await rateConversation(config, userId, resolved.conversation.id, { score: 5 });
    expect(rated.conversation).toMatchObject({ status: 'resolved', endedAt: resolvedAt, rating: { score: 5 } });
  });

  it('an operator\'s close ends at its closed_at too; a close without one (before 284) at the last update', async () => {
    const { userId } = operator();
    const marked = await say(userId, 'one');
    setStatus(marked.conversation.id, 'closed');
    row(marked.conversation.id).metadata = { closed_reason: 'operator', closed_by: 'agent', closed_at: '2026-10-26T09:00:00.000Z', closed_from: 'open' };
    const old = await say(userId, 'two');
    setStatus(old.conversation.id, 'closed');
    const { conversations } = await supportHistory(config, userId);
    expect(conversations.find((c) => c.id === marked.conversation.id)).toMatchObject({ status: 'closed', endedAt: '2026-10-26T09:00:00.000Z' });
    expect(conversations.find((c) => c.id === old.conversation.id)).toMatchObject({ status: 'closed', endedAt: row(old.conversation.id).updated_at });
  });

  it('a message naming a conversation it closed a moment ago brings it back, as it was, in the same conversation', async () => {
    const { userId } = operator();
    for (const from of ['open', 'pending']) {
      const first = await say(userId, 'one');
      teamSays(first.conversation.id, 'Please send a screenshot.');
      setStatus(first.conversation.id, from);
      // 9 minutes: past the widget's minute, within the ten of channels and support.
      idleClose(first.conversation.id, from, 540);
      vi.clearAllMocks();
      db.rpcs.length = 0;

      const next = await say(userId, 'here it is', nextId(), { conversationId: first.conversation.id });
      expect(next.conversation.id).toBe(first.conversation.id);
      expect(next.conversation.status).toBe(from);
      expect(row(first.conversation.id).status).toBe(from);
      expect(Object.keys(row(first.conversation.id).metadata as object).filter((k) => k.startsWith('closed_'))).toEqual([]);
      expect(reopens().map((r) => r.args)).toEqual([{
        p_workspace_id: 'ws-support', p_conversation_id: first.conversation.id, p_message_id: null, p_grace_seconds: 600,
      }]);
      // The lifecycle runs from the restored status (a pending one resumes there).
      expect(lifecycleStatuses()).toEqual([from]);
      // The Inbox hears of the reopen, the operator's devices read their chat again.
      expect(publishOperatorEvent).toHaveBeenCalledWith(config, expect.objectContaining({
        kind: 'conversation_reopened', conversation_id: first.conversation.id, reason: 'customer_replied_after_inactivity_close',
      }));
      expect(supportUpdates().map(([, , , payload]) => payload)).toEqual([{ kind: 'support_update', thread_id: first.conversation.id }]);
      expect(db.table('conversations').filter((c) => c.status === 'closed')).toEqual([]);
      setStatus(first.conversation.id, 'resolved');
    }
  });

  it('past the grace, after an operator\'s close, or after the team\'s resolve, the message is refused as before, and nothing comes back', async () => {
    const { userId } = operator();
    const late = await say(userId, 'one');
    idleClose(late.conversation.id, 'open', 601);
    await rejects(say(userId, 'two', nextId(), { conversationId: late.conversation.id }), 409, 'conversation_ended');
    await rejects(
      sendAttachment(config, userId, { fileName: 'a.png', mimeType: 'image/png', data: png, clientMessageId: nextId(), conversationId: late.conversation.id, client: 'android' }),
      409,
      'conversation_ended',
    );

    const byOperator = await say(userId, 'three');
    operatorClose(byOperator.conversation.id);
    await rejects(say(userId, 'four', nextId(), { conversationId: byOperator.conversation.id }), 409, 'conversation_ended');

    // Resolved before the close: it had already ended for the operator, and stays so.
    const resolved = await say(userId, 'five');
    setStatus(resolved.conversation.id, 'resolved');
    idleClose(resolved.conversation.id, 'resolved', 30);
    await rejects(say(userId, 'six', nextId(), { conversationId: resolved.conversation.id }), 409, 'conversation_ended');

    expect(reopens()).toEqual([]);
    expect([late, byOperator, resolved].map((c) => row(c.conversation.id).status)).toEqual(['closed', 'closed', 'closed']);
    expect(supportUpdates()).toEqual([]);
    expect(messages().map((m) => m.body)).toEqual(['one', 'three', 'five']);
    expect(db.table('conversation_attachments')).toHaveLength(0);
  });

  it('a retry of a message that landed before the close returns it, and brings nothing back', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    const sent = await say(userId, 'two', 'client-before-close', { conversationId: first.conversation.id });
    idleClose(first.conversation.id, 'open', 30);
    const again = await say(userId, 'two', 'client-before-close', { conversationId: first.conversation.id });
    expect(again.item.id).toBe(sent.item.id);
    expect(again.conversation.status).toBe('closed');
    expect(reopens()).toEqual([]);
    expect(row(first.conversation.id).status).toBe('closed');
  });

  it('a file in flight while the close commits (during its upload) brings the conversation back, with the message\'s id', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    vi.clearAllMocks();
    vi.mocked(uploadFile).mockImplementationOnce(async () => {
      idleClose(first.conversation.id, 'open', 1);
      return { success: true, provider: 'arvan_storage' };
    });
    const { conversation, item } = await sendAttachment(config, userId, {
      fileName: 'shot.png', mimeType: 'image/png', data: png, clientMessageId: nextId(), conversationId: first.conversation.id, client: 'android',
    });
    expect(conversation).toMatchObject({ id: first.conversation.id, status: 'open', endedAt: null });
    expect(row(first.conversation.id).status).toBe('open');
    expect(reopens().map((r) => r.args)).toEqual([{
      p_workspace_id: 'ws-support', p_conversation_id: first.conversation.id, p_message_id: item.id, p_grace_seconds: 600,
    }]);
    expect(lifecycleStatuses()).toEqual(['open']);
    expect(supportUpdates().map(([, , , payload]) => payload)).toEqual([{ kind: 'support_update', thread_id: first.conversation.id }]);
  });

  it('a close committing while the message records the app it came from keeps its markers, so the conversation still comes back', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    vi.clearAllMocks();
    db.rpcs.length = 0;
    // The close lands between the read of the conversation and the write of
    // client_platform (a different app this time).
    const rpc = state.client.rpc;
    state.client.rpc = async (name: string, args: Record<string, unknown>) => {
      if (name === 'patch_conversation_metadata') idleClose(first.conversation.id, 'open', 1);
      return rpc(name, args);
    };
    try {
      const { conversation, item } = await sendMessage(config, userId, {
        body: 'still there?', clientMessageId: nextId(), client: 'ios', conversationId: first.conversation.id,
      });
      expect(conversation).toMatchObject({ id: first.conversation.id, status: 'open' });
      expect(row(first.conversation.id).metadata).toMatchObject({ client_platform: 'ios' });
      expect(reopens().map((r) => r.args)).toEqual([{
        p_workspace_id: 'ws-support', p_conversation_id: first.conversation.id, p_message_id: item.id, p_grace_seconds: 600,
      }]);
    } finally {
      state.client.rpc = rpc;
    }
  });

  it('a message that lands in a conversation an operator closed in the meantime stays there, closed, as before', async () => {
    const { userId } = operator();
    const first = await say(userId, 'one');
    vi.clearAllMocks();
    vi.mocked(uploadFile).mockImplementationOnce(async () => {
      operatorClose(first.conversation.id);
      return { success: true, provider: 'arvan_storage' };
    });
    const { conversation } = await sendAttachment(config, userId, {
      fileName: 'shot.png', mimeType: 'image/png', data: png, clientMessageId: nextId(), conversationId: first.conversation.id, client: 'android',
    });
    expect(conversation.status).toBe('closed');
    expect(lifecycleStatuses()).toEqual(['closed']);
    expect(supportUpdates()).toEqual([]);
  });
});
