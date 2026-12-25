/**
 * The switches an operator has for each kind of event beyond a customer's
 * message, and who hears that the AI has let go of a conversation.
 *
 * Team chat, assignments and email each reach a phone now, and each can be
 * turned off on its own (migration 235) — a deployment that has not run the
 * migration yet still sends, as it did before the switches existed. A handoff
 * the routing gave to nobody new goes to whoever already held the
 * conversation, or to the operators following everything.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config';

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};
const state = vi.hoisted(() => ({ eventColumnsMissing: false }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
      const rows: Row[] = db[table] || (db[table] = []);
      const filters: Array<(r: Row) => boolean> = [];
      let columns = '';
      const builder: Record<string, unknown> = {
        select: (cols: string) => { columns = cols; return builder; },
        eq(col: string, val: unknown) { filters.push((r: Row) => r[col] === val); return builder; },
        is(col: string, val: null) { filters.push((r: Row) => (r[col] ?? null) === val); return builder; },
        in(col: string, vals: unknown[]) { filters.push((r: Row) => vals.includes(r[col])); return builder; },
        then(resolve: (value: { data: Row[] | null; error: { code: string; message: string } | null }) => unknown) {
          // A database that has not run migration 235.
          if (state.eventColumnsMissing && table === 'user_notification_prefs' && columns.includes('push_team_chat')) {
            return resolve({ data: null, error: { code: '42703', message: 'column does not exist' } });
          }
          return resolve({ data: rows.filter((r) => filters.every((f) => f(r))), error: null });
        },
      };
      return builder;
    },
  }),
}));

vi.mock('../../../server/services/widget/operatorPresenceSource.js', () => ({
  getConnectedOperators: async () => ({ mode: 'realtime', connected: new Set(), lastSeen: new Map(), degraded: false }),
}));

const { resolveRecipients } = await import('../../../server/services/push/recipients.js');
type RecipientContext = Parameters<typeof resolveRecipients>[1];

const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as unknown as ServerConfig;
const WS = 'ws-1';
const OWNER = 'owner';
const AGENT = 'agent';
const OTHER = 'other-agent';
/** In the workspace only where the mailbox is the subject. */
const ADMIN = 'admin';

function prefs(userId: string, overrides: Row = {}): Row {
  return {
    user_id: userId,
    workspace_id: null,
    platform: 'mobile',
    disable_all: false,
    play_sound: true,
    push_scope: 'all',
    push_preview: true,
    push_internal_notes: true,
    push_when_online: true,
    push_when_offline: true,
    quiet_hours_enabled: false,
    quiet_hours_start: null,
    quiet_hours_end: null,
    quiet_hours_timezone: null,
    push_team_chat: true,
    push_assignments: true,
    push_email: true,
    ...overrides,
  };
}

async function who(ctx: Partial<RecipientContext>): Promise<string[]> {
  const out = await resolveRecipients(CONFIG, {
    workspaceId: WS,
    conversationId: 'conv-1',
    assignedTo: null,
    actorId: null,
    eventType: 'new_message',
    ...ctx,
  });
  return out.map((r) => r.userId).sort();
}

/** How `notifyTeamMessage` asks: one addressee, passed as mentioned. */
const teamMessage = (to: string): Partial<RecipientContext> => ({
  eventType: 'team_message',
  conversationId: null,
  actorId: AGENT,
  mentionedUserIds: [to],
  userIds: [to],
});

function withAdmin(): void {
  db.workspace_members.push({ workspace_id: WS, user_id: ADMIN, suspended_at: null, role: 'admin' });
  db.profiles.push({ id: ADMIN, preferred_locale: 'en' });
  db.user_notification_prefs.push(prefs(ADMIN));
}

beforeEach(() => {
  for (const key of Object.keys(db)) delete db[key];
  state.eventColumnsMissing = false;
  db.workspace_members = [[OWNER, 'owner'], [AGENT, 'agent'], [OTHER, 'support_agent']]
    .map(([id, role]) => ({ workspace_id: WS, user_id: id, suspended_at: null, role }));
  db.profiles = [OWNER, AGENT, OTHER].map((id) => ({ id, preferred_locale: 'en' }));
  db.user_notification_prefs = [prefs(OWNER), prefs(AGENT), prefs(OTHER)];
});

describe('each kind of event has its own switch', () => {
  it('a colleague\'s message: push_team_chat', async () => {
    expect(await who(teamMessage(OTHER))).toEqual([OTHER]);
    db.user_notification_prefs = [prefs(OTHER, { push_team_chat: false })];
    expect(await who(teamMessage(OTHER))).toEqual([]);
  });

  it('a conversation handed over: push_assignments', async () => {
    const assignment: Partial<RecipientContext> = { eventType: 'assignment', assignedTo: OTHER, userIds: [OTHER] };
    expect(await who(assignment)).toEqual([OTHER]);
    db.user_notification_prefs = [prefs(OTHER, { push_assignments: false })];
    expect(await who(assignment)).toEqual([]);
  });

  it('a new email: push_email', async () => {
    withAdmin();
    expect(await who({ eventType: 'email_message', conversationId: null })).toEqual([ADMIN, OWNER].sort());
    db.user_notification_prefs = [prefs(OWNER, { push_email: false }), prefs(ADMIN)];
    expect(await who({ eventType: 'email_message', conversationId: null })).toEqual([ADMIN]);
  });

  it('turning one off leaves the others alone', async () => {
    db.user_notification_prefs = [prefs(OTHER, { push_team_chat: false })];
    expect(await who({ eventType: 'assignment', assignedTo: OTHER, userIds: [OTHER] })).toEqual([OTHER]);
    expect(await who({ eventType: 'new_message', assignedTo: OTHER })).toEqual([OTHER]);
  });
});

