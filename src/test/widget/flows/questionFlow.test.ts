/**
 * A suggested question of the AI's Q&A that carries a guided flow (`flow_id`,
 * migration 450c; docs/visitor-widget/P3B.md §12), with the SHIPPED runtime.js
 * and the real templates: pressed, it starts the flow as a quick topic does.
 * Where that flow cannot start (paused, deleted, not in the plan) it is an
 * ordinary question, and is sent.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLOW_WORDS } from '../../../../shared/widgetFlowWords';
import { boot, click, flush, resetWindow, type Dict } from '../coreFeaturesHarness';
import { CONVERSATION, FLOW, FlowServer, OTHER } from './flowServer';

beforeEach(() => { resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

const RETURNS = 'چطور سفارشم را پس بدهم؟';
const SHIPPING = 'ارسال چند روز طول می‌کشد؟';
const INTRO = {
  id: 'intro', role: 'assistant', sender_type: 'ai', text: 'سلام، چه کمکی از من برمی‌آید؟', time: new Date().toISOString(), metadata: { source: 'ai_agent_intro' },
};
const settle = async (shadow: ShadowRoot) => {
  await flush(12);
  shadow.querySelectorAll('link[data-gs-flows]').forEach((l) => l.dispatchEvent(new Event('load')));
  await flush(20);
};

describe.each(['default', 't1', 't2'] as const)('in %s', (renderer) => {
  async function chat(flows: Dict | undefined) {
    const server = new FlowServer();
    const h = boot({
      renderer, chat: 'real', open: true, hint: { tab: 'chat', conversationId: CONVERSATION },
      config: { ...(flows ? { flows: { words: FLOW_WORDS.fa, styleUrl: null, ...flows } } : {}) },
      conversations: [{ id: CONVERSATION, hasVisitorMessage: false }],
      api: (u, init) => {
        if (u.includes('/qna-suggestions')) return { body: { questions: [{ id: 'q1', question: RETURNS, flow_id: FLOW }, { id: 'q2', question: SHIPPING }] } };
        return server.answer(u, init) ?? (u.includes('/history') ? { body: { conversation_id: CONVERSATION, messages: [INTRO] } } : undefined);
      },
    });
    await flush(30);
    h.runtime.__test.setConnectionState('online');
    await flush(10);
    const press = async (question: string) => { click(h.q(`[data-qna-question="${question}"]`)!); await settle(h.shadow); };
    const sent = () => h.posts.filter((p) => p.url.endsWith('/message')).map((p) => p.body.message);
    return { h, server, press, sent };
  }

  it('it starts the flow and is not sent; the questions wait behind it', async () => {
    const { h, server, press, sent } = await chat({ ids: [FLOW] });
    await press(RETURNS);
    expect(server.starts).toEqual([{ workspace_id: 'ws-test', flow_id: FLOW, start_id: expect.any(String), locale: 'fa' }]);
    expect(h.q('[data-gs-flow] .gs-flow')).not.toBeNull();
    expect(h.q('[data-qna]')!.closest('.gs-flow-on')).not.toBeNull();
    expect(sent()).toEqual([]);
  });

  it('a question without one is sent, and so is one whose flow cannot start: another flow is live, or none', async () => {
    for (const [flows, question] of [[{ ids: [FLOW] }, SHIPPING], [{ ids: [OTHER] }, RETURNS], [undefined, RETURNS]] as const) {
      resetWindow();
      const { server, press, sent } = await chat(flows as Dict | undefined);
      await press(question);
      expect(server.starts).toEqual([]);
      expect(sent()).toEqual([question]);
    }
  });
});
