/**
 * Who holds the chat (conversationHold.ts), driven through the real engine
 * with its real state modules (conversationState, handoffState, freshness,
 * limitHandoff, the executors, the run log) on an in-memory database:
 *   - a turn that may not be opened (no AI credit, no price, no provider)
 *     hands the visitor to the team, once, and never leaves them in silence;
 *   - while a person holds the chat the AI writes nothing to the visitor,
 *     changes no state and hands nothing off, automations included;
 *   - a handoff that already waits is not announced or made again;
 *   - what only the operator sees (suggestions) stays allowed;
 *   - the owner's two switches keep their meaning;
 *   - the row is read again before the thread or the state is written, so an
 *     operator who steps in while the model answers keeps the chat.
 * The same engine shows what the reply limits count, that the action block is
 * never part of a reply, and which side of the prompt the visitor's words are on.
 * Only the model, the billing Run, the realtime publisher, the routing and
 * the settings / platform reads are stand-ins.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';
import { makeAIResponse, makeBuiltQuery, makeHybridResult, makeHybridSource, makeSettings } from './helpers/engineFixtures.js';
import { AiBillingError } from '../../../server/services/ai-billing/errors.js';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  settings: {} as Row,
  runtime: null as unknown,
  availability: 'online' as string,
  runError: null as unknown,
  runsOpened: 0,
  modelCalls: 0,
  /** What the model was asked last. */
  asked: { systemPrompt: '', prompt: '' },
  /** What the model says, and what happens in the chat while it does. */
  answer: 'Your order ships tomorrow.' as string,
  whileAnswering: null as null | (() => void | Promise<void>),
  /** The model fails with this instead of answering. */
  modelError: null as unknown,
  /** What happens in the chat right after the AI's message is stored. */
  afterDelivery: null as null | (() => void),
  sources: true,
  /** The next action pipeline fails before it says anything. */
  failActions: false,
  routed: [] as string[],
  /** What routing does with the chat it was given. */
  whileRouting: null as null | (() => void),
  events: [] as Row[],
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(h.db) }));
vi.mock('../../../server/services/ai-agent/actions/index.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/ai-agent/actions/index.js')>();
  return {
    ...real,
    runActionPipeline: (input: Parameters<typeof real.runActionPipeline>[0]) => {
      if (!h.failActions) return real.runActionPipeline(input);
      h.failActions = false;
      throw new Error('pipeline_failed');
    },
  };
});
vi.mock('../../../server/services/ai/index.js', () => ({
  resolveAIConfig: async () => ({ provider: 'openai', model: 'gpt-6-luna' }),
  executeAICompletionWithConfig: async (_c: unknown, _ai: unknown, req: { systemPrompt: string; prompt: string }) => {
    h.modelCalls++;
    h.asked = req;
    await h.whileAnswering?.();
    if (h.modelError) throw h.modelError;
    return makeAIResponse({ text: h.answer });
  },
  executeAICompletion: async () => makeAIResponse({ text: h.answer }),
}));
vi.mock('../../../server/services/ai-billing/runContext.js', () => ({
  beginAiRunGuarded: async () => {
    h.runsOpened++;
    if (h.runError) throw h.runError;
    return null;
  },
  settleAiRun: async () => undefined,
  failAiRun: async () => undefined,
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({
  publishOperatorEvent: async (_c: unknown, e: Row) => { h.events.push(e); },
  publishConversationEvent: async () => undefined,
  buildMessageEnvelope: (m: unknown) => m,
}));
vi.mock('../../../server/services/chatRouting.js', () => ({
  routeConversationToOperator: async (_c: unknown, a: { conversationId: string }) => { h.routed.push(a.conversationId); h.whileRouting?.(); return { outcome: 'queued' }; },
  anyChatOperatorPresent: async () => true,
}));
vi.mock('../../../server/services/channels/telegram/runtime.js', () => ({ isWorkspaceUnreachable: async () => false }));
vi.mock('../../../server/services/channels/outbound.js', () => ({ ensureOutboundIntent: async () => undefined, channelOutboundStop: async () => null }));
vi.mock('../../../server/services/channels/telegram/offlineDelivery.js', () => ({ maybeQueueTelegramOfflineScreen: async () => false }));
vi.mock('../../../server/services/ai-agent/settings.js', () => ({
  getOrCreateSettings: async () => h.settings,
  resolveWorkspaceAgentLogoUrl: async () => null,
}));
vi.mock('../../../server/services/ai-agent/runtimeConfig.js', () => ({ loadAiAgentRuntimeConfig: async () => h.runtime }));
vi.mock('../../../server/services/ai-agent/platformGuards.js', () => ({ isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }) }));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['en'],
}));
vi.mock('../../../server/services/ai-agent/availability.js', () => ({
  getOperatorAvailability: async () => ({ state: h.availability, reason: 'test', source: 'widget_resolver', schedule: null }),
}));
vi.mock('../../../server/services/ai-agent/retrieval.js', () => ({ retrieveSources: async () => [] }));
vi.mock('../../../server/services/ai-agent/retrievalHybrid.js', () => ({
  retrieveHybridSources: async () => makeHybridResult({ sources: h.sources ? [makeHybridSource()] : [] }),
}));
vi.mock('../../../server/services/ai-agent/queryBuilder.js', () => ({ buildRetrievalQuery: async () => makeBuiltQuery() }));
vi.mock('../../../server/services/ai-agent/workspaceContext.js', () => ({ loadWorkspaceContext: async () => null }));

const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../server/services/ai-agent/engine.js');
const { __resetCoalescingState } = await import('../../../server/services/ai-agent/coalescing.js');
const { runPlayground } = await import('../../../server/services/ai-agent/playground.js');
const { runDryRunTest } = await import('../../../server/services/ai-agent/testHarness.js');
const { commitNeedsHuman, markAiManaged, markNeedsHuman } = await import('../../../server/services/ai-agent/handoffState.js');
const { containsCompletionClaim } = await import('../../../server/services/ai-agent/actions/index.js');
const { pickActionNotDone } = await import('../../../server/services/ai-agent/engine/helpers.js');
const { endConversationThread } = await import('../../../server/services/conversationLifecycle.js');
// A handoff loads the pre-chat rules on its first use: not on a test's clock.
await import('../../../server/services/widget/prechatEffective.js');

const CONFIG = {} as never;
const WS = 'ws-1';
const SARA = 'u-sara';
let clock = 0;
let conv: Row;

const at = () => new Date(Date.UTC(2026, 0, 1, 10, 0, clock++)).toISOString();
const meta = () => conv.metadata as Row;
const setMeta = (patch: Row) => { conv.metadata = { ...meta(), ...patch }; };
const thread = () => (h.db.tables.conversation_messages || []).map((m) => `${m.sender_type}: ${m.body}`);
const aiLines = () => (h.db.tables.conversation_messages || []).filter((m) => m.sender_type === 'ai');
const runs = () => (h.db.tables.ai_agent_runs || []).map((r) => ({ type: r.run_type, status: r.status, reason: r.skip_reason }));
const suggestions = () => h.db.tables.ai_agent_suggestions || [];