describe('the AI letting go of a conversation', () => {
  it('goes to the operator already holding it, and only them', async () => {
    expect(await who({ eventType: 'handoff', assignedTo: AGENT, userIds: [AGENT] })).toEqual([AGENT]);
    expect(await who({ eventType: 'handoff', assignedTo: AGENT })).toEqual([AGENT]);
  });

  it('with nobody holding it, goes to everyone following all conversations', async () => {
    // 'assigned' is "Conversations assigned to me", as the phone and desktop
    // apps that set it say: a queue handoff is not theirs.
    db.user_notification_prefs = [
      prefs(OWNER),
      prefs(AGENT, { push_scope: 'assigned' }),
      prefs(OTHER, { push_scope: 'mentions' }),
    ];
    expect(await who({ eventType: 'handoff' })).toEqual([OWNER]);
  });

  it('is silenced by the assignments switch', async () => {
    db.user_notification_prefs = [prefs(OWNER, { push_assignments: false }), prefs(AGENT), prefs(OTHER)];
    expect(await who({ eventType: 'handoff' })).toEqual([AGENT, OTHER].sort());
  });
});

describe('"Conversations assigned to me" (push_scope assigned, as the apps that set it say)', () => {
  it('hears a customer in its own conversation, never in an unassigned one or a colleague\'s', async () => {
    db.user_notification_prefs = [prefs(OWNER), prefs(AGENT, { push_scope: 'assigned' }), prefs(OTHER)];
    expect(await who({ eventType: 'new_message' })).toEqual([OTHER, OWNER].sort());
    expect(await who({ eventType: 'new_message', assignedTo: AGENT })).toEqual([AGENT]);
    expect(await who({ eventType: 'new_message', assignedTo: OTHER })).toEqual([OTHER]);
  });

  it('hears an internal note on its own conversation, not on an unassigned one', async () => {
    db.user_notification_prefs = [prefs(OWNER, { push_scope: 'mentions' }), prefs(AGENT, { push_scope: 'assigned' }), prefs(OTHER)];
    expect(await who({ eventType: 'internal_note' })).toEqual([OTHER]);
    expect(await who({ eventType: 'internal_note', assignedTo: AGENT })).toEqual([AGENT]);
  });
});

describe('"Only when I am mentioned" (push_scope mentions)', () => {
  it('hears neither a customer nor a note in its own conversation, only a note that names it', async () => {
    db.user_notification_prefs = [prefs(OWNER), prefs(AGENT, { push_scope: 'mentions' }), prefs(OTHER)];
    expect(await who({ eventType: 'new_message', assignedTo: AGENT })).toEqual([]);
    expect(await who({ eventType: 'internal_note', assignedTo: AGENT })).toEqual([]);
    expect(await who({ eventType: 'internal_note', assignedTo: AGENT, mentionedUserIds: [AGENT] })).toEqual([AGENT]);
  });
});

describe('the connected mailbox (an owner/admin section in every app)', () => {
  beforeEach(withAdmin);

  it('is told about to the owner and admins only, never the chat team', async () => {
    expect(await who({ eventType: 'email_message', conversationId: null })).toEqual([ADMIN, OWNER].sort());
  });

  it('and of them only those following everything', async () => {
    db.user_notification_prefs = [prefs(OWNER), prefs(ADMIN, { push_scope: 'assigned' }), prefs(OTHER)];
    expect(await who({ eventType: 'email_message', conversationId: null })).toEqual([OWNER]);
  });
});

describe('staff without an Inbox (shared/chatRoles.ts)', () => {
  const STAFF = 'u-staff';
  beforeEach(() => {
    db.workspace_members.push({ workspace_id: WS, user_id: STAFF, suspended_at: null, role: 'billing' });
    db.profiles.push({ id: STAFF, preferred_locale: 'en' });
    db.user_notification_prefs.push(prefs(STAFF));
  });

  it('hear no customer message, note, queue handoff, assignment, email or mention in a conversation', async () => {
    expect(await who({ eventType: 'new_message' })).toEqual([AGENT, OTHER, OWNER].sort());
    expect(await who({ eventType: 'internal_note' })).toEqual([AGENT, OTHER, OWNER].sort());
    expect(await who({ eventType: 'handoff' })).toEqual([AGENT, OTHER, OWNER].sort());
    expect(await who({ eventType: 'email_message', conversationId: null })).toEqual([OWNER]);
    expect(await who({ eventType: 'assignment', assignedTo: STAFF, userIds: [STAFF] })).toEqual([]);
    expect(await who({ eventType: 'mention', mentionedUserIds: [STAFF] })).toEqual([]);
  });

  it('still hear a colleague\'s direct message', async () => {
    expect(await who(teamMessage(STAFF))).toEqual([STAFF]);
  });
});

describe('a database one migration behind', () => {
  it('still sends, with the switches it does not have treated as on', async () => {
    state.eventColumnsMissing = true;
    expect(await who(teamMessage(OTHER))).toEqual([OTHER]);
    expect(await who({ eventType: 'email_message', conversationId: null })).toEqual([OWNER]);
    expect(await who({ eventType: 'new_message' })).toEqual([AGENT, OTHER, OWNER].sort());
  });
});
