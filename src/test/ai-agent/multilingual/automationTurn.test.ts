// @vitest-environment node
/**
 * A whole turn with the workspace's own automations in it: a message trigger
 * and a workflow speak the visitor's language when a translation is
 * published, their own words otherwise, and the run says which automation was
 * silent because of its language (docs/visitor-widget/P2D.md §6).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOW, WS, createTurnWorld, visitorSays } from './turnWorld';
import type { Row } from '../../conversations/fakeServiceDb';
import { modelThat, type Held } from './answerMocks';

const w = vi.hoisted(() => ({ world: null, plan: true, published: [] }) as never) as Held;
vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => w.world.client }));
vi.mock('../../../../server/services/ai/index.js', async () => (await import('./answerMocks')).ai(w));
vi.mock('../../../../server/services/ai-agent/embeddings/index.js', async (o) => (await import('./answerMocks')).embeddings(w, o as never));
vi.mock('../../../../server/services/ai-billing/runContext.js', async (o) => (await import('./answerMocks')).billing(w, o as never));
vi.mock('../../../../server/services/ai-agent/settings.js', async (o) => (await import('./answerMocks')).settings(w, o as never));
vi.mock('../../../../server/services/platformRegion.js', async (o) => (await import('./answerMocks')).region(w, o as never));
vi.mock('../../../../server/middleware/featureGating.js', async (o) => (await import('./answerMocks')).plan(w, o as never));
vi.mock('../../../../server/services/widget/configSnapshot.js', async (o) => (await import('./answerMocks')).published(w, o as never));
vi.mock('../../../../server/services/ai-agent/platformGuards.js', () => ({ isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }) }));
vi.mock('../../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => {} }));
vi.mock('../../../../server/services/ai-agent/coalescing.js', async (o) => ({
  ...(await o<object>()), coalesceVisitorBurst: async () => ({ proceed: true, waitedMs: 0, supersededByMessageId: null }),
}));
vi.mock('../../../../server/lib/workspaceId.js', async (o) => ({ ...(await o<object>()), canonicalWorkspaceId: (id: unknown) => id as string }));
vi.mock('../../../../server/services/channels/telegram/runtime.js', async (o) => ({ ...(await o<object>()), isWorkspaceUnreachable: async () => false }));
vi.mock('../../../../server/services/chatRouting.js', async (o) => ({ ...(await o<object>()), anyChatOperatorPresent: async () => true, routeConversationToOperator: async () => ({ outcome: 'queued' }) }));

vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../../server/services/ai-agent/engine.js');
const { AiBillingError } = await import('../../../../server/services/ai-billing/errors.js');
const { invalidateRuntimeConfig } = await import('../../../../server/services/ai-agent/runtimeConfig.js');
const { __resetContentTextsForTests } = await import('../../../../server/services/contentTranslation/resolve.js');
const { labelItemId, sourceHash } = await import('../../../../server/services/contentTranslation/hash.js');

const HELLO = 'Hello! Tell us your order number and we will look it up.';
const HALLO = 'Hallo! Nennen Sie uns Ihre Bestellnummer, wir sehen nach.';
const PERSIAN = 'سلام! شمارهٔ سفارشتان را بنویسید تا پیگیری کنیم.';
const ARABIC = 'مرحبا! اكتب لنا رقم الطلب وسنتحقق منه.';

const trigger = (message: string): Row => ({
  id: 'trg-1', workspace_id: WS, name: 'Order help', event_type: 'visitor_first_message', conditions_json: {},
  action_type: 'send_message', action_json: { message }, delay_seconds: 0, enabled: true,
});
const workflow = (...messages: string[]): Row => ({
  id: 'wf-1', workspace_id: WS, name: 'Welcome', description: null, trigger_json: { type: 'visitor_first_message' },
  steps_json: messages.map((message) => ({ type: 'action', action: { type: 'send_message', message, continue_ai: false } })), enabled: true, status: 'active', version: 1,
});
const german = (kind: string, item_id: string, field: string, original: string, text: string): Row => ({
  workspace_id: WS, kind, item_id, field, language: 'de', published_text: text, published_source_hash: sourceHash(original),
});

/** The turn of a first message, with these automations and published translations. */
async function turn(says: string, tables: Record<string, Row[]>, { multilingual = true, ui }: { multilingual?: boolean; ui?: string } = {}) {
  w.world = createTurnWorld({
    tables, model: modelThat({ language: 'de', english: 'hello', search: {} }, 'An answer of the AI.'),
    settings: { multilingual_answers: multilingual, handoff_on_low_confidence: false, handoff_when_no_kb_match: false },
  });
  await maybeRunAiAssistantAfterVisitorMessage({} as never, visitorSays(w.world, says, { ui_language: ui }) as never);
  const { db } = w.world;
  return {
    sent: db.tables.conversation_messages.filter((m) => m.sender_type === 'ai').map((m) => m.body),
    run: db.tables.ai_agent_runs.at(-1)!.metadata as { message_triggers: { skipped: unknown[] }; workflows: { skippedActions: unknown[] } },
    readsOfTranslations: db.reads.filter((table) => table === 'workspace_content_translations').length,
  };
}

beforeAll(() => { for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {}); });
beforeEach(() => { invalidateRuntimeConfig(WS); __resetContentTextsForTests(); w.plan = true; w.published = []; });