function say(sender: 'contact' | 'agent' | 'ai', body: string | null, metadata: Row = {}): Row {
  const row: Row = { id: `m-${(h.db.tables.conversation_messages || []).length + 1}`, conversation_id: conv.id, sender_type: sender, sender_id: sender === 'agent' ? SARA : null, body, metadata, created_at: h.db.now(), seen_at: null };
  (h.db.tables.conversation_messages ||= []).push(row);
  return row;
}

/** What an operator's reply leaves (routes/conversations.ts): the claim, the takeover, the message. */
function operatorSteps(body: string, claim = true): void {
  if (claim) conv.assigned_to = SARA;
  const now = h.db.now();
  setMeta({ ai_state: 'human_active', managed_by_ai: false, ai_managed_by_ai: false, ai_handoff_requested: false, human_takeover_at: now, human_takeover_by: SARA, human_takeover_reason: 'operator_replied' });
  say('agent', body, { source: 'inbox' });
}

/** A trigger that writes, a workflow that hands off and a rule that hands off, all on the topic "password". */
const automations = () => ({
  topics: [{ id: 't1', slug: 'password', name: 'Password', enabled: true, action: 'answer', keywords: ['password'], examples: [], confidence_threshold: 0.1, priority: 1 }],
  guidanceRules: [], internalTools: [], warnings: [],
  messageTriggers: [{ id: 'mt1', name: 'Tip', enabled: true, event_type: 'topic_detected', action_type: 'send_message', conditions_json: { topic: 'password' }, action_json: { message: 'See our password page!' } }],
  workflows: [{ id: 'wf1', name: 'Password help', enabled: true, status: 'active', trigger_json: { event: 'topic_detected' }, steps_json: [{ type: 'handoff' }] }],
  routingRules: [{ id: 'rr1', name: 'Passwords to the team', enabled: true, trigger_type: 'topic_detected', conditions_json: { topic: 'password' }, action_type: 'handoff', action_json: {}, priority: 1 }],
});

const WAITING = { ai_state: 'needs_human', managed_by_ai: false, ai_managed_by_ai: false, ai_handoff_requested: true, ai_handoff_reason: 'human_request' };

async function visitor(text: string) {
  const row = say('contact', text);
  return maybeRunAiAssistantAfterVisitorMessage(CONFIG, { workspaceId: WS, conversationId: String(conv.id), visitorMessageId: String(row.id), question: text, locale: 'en' });
}

afterAll(() => { vi.unstubAllEnvs(); });

beforeEach(() => {
  vi.stubEnv('AI_RESPONSE_DEBOUNCE_MS', '0');
  clock = 0;
  h.db = createFakeServiceDb();
  h.db.now = at;
  h.settings = makeSettings({ workspace_id: WS, max_replies_per_conversation: 10, max_replies_per_hour: 0, ai_intro_enabled: false });
  Object.assign(h, { runtime: null, availability: 'online', runError: null, runsOpened: 0, modelCalls: 0, answer: 'Your order ships tomorrow.', whileAnswering: null, modelError: null, afterDelivery: null, sources: true, routed: [], whileRouting: null, events: [] });
  conv = { id: 'conv-1', workspace_id: WS, status: 'open', assigned_to: null, is_spam: false, contact_id: null, priority: 'normal', tags: [], metadata: { ai_state: 'ai_managed', managed_by_ai: true } };
  h.db.tables.conversations = [conv];
  h.db.tables.workspaces = [{ id: WS, name: 'Acme', default_locale: 'en', widget_locale: 'en' }];
  h.db.tables.widget_prechat_settings = [{ workspace_id: WS, ask_name: false, ask_email: false, ask_phone: false, prechat_timing: 'never' }];
  h.db.beforeInsert = (table, row) => {
    if (table === 'conversation_messages' && row.sender_type === 'ai' && h.afterDelivery) queueMicrotask(() => { h.afterDelivery?.(); h.afterDelivery = null; });
  };
  h.db.rpc = (fn, args) => {
    if (fn !== 'patch_conversation_metadata' && fn !== 'patch_conversation_runtime_flags') return { data: null, error: null };
    if (args.p_conversation_id !== conv.id || (args.p_workspace_id && args.p_workspace_id !== conv.workspace_id)) return { data: null, error: null };
    if (fn === 'patch_conversation_runtime_flags') {
      if ((args.p_patch as Row).handoff_sent) setMeta({ ai_handoff_sent: true });
      return { data: meta(), error: null };
    }
    // Migration 377: with p_expected, only while the row still reads so.
    for (const [key, want] of Object.entries((args.p_expected as Row | undefined) ?? {})) {
      const now = key === 'assigned_to' || key === 'status' ? conv[key] : meta()[key];
      if (String(now ?? '') !== String(want ?? '')) return { data: null, error: null };
    }
    setMeta(args.p_patch as Row);
    return { data: meta(), error: null };
  };
});

describe('a turn that may not be opened goes to the team', () => {
  it.each([
    ['ai_allowance_exhausted', 'no_credits'],
    ['billing_rate_not_configured', 'no_ai_provider'],
    ['billing_fx_not_configured', 'no_ai_provider'],
    ['billing_policy_not_configured', 'no_ai_provider'],
    ['billing_estimate_missing', 'no_ai_provider'],
  ] as const)('%s: one handoff (%s), one line to the visitor, routed, no model call', async (code, reason) => {
    h.runError = new AiBillingError(code, 'refused', 403);
    const res = await visitor('Where is my order?');
    expect(res).toMatchObject({ ran: true, action: 'handoff' });
    expect(meta()).toMatchObject({ ai_state: 'needs_human', ai_handoff_requested: true, ai_handoff_reason: reason });
    expect(aiLines()).toHaveLength(1);
    expect(h.routed).toEqual(['conv-1']);
    expect(h.modelCalls).toBe(0);
    expect(runs()).toContainEqual({ type: 'handoff', status: 'handoff', reason });

    // The next message of the same thread: they are waiting already.
    await visitor('Hello?');
    expect(aiLines()).toHaveLength(1);
    expect(h.routed).toHaveLength(1);
  });

  it('an error that is not a billing refusal is no reason for silence either', async () => {
    h.runError = new Error('connection terminated');
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'handoff' });
    expect(meta().ai_handoff_reason).toBe('no_ai_provider');
  });

  it('a chat a person holds is left to them', async () => {
    operatorSteps('Hi, Sara here.');
    const before = structuredClone(meta());
    h.runError = new AiBillingError('ai_allowance_exhausted', 'refused', 403);
    const res = await visitor('Thanks, it is order 1234');
    expect(res.action).not.toBe('handoff');
    expect(meta()).toEqual(before);
    expect(aiLines()).toEqual([]);
    expect(h.routed).toEqual([]);
  });

  it('a person who steps in while the Run is refused keeps the chat', async () => {
    h.runError = new AiBillingError('ai_allowance_exhausted', 'refused', 403);
    const row = say('contact', 'Where is my order?');
    operatorSteps('Hi, Sara here.');
    const res = await maybeRunAiAssistantAfterVisitorMessage(CONFIG, { workspaceId: WS, conversationId: 'conv-1', visitorMessageId: String(row.id), question: 'Where is my order?', locale: 'en' });
    expect(res).toMatchObject({ ran: false });
    expect(meta().ai_state).toBe('human_active');
    expect(aiLines()).toEqual([]);
  });

  it('a suggestion turn tells the visitor nothing and hands nothing off', async () => {
    h.settings.mode = 'suggest_only';
    setMeta({ ai_state: null, managed_by_ai: false });
    h.runError = new AiBillingError('ai_allowance_exhausted', 'refused', 403);
    const res = await visitor('Where is my order?');
    expect(res.action).toBe('failed');
    expect(meta().ai_state).toBeNull();
    expect(aiLines()).toEqual([]);
    expect(runs()).toEqual([{ type: 'suggestion', status: 'failed', reason: 'no_credits' }]);
  });

  it('"AI reply now" answers its operator with the refusal, and hands nothing off', async () => {
    say('contact', 'Where is my order?');
    h.runError = new AiBillingError('ai_allowance_exhausted', 'refused', 403);
    const res = await maybeRunAiAssistantAfterVisitorMessage(CONFIG, { workspaceId: WS, conversationId: 'conv-1', visitorMessageId: 'm-1', question: 'Where is my order?', locale: 'en', operatorReplyNow: true });
    expect(res).toMatchObject({ ran: false, action: 'failed', reason: 'no_credits' });
    expect(meta().ai_state).toBe('ai_managed');
    expect(aiLines()).toEqual([]);
  });
});

