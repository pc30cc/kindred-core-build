/**
 * Everything that should reach an operator's phone besides a customer's
 * message: a conversation handed to them, a colleague's note, a new email,
 * a callback request — and a call-centre call ringing an Android phone.
 *
 * Until these, only customer messages and team chat were pushed; each of
 * the rest reached a desk that happened to be open, and nothing else.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type Row = Record<string, unknown>;
type Result = { data: unknown; count?: number; error: { code: string; message: string } | null };
interface Builder {
  select(cols?: string): Builder;
  eq(col: string, val: unknown): Builder;
  is(col: string, val: null): Builder;
  in(col: string, vals: unknown[]): Builder;
  neq(col: string, val: unknown): Builder;
  gt(col: string, val: string): Builder;
  not(): Builder;
  insert(values: Row): Builder;
  update(values: Row): Builder;
  maybeSingle(): Promise<Result>;
  then(resolve: (value: Result) => void): void;
}
const db: Record<string, Row[]> = {};
// Tables whose real columns the fake enforces: selecting a column the
// database does not have fails the read (42703), as it does on PostgreSQL.
const COLUMNS: Record<string, string[]> = {
  call_sessions: ['id', 'workspace_id', 'provider', 'provider_room_id', 'call_type', 'context_type', 'context_id', 'state',
    'initiated_by', 'initiated_by_type', 'started_at', 'ended_at', 'duration_seconds', 'recording_enabled', 'recording_state',
    'metadata', 'created_at', 'updated_at', 'connected_at', 'ended_by', 'ended_by_user_id', 'end_reason', 'entry_source',
    'subject', 'page_url', 'page_title', 'origin', 'direction', 'visitor_name', 'visitor_email', 'visitor_phone', 'wait_seconds',
    'department_id', 'assigned_agent_id', 'transfer_from_agent_id', 'transfer_to_agent_id', 'transfer_to_department_id',
    'transfer_reason', 'visitor_session_id'],
};

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string): Builder {
      const rows: Row[] = db[table] || (db[table] = []);
      const filters: Array<(r: Row) => boolean> = [];
      let inserting: Row | null = null;
      let updating: Row | null = null;
      let failure: { code: string; message: string } | null = null;
      const matching = () => rows.filter((r) => filters.every((f) => f(r)));
      const builder: Builder = {
        select(cols?: string) {
          const known = COLUMNS[table];
          const unknown = known && cols ? cols.split(',').map((c) => c.trim()).find((c) => c && !known.includes(c)) : undefined;
          if (unknown) failure = { code: '42703', message: `column ${table}.${unknown} does not exist` };
          return builder;
        },
        eq(col, val) { filters.push((r) => r[col] === val); return builder; },
        is(col, val) { filters.push((r) => (r[col] ?? null) === val); return builder; },
        in(col, vals) { filters.push((r) => vals.includes(r[col])); return builder; },
        neq(col, val) { filters.push((r) => r[col] !== val); return builder; },
        gt(col, val) { filters.push((r) => String(r[col]) > val); return builder; },
        not: () => builder,
        insert(values) { inserting = values; return builder; },
        update(values) { updating = values; return builder; },
        maybeSingle: async () => (failure ? { data: null, error: failure } : { data: matching()[0] ?? null, error: null }),
        then(resolve) {
          const row = inserting;
          if (row) {
            const clash = rows.some((r) =>
              r.workspace_id === row.workspace_id && r.user_id === row.user_id && r.dedupe_key === row.dedupe_key);
            if (clash) return resolve({ data: null, error: { code: '23505', message: 'duplicate key' } });
            rows.push({ created_at: new Date().toISOString(), ...row });
            return resolve({ data: null, error: null });
          }
          if (updating) {
            for (const match of matching()) Object.assign(match, updating);
            return resolve({ data: null, error: null });
          }
          return resolve({ data: matching(), count: matching().length, error: null });
        },
      };
      return builder;
    },
  }),
}));

interface Sent { token: string; title?: string; body?: string; data: Record<string, string>; ttlSeconds?: number }
const sent = vi.hoisted(() => ({ fcm: [] as Sent[], data: [] as Sent[], voip: [] as Sent[] }));
const policy = vi.hoisted(() => ({ overrides: {} as Record<string, unknown> }));
const voip = vi.hoisted(() => ({ configured: false }));

vi.mock('../../../server/services/push/fcm.js', () => ({
  isPushConfigured: () => true,
  sendFcmMessage: async (msg: Sent) => { sent.fcm.push(msg); return { ok: true }; },
  sendFcmData: async (msg: Sent) => { sent.data.push(msg); return { ok: true }; },
}));
vi.mock('../../../server/services/push/apns.js', () => ({
  isApnsConfigured: () => false,
  nativeBundleId: () => 'com.webyar.ai',
  sendApnsAlert: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/push/apnsVoip.js', () => ({
  isVoipConfigured: () => voip.configured,
  sendVoipPush: async (msg: Sent) => { sent.voip.push(msg); return { ok: true }; },
}));
vi.mock('../../../server/services/storage/urlResolver.js', () => ({
  createStorageUrlResolver: () => ({}),
  resolveContactAvatarUrl: async () => null,
}));
vi.mock('../../../server/services/widget/operatorPresenceSource.js', () => ({
  getConnectedOperators: async () => ({ mode: 'realtime', connected: new Set(), lastSeen: new Map(), degraded: false }),
}));
vi.mock('../../../server/services/push/platformSettings.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/services/push/platformSettings.js')>();
  return {
    ...actual,
    loadPushPlatformSettings: async () => ({ ...actual.PUSH_PLATFORM_DEFAULTS, badge_enabled: false, ...policy.overrides }),
  };
});

const dispatch = await import('../../../server/services/push/dispatch.js');
const { ringOperators, cancelRing } = await import('../../../server/services/push/callRing.js');

const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as never;
const WS = 'ws-1';
const ME = 'user-me';
const COLLEAGUE = 'user-colleague';
const OTHER = 'user-other';

function prefs(userId: string, overrides: Row = {}): Row {
  return {
    user_id: userId, workspace_id: null, platform: 'mobile',
    disable_all: false, play_sound: true, push_scope: 'all', push_preview: true, push_internal_notes: true,
    push_when_online: true, push_when_offline: true, quiet_hours_enabled: false,
    quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: null,
    ...overrides,
  };
}

function android(userId: string): Row {
  return { id: `d-${userId}`, user_id: userId, platform: 'android', push_token: `token-${userId}`, transport: 'fcm', device_id: `dev-${userId}`, enabled: true };
}

beforeEach(() => {
  for (const key of Object.keys(db)) delete db[key];
  db.workspace_members = [
    { workspace_id: WS, user_id: ME, suspended_at: null, role: 'owner' },
    { workspace_id: WS, user_id: COLLEAGUE, suspended_at: null, role: 'agent' },
    { workspace_id: WS, user_id: OTHER, suspended_at: null, role: 'support_agent' },
  ];
  db.profiles = [
    { id: ME, full_name: 'Reza', preferred_locale: 'fa' },
    { id: COLLEAGUE, full_name: 'Sara', preferred_locale: 'en' },
    { id: OTHER, full_name: 'Ben', preferred_locale: 'en' },
  ];
  db.user_notification_prefs = [];
  db.mobile_push_devices = [android(ME), android(COLLEAGUE), android(OTHER)];
  db.push_dispatch_log = [];
  db.contacts = [{ id: 'contact-1', workspace_id: WS, name: 'Ali', email: null, visitor_code: null }];
  db.conversations = [{ id: 'conv-1', workspace_id: WS, assigned_to: ME, contact_id: 'contact-1', status: 'open' }];
  db.workspaces = [{ id: WS, name: 'Webyar' }];
  db.call_sessions = [{ id: 'call-1', workspace_id: WS, visitor_session_id: null, context_type: null, context_id: null, metadata: { call_center: true, contact_id: 'contact-1' } }];
  db.visitor_sessions = [];
  db.call_center_agent_presence = [
    { workspace_id: WS, user_id: ME, status: 'available' },
    { workspace_id: WS, user_id: OTHER, status: 'available' },
    { workspace_id: WS, user_id: COLLEAGUE, status: 'offline' },
  ];
  sent.fcm = []; sent.data = []; sent.voip = [];
  policy.overrides = {};
  voip.configured = false;
});

describe('a conversation handed to an operator', () => {
  it('tells them, in their language, who it is and who handed it over', async () => {
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: ME, actorId: COLLEAGUE, stamp: 't1' });
    expect(sent.fcm.map((m) => m.token)).toEqual([`token-${ME}`]);
    expect(sent.fcm[0].title).toBe('گفتگو به شما سپرده شد');
    expect(sent.fcm[0].body).toContain('Ali');
    expect(sent.fcm[0].body).toContain('Sara');
    expect(sent.fcm[0].data).toEqual({ type: 'assignment', workspaceId: WS, conversationId: 'conv-1' });
  });

  it('by routing, with nobody named as the one who handed it over', async () => {
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: ME, actorId: null, stamp: 't1' });
    expect(sent.fcm).toHaveLength(1);
  });

  it('is not news to the operator who took it themselves', async () => {
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: ME, actorId: ME, stamp: 't1' });
    expect(sent.fcm).toHaveLength(0);
  });

  it('a handover already undone is not sent', async () => {
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: COLLEAGUE, actorId: ME, stamp: 't1' });
    expect(sent.fcm).toHaveLength(0);
  });

  it('reaches even an operator who follows only mentions — it is addressed to them', async () => {
    db.user_notification_prefs = [prefs(ME, { push_scope: 'mentions' })];
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: ME, actorId: COLLEAGUE, stamp: 't1' });
    expect(sent.fcm).toHaveLength(1);
  });

  it('once per handover', async () => {
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: ME, actorId: COLLEAGUE, stamp: 't1' });
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: ME, actorId: COLLEAGUE, stamp: 't1' });
    expect(sent.fcm).toHaveLength(1);
  });
});

describe('an internal note', () => {
  const note = { workspaceId: WS, conversationId: 'conv-1', messageId: 'note-1', text: 'Refund approved', senderName: 'Sara', eventType: 'internal_note' as const, actorId: COLLEAGUE };

  it('reaches the assignee of an assigned conversation, and not every other operator', async () => {
    await dispatch.notifyInboundMessage(CONFIG, note);
    expect(sent.fcm.map((m) => m.token)).toEqual([`token-${ME}`]);
    expect(sent.fcm[0].title).toContain('یادداشت داخلی');
  });

  it('never its author', async () => {
    await dispatch.notifyInboundMessage(CONFIG, { ...note, actorId: ME });
    expect(sent.fcm.map((m) => m.token)).not.toContain(`token-${ME}`);
  });

  it('on an unassigned conversation, everyone following all conversations but the author', async () => {
    db.conversations[0].assigned_to = null;
    await dispatch.notifyInboundMessage(CONFIG, note);
    expect(sent.fcm.map((m) => m.token).sort()).toEqual([`token-${ME}`, `token-${OTHER}`].sort());
  });

  it('an operator who turned notes off hears nothing of them', async () => {
    db.user_notification_prefs = [prefs(ME, { push_internal_notes: false })];
    await dispatch.notifyInboundMessage(CONFIG, note);
    expect(sent.fcm).toHaveLength(0);
  });

  it('a colleague it names reads that they were mentioned, on somebody else\'s conversation too; one push each', async () => {
    db.user_notification_prefs = [
      prefs(OTHER, { push_scope: 'mentions', quiet_hours_enabled: true, quiet_hours_start: '00:00', quiet_hours_end: '23:59' }),
      prefs(ME, { push_preview: false }),
    ];
    await dispatch.notifyInboundMessage(CONFIG, { ...note, mentionedUserIds: [OTHER] });
    expect(sent.fcm.map((m) => m.token).sort()).toEqual([`token-${ME}`, `token-${OTHER}`].sort());
    const bens = sent.fcm.find((m) => m.token === `token-${OTHER}`)!;
    expect(bens).toMatchObject({ title: 'Sara mentioned you', body: 'Refund approved', data: { type: 'internal_note', conversationId: 'conv-1' } });
    expect(sent.fcm.find((m) => m.token === `token-${ME}`)!.body).toBe('یادداشت داخلی جدید');

    sent.fcm = [];
    await dispatch.notifyInboundMessage(CONFIG, { ...note, messageId: 'note-2', mentionedUserIds: [ME] });
    expect(sent.fcm.map((m) => [m.token, m.body])).toEqual([[`token-${ME}`, 'شما منشن شدید']]);
  });
});

describe('a new email', () => {
  it('reaches the owner and admins following everything, naming the thread to open', async () => {
    db.workspace_members = [
      { workspace_id: WS, user_id: ME, suspended_at: null, role: 'owner' },
      { workspace_id: WS, user_id: COLLEAGUE, suspended_at: null, role: 'admin' },
      { workspace_id: WS, user_id: OTHER, suspended_at: null, role: 'support_agent' },
    ];
    await dispatch.notifyEmailMessage(CONFIG, { workspaceId: WS, threadId: 'thread-1', messageId: 'email-1', from: 'ali@example.com', subject: 'Invoice', snippet: 'Please find it attached' });
    expect(sent.fcm.map((m) => m.token).sort()).toEqual([`token-${COLLEAGUE}`, `token-${ME}`].sort());
    const mine = sent.fcm.find((m) => m.token === `token-${ME}`)!;
    expect(mine.title).toBe('ali@example.com');
    expect(mine.body).toBe('Invoice — Please find it attached');
    expect(mine.data).toEqual({ type: 'email_message', workspaceId: WS, threadId: 'thread-1', messageId: 'email-1' });
  });

  it('with previews off says only that there is one', async () => {
    db.user_notification_prefs = [prefs(ME, { push_preview: false })];
    await dispatch.notifyEmailMessage(CONFIG, { workspaceId: WS, threadId: 'thread-1', messageId: 'email-1', from: 'ali@example.com', subject: 'Invoice' });
    const mine = sent.fcm.find((m) => m.token === `token-${ME}`)!;
    expect(`${mine.title} ${mine.body}`).not.toContain('Invoice');
    expect(`${mine.title} ${mine.body}`).not.toContain('ali@');
  });

  it('from a live Gmail inbox: no stored row, no content, still names the thread', async () => {
    await dispatch.notifyEmailMessage(CONFIG, { workspaceId: WS, threadId: '18c3f4a5b6c7d8e9', dedupeId: 'gmail-int-1-18c3f4a5b6c7d8ea' });
    const mine = sent.fcm.find((m) => m.token === `token-${ME}`)!;
    expect(mine.data).toEqual({ type: 'email_message', workspaceId: WS, threadId: '18c3f4a5b6c7d8e9' });
    const log = db.push_dispatch_log.find((r: { user_id?: string }) => r.user_id === ME) as { message_id?: unknown; dedupe_key?: string } | undefined;
    expect(log?.message_id ?? null).toBeNull();
    expect(log?.dedupe_key).toBe('email_message:gmail-int-1-18c3f4a5b6c7d8ea');
  });

  it('names the mailbox the thread is in, for apps that show more than one', async () => {
    await dispatch.notifyEmailMessage(CONFIG, { workspaceId: WS, threadId: '18c3f4a5b6c7d8e9', dedupeId: 'gmail-int-1-18c3f4a5b6c7d8eb', provider: 'gmail' });
    await dispatch.notifyEmailMessage(CONFIG, { workspaceId: WS, threadId: 'thread-2', messageId: 'email-2', provider: 'yahoo' });
    const mine = sent.fcm.filter((m) => m.token === `token-${ME}`);
    expect(mine.map((m) => m.data)).toEqual([
      { type: 'email_message', workspaceId: WS, threadId: '18c3f4a5b6c7d8e9', provider: 'gmail' },
      { type: 'email_message', workspaceId: WS, threadId: 'thread-2', messageId: 'email-2', provider: 'yahoo' },
    ]);
    // Nothing else about the push changes: same dedupe key shape.
    const keys = db.push_dispatch_log.filter((r: { user_id?: string }) => r.user_id === ME).map((r: { dedupe_key?: string }) => r.dedupe_key);
    expect(keys).toEqual(['email_message:gmail-int-1-18c3f4a5b6c7d8eb', 'email_message:email-2']);
  });
});

describe('a callback request', () => {
  it('reaches those following everything, and never rings', async () => {
    await dispatch.notifyCallbackRequest(CONFIG, { workspaceId: WS, callbackId: 'cb-1', visitorName: 'Ali' });
    expect(sent.fcm).toHaveLength(3);
    expect(sent.data).toHaveLength(0);
    expect(sent.fcm.find((m) => m.token === `token-${ME}`)!.title).toBe('درخواست تماس');
  });
});

describe('a call-centre call on an Android phone', () => {
  it('rings with a data-only message, naming the caller and when the ring runs out', async () => {
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: ME, channel: 'video' });
    expect(sent.data).toHaveLength(1);
    const ring = sent.data[0];
    expect(ring.token).toBe(`token-${ME}`);
    expect(ring.ttlSeconds).toBe(45);
    expect(ring.data).toMatchObject({ type: 'call_incoming', callId: 'call-1', workspaceId: WS, channel: 'video', caller: 'Ali' });
    expect(Number(ring.data.expiresAt)).toBeGreaterThan(Date.now() / 1000);
    // No alert of its own: the app draws the ring.
    expect(sent.fcm).toHaveLength(0);
  });

  it('a caller nobody could name is sent unnamed, for the phone to name in its own language', async () => {
    db.contacts = [];
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: ME, channel: 'audio' });
    expect(sent.data[0].data.caller).toBe('');
  });

  it('an anonymous caller carries their visitor code, which the list names them by', async () => {
    db.contacts = [{ id: 'contact-1', workspace_id: WS, name: null, email: null, visitor_code: '4ZTK' }];
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: ME, channel: 'audio' });
    expect(sent.data[0].data.caller).toBe('');
    expect(sent.data[0].data.callerCode).toBe('4ZTK');
  });

  it('a call started from a chat is named after that chat\'s contact', async () => {
    db.call_sessions = [{ id: 'call-1', workspace_id: WS, visitor_session_id: null, context_type: 'conversation', context_id: 'conv-1', metadata: {} }];
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: ME, channel: 'audio' });
    expect(sent.data[0].data.caller).toBe('Ali');
  });

  it('otherwise by the contact its visitor session is linked to', async () => {
    db.call_sessions = [{ id: 'call-1', workspace_id: WS, visitor_session_id: 'vs-1', context_type: null, context_id: null, metadata: {} }];
    db.visitor_sessions = [{ id: 'vs-1', workspace_id: WS, contact_id: 'contact-1' }];
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: ME, channel: 'audio' });
    expect(sent.data[0].data.caller).toBe('Ali');
  });

  it('never by a contact of another workspace', async () => {
    db.contacts = [{ id: 'contact-x', workspace_id: 'another-workspace', name: 'Mallory', email: null, visitor_code: null }];
    db.call_sessions = [{ id: 'call-1', workspace_id: WS, visitor_session_id: null, context_type: null, context_id: null, metadata: { contact_id: 'contact-x' } }];
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: ME, channel: 'audio' });
    expect(sent.data[0].data.caller).toBe('');
  });

  it('broadcast rings every available operator, support agents included', async () => {
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: null, channel: 'audio' });
    expect(sent.data.map((m) => m.token).sort()).toEqual([`token-${ME}`, `token-${OTHER}`].sort());
  });

  it('stops every Android phone when one operator answers — theirs too, answered at the desk', async () => {
    await cancelRing(CONFIG, { workspaceId: WS, callSessionId: 'call-1', reason: 'answered', exceptUserId: ME });
    expect(sent.data.map((m) => m.token).sort()).toEqual([`token-${COLLEAGUE}`, `token-${ME}`, `token-${OTHER}`].sort());
    expect(sent.data[0].data).toEqual({ type: 'call_cancel', callId: 'call-1', workspaceId: WS, reason: 'answered' });
  });

  it('a decline stops only the phones of whoever declined', async () => {
    await cancelRing(CONFIG, { workspaceId: WS, callSessionId: 'call-1', reason: 'declined', onlyUserId: OTHER });
    expect(sent.data.map((m) => m.token)).toEqual([`token-${OTHER}`]);
  });

  it('never rings an iPhone, nor sends it a VoIP cancel, whatever VoIP token it registered', async () => {
    // Owner, 2026-11-01: an iPhone's VoIP token is for colleague calls only
    // (docs/operations/TEAM_CALLS.md). Every VoIP push must become a CallKit
    // call, so a visitor's ring, and its cancel, would each ring it.
    voip.configured = true;
    db.mobile_push_devices = [
      ...db.mobile_push_devices,
      { id: 'ios-me', user_id: ME, platform: 'ios', push_token: 'apns-me', transport: 'apns', device_id: 'ios-me', voip_token: 'voip-me', enabled: true },
      { id: 'ios-other', user_id: OTHER, platform: 'ios', push_token: 'apns-other', transport: 'apns', device_id: 'ios-other', voip_token: 'voip-other', enabled: true },
    ];
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: null, channel: 'video' });
    await cancelRing(CONFIG, { workspaceId: WS, callSessionId: 'call-1', reason: 'answered', exceptUserId: ME });
    await cancelRing(CONFIG, { workspaceId: WS, callSessionId: 'call-1', reason: 'declined', onlyUserId: OTHER });
    expect(sent.voip).toHaveLength(0);
    // Android is rung and stopped exactly as before.
    expect(sent.data.filter((m) => m.data.type === 'call_incoming').map((m) => m.token).sort()).toEqual([`token-${ME}`, `token-${OTHER}`].sort());
    expect(sent.data.filter((m) => m.data.type === 'call_cancel')).toHaveLength(4);
  });

  it('an iPhone-only setup is unchanged: no Android ring without Firebase', async () => {
    db.mobile_push_devices = [];
    await ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'call-1', agentId: ME, channel: 'audio' });
    expect(sent.data).toHaveLength(0);
  });
});

describe('the ceiling of notifications a minute', () => {
  const say = (conversationId: string, messageId: string) =>
    dispatch.notifyInboundMessage(CONFIG, { workspaceId: WS, conversationId, messageId, text: 'Hello', channel: 'widget' });
  const colleagueSays = (messageId: string) =>
    dispatch.notifyTeamMessage(CONFIG, { workspaceId: WS, senderId: COLLEAGUE, recipientId: ME, messageId, text: 'Hi', hasAttachment: false });
  const mine = () => sent.fcm.filter((m) => m.token === `token-${ME}`).map((m) => m.data.messageId ?? m.data.type);

  beforeEach(() => {
    policy.overrides = { throttle_per_user_per_minute: 2 };
    db.conversations.push({ ...db.conversations[0], id: 'conv-2' });
    for (const c of db.conversations) c.assigned_to = ME;
  });

  it('holds back a talkative conversation, never the first message of another', async () => {
    for (const id of ['m-1', 'm-2', 'm-3']) await say('conv-1', id);
    await say('conv-2', 'n-1');
    await say('conv-2', 'n-2');
    expect(mine()).toEqual(['m-1', 'm-2', 'n-1']);
  });

  it('holds back neither a chat just assigned nor a missed caller', async () => {
    for (const id of ['m-1', 'm-2', 'm-3']) await say('conv-1', id);
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: ME, actorId: null, stamp: 't1' });
    for (const callId of ['tc-1', 'tc-2']) {
      await dispatch.notifyTeamCallMissed(CONFIG, { workspaceId: WS, callId, callerId: COLLEAGUE, calleeId: ME, channel: 'audio' });
    }
    expect(sent.fcm.filter((m) => m.token === `token-${ME}`).slice(2).map((m) => m.data.type))
      .toEqual(['assignment', 'team_call_missed', 'team_call_missed']);
  });

  it("lets a colleague's first word through a busy minute, and holds the ones after it", async () => {
    for (const id of ['m-1', 'm-2', 'm-3']) await say('conv-1', id);
    await colleagueSays('tm-1');
    await colleagueSays('tm-2');
    expect(mine()).toEqual(['m-1', 'm-2', 'tm-1']);
  });

  it('does not count what never reached a phone', async () => {
    const at = new Date().toISOString();
    for (const status of ['failed', 'failed', 'suppressed']) {
      db.push_dispatch_log.push({
        workspace_id: WS, user_id: ME, conversation_id: 'conv-1', notification_type: 'new_message',
        dedupe_key: `earlier-${db.push_dispatch_log.length}`, status, created_at: at,
      });
    }
    for (const id of ['m-1', 'm-2', 'm-3']) await say('conv-1', id);
    expect(mine()).toEqual(['m-1', 'm-2']);
  });
});

describe('a customer is named as the app lists them', () => {
  const message = { workspaceId: WS, conversationId: 'conv-1', messageId: 'm-1', text: 'Hello', channel: 'widget' };

  it('an anonymous visitor is "Visitor" and their code, in each operator\'s language', async () => {
    db.contacts = [{ id: 'contact-1', workspace_id: WS, name: null, email: null, visitor_code: '4ZTK' }];
    db.conversations[0].assigned_to = null;
    await dispatch.notifyInboundMessage(CONFIG, message);
    const title = (token: string) => sent.fcm.find((m) => m.token === token)?.title;
    expect(title(`token-${ME}`)).toBe('بازدیدکننده 4ZTK');
    expect(title(`token-${COLLEAGUE}`)).toBe('Visitor 4ZTK');
  });

  it('never "Customer" for a visitor the widget sent no name for', async () => {
    db.contacts = [{ id: 'contact-1', workspace_id: WS, name: null, email: null, visitor_code: '4ZTK' }];
    await dispatch.notifyInboundMessage(CONFIG, { ...message, senderName: null });
    expect(sent.fcm[0].title).not.toContain('مشتری');
  });

  it('once they give a name, by that name', async () => {
    db.contacts = [{ id: 'contact-1', workspace_id: WS, name: 'سارا', email: 'sara@example.com', visitor_code: '4ZTK' }];
    await dispatch.notifyInboundMessage(CONFIG, message);
    expect(sent.fcm[0].title).toBe('سارا');
  });

  it('known only by email, by what comes before the @', async () => {
    db.contacts = [{ id: 'contact-1', workspace_id: WS, name: null, email: 'ali.rezaei@example.com', visitor_code: '4ZTK' }];
    await dispatch.notifyInboundMessage(CONFIG, message);
    expect(sent.fcm[0].title).toContain('ali.rezaei');
  });

  it('the contact, not whatever name came with the message', async () => {
    db.contacts = [{ id: 'contact-1', workspace_id: WS, name: 'M D', email: null, visitor_code: '8K2X' }];
    await dispatch.notifyInboundMessage(CONFIG, { ...message, senderName: 'someone else' });
    expect(sent.fcm[0].title).toContain('M D');
  });

  it('an AI handoff names the customer the same way', async () => {
    db.contacts = [{ id: 'contact-1', workspace_id: WS, name: null, email: null, visitor_code: '4ZTK' }];
    await dispatch.notifyHandoff(CONFIG, { workspaceId: WS, conversationId: 'conv-1', handoffAt: 't1' });
    expect(sent.fcm[0].body).toContain('بازدیدکننده 4ZTK');
  });

  it('a handover names the customer the same way', async () => {
    db.contacts = [{ id: 'contact-1', workspace_id: WS, name: null, email: null, visitor_code: '4ZTK' }];
    await dispatch.notifyAssignment(CONFIG, { workspaceId: WS, conversationId: 'conv-1', assigneeId: ME, actorId: null, stamp: 't9' });
    expect(sent.fcm[0].body).toBe('بازدیدکننده 4ZTK');
  });
});
