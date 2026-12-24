// @vitest-environment node
/**
 * Who holds the chat, and a turn the workspace has no AI credit for, on a real
 * database built by the whole chain (377 included), through the real engine,
 * the real billing Run under ENFORCED, the real routing and the real Say Now:
 *
 *   M1  patch_conversation_metadata's fourth argument: the patch applies only
 *       while the row still reads as expected; the file runs twice; only the
 *       server may call it;
 *   H1  the AI's state never lands on a chat a person took, or whose handoff
 *       waits, also when that happened between the read and the write;
 *   C1  the credit is used up: the visitor is told once that the team takes
 *       over, the chat waits for a person, and a second message adds nothing;
 *   C2  no model of the route has a price: the same, `no_ai_provider`;
 *   C3  a person holds the chat: nothing is written;
 *   L1  the hourly limit counts the workspace's automatic replies, whichever
 *       chat they were in; the greeting and Say Now are not among them;
 *   S1  Say Now, handed off while the model writes: refused, nothing sent, the
 *       chat stays the team's; the same request twice is one message.
 *
 * The model, the realtime publisher and the platform's AI gate are stand-ins.
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  modelCalls: 0,
  whileWriting: null as null | (() => Promise<void>),
}));

vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async () => ({ ok: true }),
  publishOperatorEvent: async () => undefined,
}));
vi.mock('../../../server/services/ai-agent/platformGuards.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai-agent/platformGuards.js')>()),
  isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }),
}));
vi.mock('../../../server/services/ai/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai/index.js')>()),
  executeAICompletion: async () => {
    h.modelCalls++;
    await h.whileWriting?.();
    return { text: 'Your order ships tomorrow.', provider: 'openai', model: 'priced-model' };
  },
}));

suite('who holds the chat, on a real database (377)', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const owner = randomUUID();
  const ws = randomUUID();
  let config: ReturnType<typeof import('../../../server/config.js')['loadConfig']>;
  let engine: typeof import('../../../server/services/ai-agent/engine.js');
  let handoff: typeof import('../../../server/services/ai-agent/handoffState.js');
  let sayNow: typeof import('../../../server/services/ai-agent/sayNow.js');
  let setBillingMode: typeof import('../../../server/services/ai-billing/mode.js')['setBillingMode'];

  const useModel = (model: string) => q(
    `INSERT INTO public.app_runtime_config (key, value) VALUES ('default_ai_provider', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    [JSON.stringify({ provider: 'openai', api_key: 'test-key', model })],
  );
  const conversation = async (metadata: Row = {}, assignedTo: string | null = null) => String((await one(
    `INSERT INTO public.conversations (workspace_id, status, assigned_to, metadata) VALUES ($1, 'open', $2, $3::jsonb) RETURNING id`,
    [ws, assignedTo, JSON.stringify(metadata)],
  )).id);
  const visitorSays = async (cid: string, body: string) => {
    const id = String((await one(
      `INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'contact', $2) RETURNING id`, [cid, body],
    )).id);
    return engine.maybeRunAiAssistantAfterVisitorMessage(config, { workspaceId: ws, conversationId: cid, visitorMessageId: id, question: body, locale: 'en' });
  };
  const chat = (cid: string) => one(`SELECT status, assigned_to, metadata FROM public.conversations WHERE id = $1`, [cid]);
  const aiLines = (cid: string) => q(`SELECT id, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'ai'`, [cid]);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `aihold377_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `p-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled, assignment_mode, first_response_timeout_minutes) VALUES ($1, true, 'manual', 0)`, [ws]);
    await q(`INSERT INTO public.ai_agent_settings (workspace_id, enabled, mode, agent_name) VALUES ($1, true, 'auto_reply_always', 'Aria')`, [ws]);
    // One priced model, a sell policy and a rate; the workspace has no credit.
    await q(`SELECT public.ai_publish_rate_card('openai', 'priced-model', 'USD', $1::jsonb)`,
      [JSON.stringify([{ component_type: 'INPUT', unit_amount: 0.1 }, { component_type: 'OUTPUT', unit_amount: 0.5 }])]);
    await q(`INSERT INTO public.ai_exchange_rates (from_currency, to_currency, rate) VALUES ('USD', 'IRR', 1000000)`);
    await q(`INSERT INTO public.ai_sell_policies (scope, multiplier) VALUES ('GLOBAL', 1.5)`);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
      AI_RESPONSE_DEBOUNCE_MS: '0',
    });
    // A turn's first run loads the pre-chat rules, routing and billing.
    vi.setConfig({ testTimeout: 60_000 });
    delete process.env.DATABASE_MODE;
    config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: false };
    engine = await import('../../../server/services/ai-agent/engine.js');
    handoff = await import('../../../server/services/ai-agent/handoffState.js');
    sayNow = await import('../../../server/services/ai-agent/sayNow.js');
    ({ setBillingMode } = await import('../../../server/services/ai-billing/mode.js'));
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    Object.assign(h, { modelCalls: 0, whileWriting: null });
    await setBillingMode(config, 'ENFORCED');
    await useModel('priced-model');
  });

  it('M1 patches only while the row still reads as expected, runs twice, and is the server\'s alone', async () => {
    const cid = await conversation({ ai_state: 'ai_managed', kept: 'x' });
    const patch = async (expected: Row | null, by = ws) => (await one(
      `SELECT public.patch_conversation_metadata($1::uuid, $2::uuid, '{"ai_state":"needs_human"}'::jsonb, $3::jsonb) AS m`, [cid, by, expected && JSON.stringify(expected)],
    )).m;
    expect(await patch({ ai_state: null })).toBeNull();
    expect(await patch({ ai_state: 'ai_managed', assigned_to: owner })).toBeNull();
    expect(await patch({ ai_state: 'ai_managed', status: 'closed' })).toBeNull();
    expect(await patch({ ai_state: 'ai_managed' }, randomUUID())).toBeNull();
    expect((await chat(cid)).metadata).toMatchObject({ ai_state: 'ai_managed' });
    expect(await patch({ ai_state: 'ai_managed', assigned_to: null, status: 'open', human_takeover_at: null })).toMatchObject({ ai_state: 'needs_human', kept: 'x' });
    expect(await patch(null)).toMatchObject({ ai_state: 'needs_human' });

    const file = readFileSync('database/migrations/377_conversation_metadata_expected.sql', 'utf8');
    await q(file);
    await q(file);
    const roles = await q(
      `SELECT r.rolname, has_function_privilege(r.rolname, 'public.patch_conversation_metadata(uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS may
         FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated', 'service_role') ORDER BY 1`);
    expect(roles).toEqual([{ rolname: 'anon', may: false }, { rolname: 'authenticated', may: false }, { rolname: 'service_role', may: true }]);
  });

  it('H1 the AI\'s state never lands on a chat a person took or a handoff that waits', async () => {
    const free = await conversation();
    await handoff.markAiManaged(config, { workspaceId: ws, conversationId: free });
    expect((await chat(free)).metadata).toMatchObject({ ai_state: 'ai_managed', managed_by_ai: true });

    const waiting = await conversation({ ai_state: 'needs_human', ai_handoff_requested: true });
    await handoff.markAiManaged(config, { workspaceId: ws, conversationId: waiting });
    expect((await chat(waiting)).metadata).toEqual({ ai_state: 'needs_human', ai_handoff_requested: true });

    // Both at once, over and over: whoever comes first, the person keeps it.
    for (let i = 0; i < 10; i++) {
      const cid = await conversation({ ai_state: 'ai_managed' });
      const take = async () => {
        await q(`UPDATE public.conversations SET assigned_to = $2 WHERE id = $1`, [cid, owner]);
        await handoff.markHumanTakeover(config, { workspaceId: ws, conversationId: cid, operatorId: owner, reason: 'operator_replied' });
      };
      const [, , commit] = await Promise.all([
        take(),
        handoff.markAiManaged(config, { workspaceId: ws, conversationId: cid }),
        handoff.commitNeedsHuman(config, { workspaceId: ws, conversationId: cid, reason: 'no_credits' }),
      ]);
      const after = await chat(cid);
      expect(after.assigned_to).toBe(owner);
      expect((after.metadata as Row).ai_state).toBe('human_active');
      expect((after.metadata as Row).human_takeover_at).toBeTruthy();
      expect(typeof commit.ok).toBe('boolean');
    }
  });

  it.each([
    ['C1 the credit is used up', 'priced-model', 'no_credits'],
    ['C2 no model of the route has a price', 'model-without-a-price', 'no_ai_provider'],
  ])('%s: the visitor is told once, and the chat waits for the team', async (_name, model, reason) => {
    await useModel(model);
    const cid = await conversation({ ai_state: 'ai_managed', managed_by_ai: true });
    expect(await visitorSays(cid, 'Where is my order?')).toMatchObject({ action: 'handoff', reason });
    expect(await aiLines(cid)).toHaveLength(1);
    expect((await chat(cid)).metadata).toMatchObject({ ai_state: 'needs_human', ai_handoff_requested: true, ai_handoff_reason: reason, managed_by_ai: false });

    await visitorSays(cid, 'Hello?');
    expect(await aiLines(cid)).toHaveLength(1);
    expect(h.modelCalls).toBe(0);
  });

  it('C3 a person holds the chat: nothing is written', async () => {
    const cid = await conversation({ ai_state: 'human_active', human_takeover_at: new Date().toISOString() }, owner);
    const before = await chat(cid);
    expect(await visitorSays(cid, 'Where is my order?')).toMatchObject({ ran: false });
    expect(await aiLines(cid)).toEqual([]);
    expect(await chat(cid)).toEqual(before);
  });

  it('L1 the hourly limit is the whole workspace\'s, and only automatic replies count', async () => {
    await setBillingMode(config, 'METER_ONLY');
    const { getConversationState } = await import('../../../server/services/ai-agent/conversationState.js');
    const { logRun } = await import('../../../server/services/ai-agent/logs.js');
    const { storeIntroBeforeFirstMessage } = await import('../../../server/services/ai-agent/intro.js');
    const { getOrCreateSettings } = await import('../../../server/services/ai-agent/settings.js');
    const settings = await getOrCreateSettings(config, ws);
    const cid = await conversation({ ai_state: 'ai_managed', managed_by_ai: true });
    const counted = async (limit = 5) => {
      const state = await getConversationState(config, ws, cid, { max_replies_per_hour: limit });
      return { hour: state.aiRepliesInLastHour, thread: state.aiRepliesCountInConversation };
    };
    const { hour: before } = await counted();

    await storeIntroBeforeFirstMessage(config, { workspaceId: ws, conversationId: cid, greeting: { ok: true, settings, body: 'Hi!', agentName: 'Aria', agentLogoUrl: null } });
    await logRun(config, { workspaceId: ws, conversationId: cid, visitorMessageId: randomUUID(), runType: 'auto_reply', mode: 'operator_say_now', status: 'replied' });
    expect(await counted()).toEqual({ hour: before, thread: 0 });

    const other = await conversation({ ai_state: 'ai_managed', managed_by_ai: true });
    await logRun(config, { workspaceId: ws, conversationId: other, visitorMessageId: randomUUID(), runType: 'auto_reply', mode: 'auto_reply_always', status: 'replied' });
    expect(await counted()).toEqual({ hour: before + 1, thread: 0 });
    expect(await counted(0)).toEqual({ hour: 0, thread: 0 });

    await q(`UPDATE public.ai_agent_settings SET max_replies_per_hour = $2 WHERE workspace_id = $1`, [ws, before + 1]);
    expect(await visitorSays(cid, 'Where is my order?')).toMatchObject({ action: 'handoff', reason: 'rate_limited' });
    expect((await chat(cid)).metadata).toMatchObject({ ai_state: 'needs_human', ai_handoff_reason: 'rate_limited' });
    await q(`UPDATE public.ai_agent_settings SET max_replies_per_hour = 20 WHERE workspace_id = $1`, [ws]);
  });

  it('S1 Say Now: refused when the chat was handed off while the model wrote; the same request twice is one message', async () => {
    await setBillingMode(config, 'METER_ONLY');
    const say = (cid: string, clientMessageId?: string) => sayNow.operatorSayNow(config, {
      workspaceId: ws, conversationId: cid, operatorId: owner, body: 'it ships tomorrow', clientMessageId,
    });
    const asked = await conversation({ ai_state: 'ai_managed', managed_by_ai: true });
    h.whileWriting = async () => { await handoff.commitNeedsHuman(config, { workspaceId: ws, conversationId: asked, reason: 'human_request' }); };
    expect(await say(asked)).toMatchObject({ ok: false, reason: 'not_ai_managed', httpStatus: 409 });
    expect(await aiLines(asked)).toEqual([]);
    expect((await chat(asked)).metadata).toMatchObject({ ai_state: 'needs_human', ai_handoff_requested: true });

    h.whileWriting = null;
    h.modelCalls = 0;
    const cid = await conversation({ ai_state: 'ai_managed', managed_by_ai: true });
    const first = await say(cid, 'say-now-request-0001');
    expect(first).toMatchObject({ ok: true, text: 'Your order ships tomorrow.' });
    expect(await say(cid, 'say-now-request-0001')).toEqual(first);
    expect(await aiLines(cid)).toHaveLength(1);
    expect(h.modelCalls).toBe(1);
    // The unique index is what keeps two servers to one message.
    const { insertAiMessage } = await import('../../../server/services/ai-agent/responder.js');
    expect(await insertAiMessage(config, { workspaceId: ws, conversationId: cid, body: 'again', source: 'ai_agent', clientMessageId: 'say-now-request-0001' }))
      .toMatchObject({ id: null });
    expect(await aiLines(cid)).toHaveLength(1);
  });
});