describe('a limit is handed over once in every thread', () => {
  const handedOver = () => ({ lines: aiLines().filter((m) => (m.metadata as Row).limit_handoff).length, routed: h.routed.length, state: meta().ai_state });

  it('the thread is resolved, the visitor comes back and reaches the limit again: the team gets it again', async () => {
    h.settings.max_replies_per_conversation = 1;
    for (let thread = 1; thread <= 3; thread++) {
      expect(await visitor('Where is my order?'), `thread ${thread}`).toMatchObject({ action: 'replied' });
      for (const text of ['And the invoice?', 'Hello?']) await visitor(text);
      expect(handedOver(), `thread ${thread}`).toEqual({ lines: thread, routed: thread, state: 'needs_human' });

      operatorSteps('Hi, Sara here.');
      await endConversationThread(CONFIG, { workspaceId: WS, conversationId: 'conv-1' });
      setMeta({ ai_thread_reset_at: h.db.now() }); // this test's clock
      conv.assigned_to = null;
      expect(Object.entries(meta()).filter(([key, value]) => key.startsWith('ai_limit_handoff') && value)).toEqual([]);
    }
  });

  it('a mark left by an earlier thread does not stand for a handoff that is not there', async () => {
    h.runError = new AiBillingError('ai_allowance_exhausted', 'refused', 403);
    setMeta({ ai_limit_handoff_reason: 'no_credits', ai_limit_handoff_committed: true, ai_limit_handoff_sent: true, ai_limit_handoff_message_sent: true });
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'handoff', reason: 'no_credits' });
    expect(handedOver()).toEqual({ lines: 1, routed: 1, state: 'needs_human' });
  });
});

describe('what the owner\'s reply limits count', () => {
  it('per conversation: the greeting and Say Now are not automatic replies', async () => {
    h.settings.max_replies_per_conversation = 1;
    say('ai', 'Hi! How can I help?', { source: 'ai_agent_intro', mode: 'auto_reply_always' });
    say('ai', 'It ships tomorrow.', { source: 'ai_agent', mode: 'operator_say_now' });
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'replied' });
    expect(await visitor('And the invoice?')).toMatchObject({ action: 'handoff', reason: 'max_replies_reached' });
  });

  /** Replies of the last hour in other chats, as the run log has them. */
  const run = (over: Row = {}): Row => ({
    workspace_id: WS, conversation_id: 'conv-other', visitor_message_id: 'm-other', run_type: 'auto_reply', mode: 'auto_reply_always',
    status: 'replied', created_at: new Date(Date.now() - 5 * 60_000).toISOString(), ...over,
  });

  it('per hour: the whole workspace\'s automatic replies, whichever chat they were in', async () => {
    h.settings.max_replies_per_hour = 3;
    h.db.tables.ai_agent_runs = [
      run(), run({ conversation_id: 'conv-third' }),
      // Not among them: older, another workspace's, a greeting, Say Now, a failed one, a suggestion, a handoff.
      run({ created_at: new Date(Date.now() - 61 * 60_000).toISOString() }), run({ workspace_id: 'ws-2' }), run({ visitor_message_id: null }),
      run({ mode: 'operator_say_now' }), run({ status: 'failed' }), run({ run_type: 'suggestion', status: 'suggested' }), run({ run_type: 'handoff', status: 'handoff' }),
    ];
    h.db.now = () => new Date().toISOString();
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'replied' });
    expect(await visitor('And the invoice?')).toMatchObject({ action: 'handoff', reason: 'rate_limited' });
    expect(meta()).toMatchObject({ ai_state: 'needs_human', ai_handoff_reason: 'rate_limited' });
  });

  it('per hour: 0 is no limit, and a suggestion for the operator is not a reply', async () => {
    h.db.tables.ai_agent_runs = Array.from({ length: 5 }, () => run());
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'replied' });
    Object.assign(h.settings, { max_replies_per_hour: 3, mode: 'auto_reply_when_offline' });
    expect(await visitor('And the invoice?')).toMatchObject({ action: 'suggested' });
    expect(meta().ai_state).toBe('ai_managed');
  });
});

describe('the prompt keeps the rules and the visitor\'s words apart', () => {
  it('what the visitor wrote is data for the model, on this turn and on the later ones', async () => {
    const said = 'My router model is ZX-41 and it restarts';
    const answered = async (text: string) => {
      expect(await visitor(text)).toMatchObject({ action: 'replied' });
      expect(h.asked.systemPrompt).not.toMatch(/ZX-41|CONVERSATION MEMORY/);
      expect(h.asked.prompt).toContain(`- Open issue: ${said}`);
    };
    await answered(said);
    setMeta({ ai_memory: { currentIssue: said, issueStatus: 'open' } });
    await answered('It still does that');
  });
});