const DE = 'Guten Tag, ich habe eine Frage zu meiner Bestellung.';

describe('a German visitor\'s first message', () => {
  it('fires the trigger in German, from the published translation', async () => {
    const t = await turn(DE, { ai_agent_message_triggers: [trigger(HELLO)], workspace_content_translations: [german('ai_trigger', 'trg-1', 'message', HELLO, HALLO)] }, { ui: 'de' });
    expect(t.sent).toEqual([HALLO]);
  });

  it('without a translation the owner\'s words are sent; Persian ones are not, and the AI answers', async () => {
    expect((await turn(DE, { ai_agent_message_triggers: [trigger(HELLO)] }, { ui: 'de' })).sent).toEqual([HELLO]);
    invalidateRuntimeConfig(WS);
    const persian = await turn(DE, { ai_agent_message_triggers: [trigger(PERSIAN)], ai_agent_workflows: [workflow(PERSIAN)] }, { ui: 'de' });
    expect(persian.sent).toEqual(['An answer of the AI.']);
    expect(persian.run.message_triggers.skipped).toEqual([{ id: 'trg-1', name: 'Order help', reason: 'language_mismatch' }]);
    expect(persian.run.workflows.skippedActions).toEqual([expect.objectContaining({ workflow_name: 'Welcome', reason: 'language_mismatch' })]);
  });

  it('a turn the credit refused goes to the team, and its run still names what was not sent', async () => {
    w.world = createTurnWorld({
      tables: { ai_agent_message_triggers: [trigger(PERSIAN)], ai_agent_workflows: [workflow(PERSIAN)] },
      model: modelThat('fails', ''), settings: { multilingual_answers: true },
    });
    w.world.billing.beginAiRunGuarded = async () => { throw new AiBillingError('ai_allowance_exhausted', 'no credit left'); };
    await maybeRunAiAssistantAfterVisitorMessage({} as never, visitorSays(w.world, DE, { ui_language: 'de' }) as never);
    expect(w.world.db.tables.ai_agent_runs.at(-1)!.metadata).toMatchObject({
      run_refused: true,
      message_triggers: { skipped: [{ id: 'trg-1', reason: 'language_mismatch' }] },
      workflows: { skippedActions: [{ workflow_name: 'Welcome', reason: 'language_mismatch' }] },
    });
  });

  it('each step of a workflow has its own translation', async () => {
    const t = await turn(DE, {
      ai_agent_workflows: [workflow(HELLO, 'We answer within the hour.')],
      workspace_content_translations: [german('ai_workflow', 'wf-1', `s.${labelItemId(HELLO)}`, HELLO, HALLO)],
    }, { ui: 'de' });
    expect(t.sent).toEqual([HALLO, 'We answer within the hour.']);
  });

  it('the plan took the translations away: the owner\'s words', async () => {
    w.plan = { without: ['content_translation'] };
    const t = await turn(DE, { ai_agent_message_triggers: [trigger(HELLO)], workspace_content_translations: [german('ai_trigger', 'trg-1', 'message', HELLO, HALLO)] }, { ui: 'de' });
    expect(t.sent).toEqual([HELLO]);
  });
});

describe('Arabic and Persian share their letters, not their readers', () => {
  it('an Arabic message reaches an Arabic visitor, and not a Persian one', async () => {
    expect((await turn('مرحبا، أريد أن أسأل عن الطلب الذي اشتريته أمس', { ai_agent_message_triggers: [trigger(ARABIC)] }, { ui: 'ar' })).sent).toEqual([ARABIC]);
    invalidateRuntimeConfig(WS);
    const persian = await turn('سلام، می‌خواهم دربارهٔ سفارشم بپرسم', { ai_agent_message_triggers: [trigger(ARABIC)], ai_agent_workflows: [workflow(HELLO)] }, { ui: 'fa' });
    expect(persian.sent).toEqual(['An answer of the AI.']);
    // The AI answered instead, and the run names both.
    expect(persian.run.message_triggers.skipped).toEqual([{ id: 'trg-1', name: 'Order help', reason: 'language_mismatch' }]);
    expect(persian.run.workflows.skippedActions).toEqual([expect.objectContaining({ workflow_name: 'Welcome', reason: 'language_mismatch' })]);
  });
});

describe('with answers in every language off', () => {
  it('a visitor who reads Turkish still gets the published Turkish words', async () => {
    const turkish = { ...german('ai_trigger', 'trg-1', 'message', PERSIAN, 'Merhaba! Sipariş numaranızı yazın.'), language: 'tr' };
    const t = await turn('Merhaba, siparişim hakkında bir sorum var', { ai_agent_message_triggers: [trigger(PERSIAN)], workspace_content_translations: [turkish] }, { multilingual: false, ui: 'tr' });
    expect(t.sent).toEqual(['Merhaba! Sipariş numaranızı yazın.']);
  });

  it('a turn without an automation asks for no translation', async () => {
    expect((await turn('Merhaba, siparişim hakkında bir sorum var', {}, { multilingual: false, ui: 'tr' })).readsOfTranslations).toBe(0);
    // One that says nothing is no reason either.
    const routed = { ...trigger(''), action_type: 'handoff', action_json: {} };
    expect((await turn('Merhaba, siparişim hakkında bir sorum var', { ai_agent_message_triggers: [routed] }, { multilingual: false, ui: 'tr' })).readsOfTranslations).toBe(0);
  });
});
