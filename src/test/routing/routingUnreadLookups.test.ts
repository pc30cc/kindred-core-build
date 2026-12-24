/**
 * A lookup routing could not read is not an answer (chatRouting.ts,
 * calls/departments.ts, conversationAssignment.ts). The data layer returns
 * an error, it does not throw, so each of these used to read as "none":
 *
 *   - the members: the operator of a chat keeps it, and nobody is told that
 *     the team is offline;
 *   - the workspace's settings: a Manual workspace's chat is not given out;
 *   - the departments: a chat sent to one is not given to the whole team;
 *   - a run that could not read what it needed waits for the ticker;
 *   - a take-over whose write failed is not answered as done.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  here: new Set<string>(),
  claims: [] as Array<Record<string, unknown>>,
  events: [] as Array<Record<string, unknown>>,
  takeovers: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/widget/operatorPresence.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/operatorPresence.js')>()),
  readRoutingPresence: async (_c: unknown, _ws: string, ids: string[]) =>
    new Map(ids.filter((id) => state.here.has(id)).map((id) => [id, { state: 'active', lastActivityAt: Date.now() }])),
}));
vi.mock('../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/entitlements.js')>()),
  resolveWidgetCapability: async () => true,
}));
vi.mock('../../../server/services/ai-agent/platformGuards.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai-agent/platformGuards.js')>()),
  isAutoAnswerAllowedForWorkspace: async () => ({ allowed: false, reason: 'platform_ai_disabled' }),
}));
vi.mock('../../../server/services/ai-agent/handoffState.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai-agent/handoffState.js')>()),
  markHumanTakeover: async (_c: unknown, a: Record<string, unknown>) => { state.takeovers.push(a); },
}));
vi.mock('../../../server/services/billing/locks/state.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/billing/locks/state.js')>()),
  resolveLockState: async () => ({ enabled: false, kb: null, contact: null, member: null, conversation: null }),
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({
  publishOperatorEvent: async () => {},
  publishConversationEvent: async () => {},
  buildMessageEnvelope: (m: unknown) => m,
}));
vi.mock('../../../server/services/channels/outbound.js', () => ({ dispatchOutboundIfChannelConversation: async () => {} }));
vi.mock('../../../server/services/push/index.js', () => ({ notifyAssignment: async () => {}, notifyHandoff: async () => {} }));
vi.mock('../../../server/services/platformSupport/changes.js', () => ({ onSupportConversationChanged: async () => {} }));
vi.mock('../../../server/services/conversationEvents.js', () => ({
  recordConversationEvent: async (_c: unknown, e: Record<string, unknown>) => { state.events.push(e); return { ok: true }; },
  recordAuditAndEvent: async (_c: unknown, e: Record<string, unknown>) => { state.events.push(e); return { ok: true }; },
}));

const routing = await import('../../../server/services/chatRouting.js');
const { takeOverConversation } = await import('../../../server/services/conversationAssignment.js');
const { invalidateDepartmentCache } = await import('../../../server/services/calls/departments.js');
const { __resetGlobalAdvancedRoutingCache } = await import('../../../server/services/calls/globalAdvancedRouting.js');

const config = {} as never;
const WS = 'ws-1';
const ALI = 'u-ali';
const BAHAR = 'u-bahar';
const SALES = 'd-sales';

function conversation(fields: Row = {}): Row {
  const row: Row = {
    id: `c-${Math.random().toString(36).slice(2, 8)}`, workspace_id: WS, status: 'open', assigned_to: null, is_spam: false,
    contact_id: null, metadata: {}, updated_at: new Date().toISOString(), ...fields,
  };
  (state.db.tables.conversations ||= []).push(row);
  return row;
}
const visitorWrites = (id: unknown, reopened = false) =>
  routing.routeHumanBoundConversation(config, { workspaceId: WS, conversationId: id as string, reopened });
const route = (id: unknown) => routing.routeConversationToOperator(config, { workspaceId: WS, conversationId: id as string });
const waits = (id: unknown) => state.db.rpcs
  .filter((r) => r.fn === 'chat_routing_wait' && r.args.p_conversation_id === id).map((r) => r.args.p_reason);
const notices = (id: unknown) => (state.db.tables.conversation_messages || [])
  .filter((m) => m.conversation_id === id && m.sender_type === 'system').map((m) => (m.metadata as Row).kind);

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.here = new Set([ALI, BAHAR]);
  state.claims = [];
  state.events = [];
  state.takeovers = [];
  invalidateDepartmentCache(WS);
  __resetGlobalAdvancedRoutingCache();
  state.db.tables.workspaces = [{ id: WS, owner_id: 'u-owner' }];
  state.db.tables.workspace_members = [
    { workspace_id: WS, user_id: 'u-owner', role: 'owner', suspended_at: null, receives_chats: true },
    { workspace_id: WS, user_id: ALI, role: 'support_agent', suspended_at: null, receives_chats: true },
    { workspace_id: WS, user_id: BAHAR, role: 'agent', suspended_at: null, receives_chats: true },
  ];
  state.db.tables.widget_settings = [{ workspace_id: WS, assignment_mode: 'auto', last_agent_routing_enabled: true, last_agent_window_days: 30 }];
  state.db.tables.widget_prechat_settings = [{ workspace_id: WS, ask_name: false, ask_email: false, ask_phone: false, prechat_timing: 'never' }];
  state.db.tables.workspace_departments = [{ id: SALES, workspace_id: WS, name: 'Sales', enabled: true, chat_enabled: true, sort_order: 0 }];
  state.db.tables.workspace_department_members = [{ workspace_id: WS, department_id: SALES, user_id: BAHAR }];
  state.db.rpc = (fn, args) => {
    const row = (state.db.tables.conversations || []).find((c) => c.id === args.p_conversation_id);
    if (fn === 'patch_conversation_metadata' && row) {
      row.metadata = { ...(row.metadata as Row), ...(args.p_patch as Row) };
      return { data: true, error: null };
    }
    if (fn === 'chat_route_claim' && row) {
      state.claims.push(args);
      const pick = (args.p_candidates as string[])[0] ?? null;
      row.assigned_to = pick;
      return { data: [{ outcome: pick ? 'assigned' : 'none', picked_user_id: pick }], error: null };
    }
    return { data: null, error: null };
  };
});

describe('the workspace\'s members could not be read', () => {
  it('a chat stays with its operator when the visitor writes, reopened or not', async () => {
    state.db.failing.add('workspace_members');
    for (const reopened of [false, true]) {
      const c = conversation({ assigned_to: ALI });
      expect(await visitorWrites(c.id, reopened)).toBeNull();
      expect(c.assigned_to).toBe(ALI);
      expect(notices(c.id)).toEqual([]);
    }
    expect(state.events).toEqual([]);
    expect(state.claims).toEqual([]);
  });

  it('a chat with nobody waits for the next try, and the visitor is told nothing', async () => {
    state.db.failing.add('workspace_members');
    const c = conversation();
    expect(await route(c.id)).toEqual({ outcome: 'error', assignedTo: null });
    expect(waits(c.id)).toEqual(['all_busy']);
    expect(notices(c.id)).toEqual([]);
    expect(c.metadata).toEqual({});
    state.db.failing.clear();
    expect((await route(c.id)).outcome).toBe('assigned_auto');
  });
});

describe('the workspace\'s settings could not be read', () => {
  it('a Manual workspace\'s chat is not given out; the next try queues it', async () => {
    state.db.tables.widget_settings![0].assignment_mode = 'manual';
    state.db.failing.add('widget_settings');
    const c = conversation();
    expect(await route(c.id)).toEqual({ outcome: 'error', assignedTo: null });
    expect(state.claims).toEqual([]);
    expect(waits(c.id)).toEqual(['all_busy']);
    state.db.failing.clear();
    expect((await route(c.id)).outcome).toBe('manual_queue');
    expect(c.assigned_to).toBeNull();
  });
});

describe('the departments could not be read', () => {
  it.each(['workspace_departments', 'workspace_department_members'])('%s: a chat sent to a department is not given to the whole team', async (table) => {
    state.here = new Set([ALI, BAHAR]);
    state.db.failing.add(table);
    const c = conversation({ metadata: { department_id: SALES, routing_department_only: true } });
    expect(await route(c.id)).toEqual({ outcome: 'error', assignedTo: null });
    expect(state.claims).toEqual([]);
    expect(waits(c.id)).toEqual(['all_busy']);
    // Readable again: it counts at once, and it is the department's.
    state.db.failing.clear();
    expect(await route(c.id)).toEqual({ outcome: 'assigned_auto', assignedTo: BAHAR });
    expect(state.claims.map((x) => x.p_pool_key)).toEqual([SALES]);
  });

  it('what was read before stands for it, past the 30 seconds it is kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const sent = () => conversation({ metadata: { department_id: SALES, routing_department_only: true } });
      expect((await route(sent().id)).assignedTo).toBe(BAHAR);
      vi.setSystemTime(Date.now() + 31_000);
      for (const table of ['workspace_members', 'workspace_departments', 'workspace_department_members']) state.db.failing.add(table);
      expect(await route(sent().id)).toEqual({ outcome: 'assigned_auto', assignedTo: BAHAR });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('taking a chat over', () => {
  const takeOver = (c: Row) => takeOverConversation(config, {
    workspaceId: WS, conversationId: c.id as string, actorId: ALI, assignToMe: true,
    assignedTo: (c.assigned_to as string | null) ?? null, previousAiState: 'ai_managed',
  });

  it('a write that failed is not answered as taken, and the AI is left as it is', async () => {
    const c = conversation({ metadata: { ai_state: 'ai_managed' } });
    state.db.failing.add('conversations');
    await expect(takeOver(c)).rejects.toThrow();
    expect(state.takeovers).toEqual([]);
    expect(state.events).toEqual([]);
    state.db.failing.clear();
    expect(await takeOver(c)).toEqual({ ok: true });
    expect(c.assigned_to).toBe(ALI);
    expect(state.takeovers).toHaveLength(1);
  });
});