describe('the visitor never reads the action block', () => {
  const block = '<ai_actions>{"actions":[{"name":"mark_priority","arguments":{"priority":"high"},"reason":"asked"}]}</ai_actions>';
  const tools = (...names: string[]) => ({
    topics: [], guidanceRules: [], messageTriggers: [], workflows: [], routingRules: [], warnings: [],
    internalTools: names.map((name) => ({ name, enabled: true, tool_type: 'internal' })),
  });
  const body = () => String(aiLines()[0]?.body);

  it('a reply that only reports an action the server refused says it was not done, in the visitor\'s language', async () => {
    h.runtime = tools('mark_priority');
    h.answer = `I have marked this as urgent.\n${block}`;
    expect(await visitor('What are your prices?')).toMatchObject({ action: 'replied' });
    expect(thread()).toEqual(['contact: What are your prices?', `ai: ${pickActionNotDone('en')}`]);
    expect(conv.priority).not.toBe('high');
    for (const [locale, script] of [['fa', /همکاران/], ['tr', /temsilci/], ['en', /teammate/]] as const) {
      expect(pickActionNotDone(locale)).toMatch(script);
      expect(containsCompletionClaim(pickActionNotDone(locale))).toBe(false);
    }
  });

  it('a block cut short, in a workspace with no action turned on', async () => {
    h.answer = 'It ships tomorrow.\n<ai_actions>{"actions":[{"name":"mark_priority","arg';
    expect(await visitor('When does it ship?')).toMatchObject({ action: 'replied' });
    expect(body()).toBe('It ships tomorrow.');
  });

  it('actions that could not be weighed at all: the block is still not part of the reply', async () => {
    h.runtime = tools('mark_priority');
    h.answer = `It ships tomorrow.\n${block}`;
    h.whileAnswering = () => { h.failActions = true; };
    expect(await visitor('When does it ship?')).toMatchObject({ action: 'replied' });
    expect(h.failActions).toBe(false);
    expect(body()).toBe('It ships tomorrow.');
  });

  describe('a handoff the model proposes', () => {
    const proposed = "I'm connecting you now.\n<ai_actions>{\"actions\":[{\"name\":\"handoff_to_operator\",\"arguments\":{}}]}</ai_actions>";

    // A chat of the widget is marked with `ai_state` alone, and an ended thread with nothing: the
    // mark `managed_by_ai` comes with the AI's first reply.
    it.each([['a new chat', { ai_state: 'ai_managed' }], ['a thread after one that ended', { ai_state: null, managed_by_ai: false, ai_managed_by_ai: false }]])('is made on the first message of %s', async (_name, metadata) => {
      conv.metadata = metadata;
      h.runtime = tools('handoff_to_operator');
      h.answer = proposed;
      expect(await visitor('Is there an agent available?')).toMatchObject({ ran: true, action: 'handoff', reason: 'model_handoff' });
      expect(meta()).toMatchObject({ ai_state: 'needs_human', ai_handoff_requested: true });
      expect(h.routed).toEqual(['conv-1']);
      expect(aiLines().map((m) => (m.metadata as Row).source)).toEqual(['ai_agent_handoff']);
      // The run says what was done, and costs what it did before: nothing.
      expect(runs()).toEqual([{ type: 'handoff', status: 'handoff', reason: 'model_handoff' }]);
      expect(h.db.tables.ai_agent_runs[0]).toMatchObject({ credits_used: 0, metadata: { handoff_committed: true, final_handoff_source: 'model' } });
    });

    it('is logged as one also when routing gives the chat to an operator at once', async () => {
      h.runtime = tools('handoff_to_operator');
      h.answer = proposed;
      h.whileRouting = () => { conv.assigned_to = SARA; };
      expect(await visitor('Is there an agent available?')).toMatchObject({ action: 'handoff' });
      expect(runs()).toEqual([{ type: 'handoff', status: 'handoff', reason: 'model_handoff' }]);
    });

    it('is not logged for a chat somebody else handed off while the model answered', async () => {
      h.runtime = tools('handoff_to_operator');
      h.answer = proposed;
      h.whileAnswering = () => setMeta({ ...WAITING, ai_handoff_at: h.db.now() });
      expect(await visitor('Is there an agent available?')).toMatchObject({ action: 'skipped' });
      expect(runs()).toEqual([{ type: 'auto_reply', status: 'skipped', reason: 'stale_handoff_in_progress' }]);
    });

    it('is not made twice, and a visitor who waits already is not told to ask again', async () => {
      setMeta({ ...WAITING, ai_handoff_at: h.db.now() });
      h.settings.stop_on_handoff = false;
      h.runtime = tools('handoff_to_operator');
      h.answer = proposed;
      expect(await visitor('Is there an agent available?')).toMatchObject({ action: 'replied' });
      expect(h.routed).toEqual([]);
      expect(body()).toBe("I'm connecting you now.");
    });
  });

  it.each([['with the action turned on', true], ['with no action turned on', false]])('a person is not promised in words alone, %s', async (_name, on) => {
    if (on) h.runtime = tools('handoff_to_operator');
    h.answer = "Sorry about the delay. I'm connecting you now to a colleague. The parcel is in Izmir.";
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'replied' });
    expect(body()).toBe('Sorry about the delay. The parcel is in Izmir.');
    expect(h.routed).toEqual([]);
  });

  it('a reply that proposed nothing and repeats a fact of its sources stays as it is', async () => {
    h.runtime = { ...tools('mark_priority'), topics: automations().topics };
    h.answer = 'سفارش شما ثبت شد.';
    expect(await visitor('I lost my password. What is the status of my order?')).toMatchObject({ action: 'replied' });
    expect(body()).toBe('سفارش شما ثبت شد.');
  });
});

describe('the owner\'s automations', () => {
  it('in a chat nobody has: the workflow hands off once, and the turn ends there', async () => {
    h.runtime = { ...automations(), messageTriggers: [] };
    expect(await visitor('How do I reset my account password?')).toMatchObject({ action: 'handoff' });
    expect(aiLines()).toHaveLength(1);
    expect(meta().ai_state).toBe('needs_human');
    expect(h.routed).toEqual(['conv-1']);
  });

  it.each([
    ['a rule', 'routing_handoff', 'routing_rule', { workflows: [], messageTriggers: [] }],
    ['a workflow', 'workflow_handoff', 'workflow', { messageTriggers: [], routingRules: [] }],
    ['a trigger', 'trigger_handoff', 'message_trigger', { workflows: [], routingRules: [], messageTriggers: [{ ...automations().messageTriggers[0], action_type: 'handoff', action_json: {} }] }],
    ['a workflow and a rule', 'workflow_handoff', 'workflow', { messageTriggers: [] }],
  ])('a hand-over by %s is logged under its own name', async (_name, reason, source, config) => {
    h.runtime = { ...automations(), ...config };
    expect(await visitor('How do I reset my account password?')).toMatchObject({ action: 'handoff', reason });
    expect(runs()).toEqual([{ type: 'handoff', status: 'handoff', reason }]);
    expect(h.db.tables.ai_agent_runs[0].metadata).toMatchObject({ final_handoff_source: source });
  });

  it('a visitor who asked for a person did so, whatever rule matched besides', async () => {
    h.runtime = { ...automations(), workflows: [], messageTriggers: [] };
    expect(await visitor('I lost my password, let me talk to a human')).toMatchObject({ action: 'handoff', reason: 'human_request' });
  });

  it('go on without AI credit, and so does the fixed reply to a declined topic', async () => {
    h.runError = new AiBillingError('ai_allowance_exhausted', 'refused', 403);
    const topics = [{ ...automations().topics[0], action: 'decline' }];
    h.runtime = { ...automations(), topics, workflows: [], routingRules: [], messageTriggers: [] };
    expect(await visitor('How do I reset my account password?')).toMatchObject({ action: 'replied' });
    expect(meta().ai_state).toBe('ai_managed');
    expect(h.modelCalls).toBe(0);
  });
});

describe('a chat a person holds', () => {
  beforeEach(() => {
    say('contact', 'I want to talk to a human');
    operatorSteps('Hi, I am Sara, let me check your order.');
    h.db.tables.conversation_messages!.push(...Array.from({ length: 3 }, (_, i) => ({ id: `old-${i}`, conversation_id: 'conv-1', sender_type: 'ai', body: `answer ${i}`, metadata: { source: 'ai_agent' }, created_at: '2025-12-31T10:00:00.000Z' })));
  });

  it.each(['auto_reply_always', 'auto_reply_until_human_joins', 'auto_reply_when_offline'])('%s: a reached cap, a request for a person and the state are all left alone', async (mode) => {
    Object.assign(h.settings, { mode, max_replies_per_conversation: 2 });
    h.availability = 'offline';
    const before = structuredClone(meta());
    const lines = aiLines().length;
    for (const text of ['Thanks, it is order 1234', 'I want to talk to a human']) {
      const res = await visitor(text);
      expect(res.action, text).not.toBe('handoff');
    }
    expect(aiLines()).toHaveLength(lines);
    expect(meta()).toEqual(before);
    expect(h.routed).toEqual([]);
    expect(h.events.filter((e) => e.kind === 'ai_handoff_requested')).toEqual([]);
  });

  it('a message trigger, a workflow and a rule that hands off change nothing: they are recorded as skipped', async () => {
    h.runtime = automations();
    const lines = aiLines().length;
    expect(await visitor('How do I reset my account password?')).toMatchObject({ action: 'suggested' });
    expect(aiLines()).toHaveLength(lines);
    expect(meta().ai_state).toBe('human_active');
    expect(h.routed).toEqual([]);
    const { message_triggers: triggers, workflows } = (h.db.tables.ai_agent_runs!.at(-1)!.metadata as { message_triggers: Row; workflows: Row });
    expect(triggers).toMatchObject({ executed: [], skipped: [{ id: 'mt1', reason: 'human_takeover' }] });
    expect(workflows).toMatchObject({ executedActions: [], skippedActions: [{ workflow_id: 'wf1', reason: 'human_takeover' }] });
  });

  it('suggestions for the operator go on, in every mode; a newer visitor text makes one stale, a file alone does not', async () => {
    for (const mode of ['suggest_only', 'auto_reply_always', 'auto_reply_until_human_joins']) {
      h.settings.mode = mode;
      const had = suggestions().length;
      expect(await visitor(`Where is my order (${mode})?`), mode).toMatchObject({ action: 'suggested' });
      expect(suggestions()).toHaveLength(had + 1);
    }
    h.whileAnswering = () => { operatorSteps('One moment.'); say('contact', null, { attachments: 1 }); };
    expect(await visitor('And the invoice?')).toMatchObject({ action: 'suggested' });
    h.whileAnswering = () => { say('contact', 'Never mind'); };
    expect(await visitor('And the refund?')).toMatchObject({ action: 'skipped', reason: 'stale_superseded_by_newer_visitor_message' });
    expect(meta().ai_state).toBe('human_active');
  });

  it('no suggestions once the owner turned them off for chats a person took', async () => {
    h.settings.allow_suggestions_after_takeover = false;
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'skipped', reason: 'human_already_joined' });
    expect(h.modelCalls).toBe(0);
  });
});

describe('a handoff that already waits', () => {
  beforeEach(() => setMeta({ ...WAITING, ai_handoff_at: h.db.now() }));

  it('is not made again by a rule or a workflow, and with stop on handoff off they do not silence the answer', async () => {
    h.settings.stop_on_handoff = false;
    h.runtime = { ...automations(), messageTriggers: [] };
    expect(await visitor('How do I reset my account password?')).toMatchObject({ action: 'replied' });
    expect(aiLines()).toHaveLength(1);
    expect(h.routed).toEqual([]);
    expect(h.events.filter((e) => e.kind === 'ai_handoff_requested')).toEqual([]);
  });

  it('is announced once, however often the visitor asks for a person', async () => {
    for (let i = 0; i < 3; i++) expect(await visitor('I want to talk to a human')).toMatchObject({ action: 'skipped', reason: 'pending_handoff' });
    expect(aiLines()).toEqual([]);
    expect(h.routed).toEqual([]);
  });

  it('stop on handoff off: the AI goes on answering, and the visitor keeps their place with the team', async () => {
    h.settings.stop_on_handoff = false;
    expect(await visitor('And what are your opening hours?')).toMatchObject({ action: 'replied' });
    expect(aiLines()).toHaveLength(1);
    expect(meta()).toMatchObject({ ai_state: 'needs_human', ai_handoff_requested: true });
    // Neither a second request nor a cap makes the same handoff again.
    expect(await visitor('I want to talk to a human')).toMatchObject({ reason: 'pending_handoff' });
    h.settings.max_replies_per_conversation = 1;
    expect(await visitor('And on Friday?')).toMatchObject({ reason: 'pending_handoff' });
    expect(aiLines()).toHaveLength(1);
    expect(h.routed).toEqual([]);
  });

  it('stop on handoff off: a handoff made while the model answers still stops that answer', async () => {
    h.settings.stop_on_handoff = false;
    setMeta({ ai_state: 'ai_managed', ai_handoff_requested: false });
    h.whileAnswering = () => { setMeta({ ...WAITING, ai_handoff_at: h.db.now() }); };
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'skipped', reason: 'stale_handoff_in_progress' });
    expect(aiLines()).toEqual([]);
  });

  it('suggest only: suggestions go on while the visitor waits for the team', async () => {
    h.settings.mode = 'suggest_only';
    expect(await visitor('And what are your opening hours?')).toMatchObject({ action: 'suggested' });
    expect(meta().ai_state).toBe('needs_human');
  });
});

describe('the pause after a human reply', () => {
  it('off: a reply without a takeover or an assignment does not hold the chat', async () => {
    h.settings.pause_auto_reply_after_human_reply = false;
    operatorSteps('By the way, we are open on Friday.', false);
    expect(await visitor('And on Saturday?')).toMatchObject({ action: 'replied' });
    // The operator's list keeps it: the AI does not take the chat back.
    expect(meta().ai_state).toBe('human_active');
  });

  it('off: a reply newer than the question still wins, and an assignment always holds', async () => {
    h.settings.pause_auto_reply_after_human_reply = false;
    h.whileAnswering = () => operatorSteps('I will answer that.', false);
    expect(await visitor('And on Saturday?')).toMatchObject({ reason: 'stale_human_public_reply' });
    h.whileAnswering = null;
    conv.assigned_to = SARA;
    expect(await visitor('And on Sunday?')).toMatchObject({ action: 'suggested' });
    expect(aiLines()).toEqual([]);
  });
});

describe('messages sent right after each other', () => {
  const send = (row: Row) => maybeRunAiAssistantAfterVisitorMessage(CONFIG, { workspaceId: WS, conversationId: 'conv-1', visitorMessageId: String(row.id), question: String(row.body ?? ''), locale: 'en' });

  it('a second line takes the first one\'s turn; a photo without a word does not', async () => {
    vi.stubEnv('AI_RESPONSE_DEBOUNCE_MS', '20');
    const first = send(say('contact', 'Hello'));
    const second = send(say('contact', 'Where is my order?'));
    expect(await first).toMatchObject({ reason: 'superseded_by_newer_message' });
    expect(await second).toMatchObject({ action: 'replied' });

    const question = send(say('contact', 'And is this the right box?'));
    const photo = send(say('contact', null, { attachments: 1 }));
    expect(await question).toMatchObject({ action: 'replied' });
    expect(await photo).toMatchObject({ action: 'skipped', reason: 'empty_question' });
    expect(aiLines()).toHaveLength(2);
  });
});

describe('a tap on the bot\'s menu while a question is being answered', () => {
  const TAP = { channel_menu_command: 'faq', channel_menu_event: 'true' };
  const QUESTION = 'Where is my order?';
  /** The question's turn, with something in the chat between it and its turn. */
  const askThen = (then: () => void) => {
    const row = say('contact', QUESTION);
    then();
    return maybeRunAiAssistantAfterVisitorMessage(CONFIG, { workspaceId: WS, conversationId: 'conv-1', visitorMessageId: String(row.id), question: QUESTION, locale: 'en' });
  };
  const STALE = { action: 'skipped', reason: 'stale_superseded_by_newer_visitor_message' };

  /** One per stage that asks whether the turn still stands: what is set up, where the message comes, how the turn ends. */
  const STAGES: Array<[string, () => void, 'before' | 'while answering', Row]> = [
    ['before the model is asked', () => undefined, 'before', { action: 'replied' }],
    ['while the model answers', () => undefined, 'while answering', { action: 'replied' }],
    ['when no Run may be opened', () => { h.runError = new AiBillingError('ai_allowance_exhausted', 'refused', 403); }, 'before', { action: 'handoff', reason: 'no_credits' }],
    ['when the model is refused', () => { h.modelError = new AiBillingError('ai_allowance_exhausted', 'refused', 403); }, 'while answering', { action: 'handoff', reason: 'no_credits' }],
    ['when no source answers', () => { h.sources = false; h.runtime = { ...automations(), topics: [], messageTriggers: [], workflows: [], routingRules: [{ ...automations().routingRules[0], trigger_type: 'no_answer', conditions_json: {} }] }; }, 'before', { action: 'handoff' }],
  ];
  const run = ([, setUp, when]: (typeof STAGES)[number], message: () => void) => {
    setUp();
    if (when === 'before') return askThen(message);
    h.whileAnswering = message;
    return askThen(() => undefined);
  };

  it.each(STAGES)('%s: the answer, or its handover, still arrives', async (...stage) => {
    expect(await run(stage, () => say('contact', '/faq', TAP))).toMatchObject(stage[3]);
    expect(aiLines()).toHaveLength(1);
  });

  it.each(STAGES)('%s: words of the visitor take its place', async (...stage) => {
    expect(await run(stage, () => say('contact', '/faq'))).toMatchObject(STALE);
    expect(aiLines()).toEqual([]);
  });

  it('a chat that waits for the team, or was taken, still stops the answer', async () => {
    h.whileAnswering = () => { say('contact', '/faq', TAP); setMeta({ ...WAITING, ai_handoff_at: h.db.now() }); };
    expect(await visitor(QUESTION)).toMatchObject({ action: 'skipped', reason: 'stale_handoff_in_progress' });
    expect(aiLines()).toEqual([]);
  });

  it('a greeting asked for from the menu (/start) comes after the answer, not in its place', async () => {
    vi.stubEnv('AI_RESPONSE_DEBOUNCE_MS', '20');
    const send = (row: Row, question: string, menuTap?: boolean) => maybeRunAiAssistantAfterVisitorMessage(CONFIG, { workspaceId: WS, conversationId: 'conv-1', visitorMessageId: String(row.id), question, locale: 'en', menuTap });
    const answer = send(say('contact', QUESTION), QUESTION);
    const greeting = send(say('contact', '/start', { ...TAP, channel_menu_command: 'start' }), 'Hello', true);
    expect(await answer).toMatchObject({ action: 'replied' });
    expect(await greeting).toMatchObject({ action: 'replied' });

    // Words right behind the tap are the visitor's: one answer, to them.
    const tap = send(say('contact', '/start', { ...TAP, channel_menu_command: 'start' }), 'Hello', true);
    const words = send(say('contact', 'And the invoice?'), 'And the invoice?');
    expect(await tap).toMatchObject({ reason: 'superseded_by_newer_message' });
    expect(await words).toMatchObject({ action: 'replied' });
    expect(aiLines()).toHaveLength(3);
  });

  it('/start tapped twice is greeted once', async () => {
    const start = () => {
      const row = say('contact', '/start', { ...TAP, channel_menu_command: 'start' });
      return maybeRunAiAssistantAfterVisitorMessage(CONFIG, { workspaceId: WS, conversationId: 'conv-1', visitorMessageId: String(row.id), question: 'Hello', locale: 'en', menuTap: true });
    };
    vi.stubEnv('AI_RESPONSE_DEBOUNCE_MS', '20');
    const [first, second] = await Promise.all([start(), start()]);
    expect(first).toMatchObject({ reason: 'superseded_by_newer_message' });
    expect(second).toMatchObject({ action: 'replied' });

    // The second tap comes while the greeting is being written.
    vi.stubEnv('AI_RESPONSE_DEBOUNCE_MS', '0');
    let again: ReturnType<typeof start> | undefined;
    h.whileAnswering = () => { h.whileAnswering = null; again = start(); };
    expect(await start()).toMatchObject(STALE);
    expect(await again).toMatchObject({ action: 'replied' });
    expect(aiLines()).toHaveLength(2);
  });
});

describe('the visitor\'s first message, for the owner\'s automations', () => {
  const send = (row: Row) => maybeRunAiAssistantAfterVisitorMessage(CONFIG, { workspaceId: WS, conversationId: 'conv-1', visitorMessageId: String(row.id), question: String(row.body ?? ''), locale: 'en' });
  const welcomed = () => ({ lines: thread().filter((line) => line === 'ai: Welcome to Acme!').length, priority: conv.priority });
  const ONCE = { lines: 1, priority: 'urgent' };

  beforeEach(() => {
    h.runtime = {
      topics: [], guidanceRules: [], internalTools: [], warnings: [], routingRules: [],
      messageTriggers: [{ id: 'mt1', name: 'Welcome', enabled: true, event_type: 'visitor_first_message', action_type: 'send_message', conditions_json: {}, action_json: { message: 'Welcome to Acme!', continue_ai: true, run_once_per_conversation: false } }],
      workflows: [{ id: 'wf1', name: 'Priority', enabled: true, status: 'active', trigger_json: { type: 'visitor_first_message' }, steps_json: [{ type: 'action', action: { type: 'mark_priority', priority: 'urgent' } }] }],
    };
    h.db.tables.conversation_messages = [];
    __resetCoalescingState();
  });

  it('two quick lines: the turn that answers both is the first, and a later one is not', async () => {
    vi.stubEnv('AI_RESPONSE_DEBOUNCE_MS', '20');
    const [first, second] = [send(say('contact', 'Hello')), send(say('contact', 'How much is it?'))];
    expect(await first).toMatchObject({ reason: 'superseded_by_newer_message' });
    expect(await second).toMatchObject({ action: 'replied' });
    expect(welcomed()).toEqual(ONCE);
    expect(await visitor('And for a team?')).toMatchObject({ action: 'replied' });
    expect(welcomed()).toEqual(ONCE);
  });

  it('a second line that comes while the first one is being answered leaves the first its turn', async () => {
    const first = say('contact', 'Hello');
    say('contact', 'How much is it?');
    await send(first);
    expect(welcomed()).toEqual(ONCE);
  });

  it.each([
    ['a photo without a word', () => say('contact', null, { attachments: 1 })],
    ['a tap on a channel\'s menu', () => say('contact', '/start', { channel_menu_command: 'start', channel_menu_event: 'true' })],
  ])('after %s, the question is the first message', async (_name, before) => {
    before();
    expect(await visitor('Is this one in stock?')).toMatchObject({ action: 'replied' });
    expect(welcomed()).toEqual(ONCE);
    await visitor('And in blue?');
    expect(welcomed()).toEqual(ONCE);
  });

  it('a message from before, that nobody answered, was the first one', async () => {
    say('contact', 'Hello');
    await visitor('Anybody there?');
    expect(welcomed()).toEqual({ lines: 0, priority: 'normal' });
  });
});

describe('conditions on the page and on the visitor\'s e-mail', () => {
  const PRICING = 'https://acme.example/pricing?plan=pro';
  const ask = (pageUrl?: string) => maybeRunAiAssistantAfterVisitorMessage(CONFIG, {
    workspaceId: WS, conversationId: 'conv-1', visitorMessageId: String(say('contact', 'Hello, a question').id), question: 'Hello, a question', locale: 'en',
    ...(pageUrl ? { pageContext: { currentPageUrl: pageUrl } } : {}),
  });
  const withRule = (type: string, value?: unknown) => {
    const condition = { type, ...(value === undefined ? {} : { value }) };
    h.runtime = {
      topics: [], guidanceRules: [], internalTools: [], warnings: [], routingRules: [],
      messageTriggers: [{ id: 'mt1', name: 'Line', enabled: true, event_type: 'visitor_first_message', action_type: 'send_message', conditions_json: { [type]: value ?? true }, action_json: { message: 'Triggered', continue_ai: true } }],
      workflows: [{ id: 'wf1', name: 'Priority', enabled: true, status: 'active', trigger_json: { type: 'visitor_first_message' }, steps_json: [{ type: 'condition', condition }, { type: 'action', action: { type: 'mark_priority', priority: 'urgent' } }] }],
    };
  };
  const ran = () => ({ trigger: thread().includes('ai: Triggered'), workflow: conv.priority === 'urgent' });
  const contact = (email: string | null, metadata: Row = {}) => {
    conv.contact_id = 'c-1';
    h.db.tables.contacts = [{ id: 'c-1', workspace_id: WS, email, metadata }];
  };

  it.each([[PRICING, true], ['https://acme.example/blog', false], [undefined, false]])('the page address contains "/pricing": %s', async (url, met) => {
    withRule('page_url_contains', '/pricing');
    await ask(url);
    expect(ran()).toEqual({ trigger: met, workflow: met });
  });

  it.each([
    ['one on the contact', 'v@example.com', undefined, true],
    ['one they typed that another contact holds', null, undefined, true, { unverified_email: 'v@example.com' }],
    ['none on the contact', null, undefined, false],
    ['none, and none is asked for', null, false, true],
    ['one, and none is asked for', 'v@example.com', false, false],
  ] as Array<[string, string | null, boolean | undefined, boolean, Row?]>)('the visitor has an e-mail: %s', async (_name, email, value, met, metadata) => {
    withRule('visitor_email_exists', value);
    contact(email, metadata);
    await ask();
    expect(ran()).toEqual({ trigger: met, workflow: met });
  });

  it('a contact that cannot be read meets neither, and nobody\'s contact is read without such a condition', async () => {
    withRule('visitor_email_exists', false);
    contact(null);
    h.db.failing.add('contacts');
    await ask();
    expect(ran()).toEqual({ trigger: false, workflow: false });
    withRule('page_url_contains', '/pricing');
    h.db.reads.length = 0;
    await ask(PRICING);
    expect(h.db.reads).not.toContain('contacts');
  });
});

describe('the prompt an owner tests is the prompt a visitor\'s turn gets', () => {
  const RULE = 'Mention the free returns';
  beforeEach(() => {
    h.settings = {
      ...h.settings, instructions: { tone: 'playful', brand_voice: 'warm and short', do_list: ['Thank the visitor'], pricing_instructions: 'Name the yearly price first' },
      handoff_message_localized: { en: 'A colleague of ours takes over.' }, allow_clarifying_questions: false, handoff_when_no_kb_match: false,
    };
    h.sources = false;
    h.runtime = {
      topics: [{ id: 't1', slug: 'pricing', name: 'Pricing', enabled: true, action: 'answer', keywords: ['cost'], examples: [], confidence_threshold: 0.1, priority: 1 }],
      guidanceRules: [{ id: 'g1', title: 'Returns', body: RULE, description: null, type: 'answer', enabled: true, priority: 1 }],
      internalTools: [], warnings: [], routingRules: [], messageTriggers: [], workflows: [],
    };
  });
  const QUESTION = 'What does it cost?';
  const OWNERS_WORDS = ['the AI assistant for Acme', RULE, 'Tone preference: playful', 'warm and short', 'Thank the visitor', 'Name the yearly price first', 'A colleague of ours takes over.'];

  it('in the Playground', async () => {
    await visitor(QUESTION);
    const turn = h.asked;
    h.asked = { systemPrompt: '', prompt: '' };
    expect(await runPlayground(CONFIG, { workspaceId: WS, question: QUESTION, locale: 'en' })).toMatchObject({ action: 'answer' });
    for (const words of OWNERS_WORDS) expect(h.asked.systemPrompt).toContain(words);
    const live = new Set(turn.systemPrompt.split('\n'));
    expect(h.asked.systemPrompt.split('\n').filter((line) => !live.has(line))).toEqual([]);
    expect(h.asked.prompt).toContain('Do not ask a clarifying question');
  });

  it('in the test cases', async () => {
    const { prompt_preview: preview } = await runDryRunTest(CONFIG, { workspaceId: WS, message: QUESTION, locale: 'en', callLLM: false });
    for (const words of OWNERS_WORDS) expect(preview?.system).toContain(words);
  });
});

describe('a workflow for "the AI has no answer"', () => {
  const QUESTION = 'What is your order number?';
  const withStep = (action: Row, tools: string[] = ['handoff_to_operator']) => {
    h.runtime = {
      topics: [{ id: 't1', slug: 'plans', name: 'Plans', enabled: true, action: 'answer', keywords: ['plan'], examples: [], confidence_threshold: 0.1, priority: 1 }],
      guidanceRules: [], warnings: [], routingRules: [], messageTriggers: [],
      internalTools: tools.map((name) => ({ name, enabled: true, tool_type: 'internal' })),
      workflows: [{ id: 'wf1', name: 'Ask', enabled: true, status: 'active', trigger_json: { type: 'ai_no_answer' }, steps_json: [{ type: 'action', action }] }],
    };
  };
  beforeEach(() => {
    h.sources = false;
    h.db.tables.conversation_messages = [];
  });

  it('that asks the visitor something waits for the answer; the next time, the team gets the chat', async () => {
    withStep({ type: 'ask_question', message: QUESTION });
    expect(await visitor('How much is the Pro plan?')).toMatchObject({ ran: true, action: 'replied', messageId: aiLines()[0]?.id });
    expect(thread().slice(1)).toEqual([`ai: ${QUESTION}`]);
    expect(meta().ai_state).toBe('ai_managed');
    expect(h.routed).toEqual([]);
    expect(runs()).toEqual([{ type: 'auto_reply', status: 'replied', reason: null }]);

    expect(await visitor('How much is the Pro plan, for order 1234?')).toMatchObject({ action: 'handoff' });
    expect(thread().filter((line) => line === `ai: ${QUESTION}`)).toHaveLength(1);
    expect(meta().ai_state).toBe('needs_human');
  });

  it('that asks is the reply of an agent that is otherwise silent there', async () => {
    h.settings.fallback_behavior = 'silent';
    withStep({ type: 'ask_question', message: QUESTION });
    expect(await visitor('How much is the Pro plan?')).toMatchObject({ action: 'replied', messageId: aiLines()[0]?.id });
    expect(runs()).toEqual([{ type: 'auto_reply', status: 'replied', reason: null }]);
  });

  it('that stops the AI without a word leaves nobody waiting: the team gets the chat', async () => {
    withStep({ type: 'mark_priority', priority: 'urgent', continue_ai: false }, []);
    expect(await visitor('How much is the Pro plan?')).toMatchObject({ action: 'handoff' });
    expect(conv.priority).toBe('urgent');
    expect(meta().ai_state).toBe('needs_human');
  });

  it('that only writes a line still hands the chat over', async () => {
    withStep({ type: 'send_message', message: 'I could not find that.' });
    expect(await visitor('How much is the Pro plan?')).toMatchObject({ action: 'handoff' });
    expect(thread()[1]).toBe('ai: I could not find that.');
    expect(meta().ai_state).toBe('needs_human');
  });

  it('and a rule of the owner that hands such a chat over wins over the question', async () => {
    withStep({ type: 'ask_question', message: QUESTION }, []);
    (h.runtime as { routingRules: Row[] }).routingRules = [{ id: 'rr1', name: 'No answer', enabled: true, trigger_type: 'no_answer', conditions_json: {}, action_type: 'handoff', action_json: {}, priority: 1 }];
    expect(await visitor('How much is the Pro plan?')).toMatchObject({ action: 'handoff' });
    expect(meta().ai_state).toBe('needs_human');
  });
});

describe('a rule of the owner for "no answer: hand off"', () => {
  beforeEach(() => {
    h.sources = false;
    h.runtime = {
      topics: [], guidanceRules: [], warnings: [], messageTriggers: [], workflows: [], internalTools: [],
      routingRules: [{ id: 'rr1', name: 'No answer', enabled: true, trigger_type: 'no_answer', conditions_json: {}, action_type: 'handoff', action_json: {}, priority: 1 }],
    };
  });

  it.each(['Hello there!', 'Thanks a lot!', 'سلام، وقت بخیر', 'خب ممنون', 'Teşekkürler'])('leaves "%s" to the AI', async (text) => {
    expect(await visitor(text)).toMatchObject({ action: 'replied' });
    expect(meta().ai_state).toBe('ai_managed');
    expect(h.routed).toEqual([]);
  });

  it('takes the question after a greeting, in the same message or the next one', async () => {
    await visitor('سلام');
    expect(await visitor('سلام، گارانتی دارید؟')).toMatchObject({ action: 'handoff' });
    expect(h.routed).toEqual(['conv-1']);
  });

  it('takes the "yes" to what the AI asked or offered', async () => {
    expect(await visitor('Yes please')).toMatchObject({ action: 'handoff' });
  });
});

describe('the row is read again before anything is written', () => {
  it('an answer the AI is not sure of does not take the chat from the operator who stepped in', async () => {
    h.answer = "I don't know the answer to that, I'm not sure.";
    h.whileAnswering = () => operatorSteps('Hi, Sara here, I am on it.');
    const res = await visitor('Can you match a competitor?');
    expect(res).toMatchObject({ ran: false, action: 'skipped', reason: 'stale_human_public_reply' });
    expect(meta().ai_state).toBe('human_active');
    expect(thread().at(-1)).toBe('agent: Hi, Sara here, I am on it.');
    expect(h.routed).toEqual([]);
  });

  it('the same answer in a chat nobody took is still a handoff', async () => {
    h.answer = "I don't know the answer to that, I'm not sure.";
    expect(await visitor('Can you match a competitor?')).toMatchObject({ action: 'handoff' });
    expect(meta().ai_state).toBe('needs_human');
    expect(h.routed).toEqual(['conv-1']);
  });

  it('assigned while the model answers: the answer is not delivered over them', async () => {
    h.whileAnswering = () => { conv.assigned_to = SARA; };
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'skipped', reason: 'stale_human_takeover' });
    expect(aiLines()).toEqual([]);
  });

  it('taken right after the AI\'s message was stored: the chat stays the operator\'s', async () => {
    h.afterDelivery = () => operatorSteps('Hi, Sara here.');
    expect(await visitor('Where is my order?')).toMatchObject({ action: 'replied' });
    expect(meta()).toMatchObject({ ai_state: 'human_active', managed_by_ai: false });
    expect(conv.assigned_to).toBe(SARA);
  });
});

describe('the state writes themselves', () => {
  const ids = { workspaceId: WS, conversationId: 'conv-1' };

  it('markAiManaged takes only a chat nobody has', async () => {
    for (const [row, state] of [
      [{ assigned_to: SARA, metadata: {} }, undefined],
      [{ assigned_to: null, metadata: { ...WAITING } }, 'needs_human'],
      [{ assigned_to: null, metadata: { ai_state: 'human_active', human_takeover_at: at() } }, 'human_active'],
      [{ assigned_to: null, status: 'closed', metadata: {} }, undefined],
      [{ assigned_to: null, status: 'open', metadata: {} }, 'ai_managed'],
      [{ assigned_to: null, metadata: { ai_state: 'ai_managed' } }, 'ai_managed'],
    ] as Array<[Row, string | undefined]>) {
      Object.assign(conv, row);
      await markAiManaged(CONFIG, ids);
      expect(meta().ai_state, JSON.stringify(row)).toBe(state);
    }
  });

  it('commitNeedsHuman and the visitor\'s button leave a held or waiting chat as it is', async () => {
    operatorSteps('Hi.');
    expect(await commitNeedsHuman(CONFIG, { ...ids, reason: 'low_confidence' })).toMatchObject({ ok: false, held: 'person' });
    await markNeedsHuman(CONFIG, { ...ids, reason: 'human_request' });
    expect(meta().ai_state).toBe('human_active');
    conv.assigned_to = null;
    conv.metadata = { ...WAITING };
    expect(await commitNeedsHuman(CONFIG, { ...ids, reason: 'low_confidence' })).toMatchObject({ ok: false, held: 'waiting' });
    expect(meta().ai_handoff_reason).toBe('human_request');
    expect(h.events).toEqual([]);
    expect(h.routed).toEqual([]);
  });

  it('a row that changes between the read and the write is judged again', async () => {
    const answer = h.db.rpc!;
    let once = true;
    h.db.rpc = (fn, args) => {
      if (once && fn === 'patch_conversation_metadata') { once = false; operatorSteps('Hi.'); }
      return answer(fn, args);
    };
    expect(await commitNeedsHuman(CONFIG, { ...ids, reason: 'low_confidence' })).toMatchObject({ ok: false, held: 'person' });
    expect(meta().ai_state).toBe('human_active');
  });

  it('a database before 377 keeps the plain write', async () => {
    const answer = h.db.rpc!;
    h.db.rpc = (fn, args) => ('p_expected' in args ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } } : answer(fn, args));
    expect(await commitNeedsHuman(CONFIG, { ...ids, reason: 'low_confidence' })).toMatchObject({ ok: true });
    expect(meta().ai_state).toBe('needs_human');
  });
});
