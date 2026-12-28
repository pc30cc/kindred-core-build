/** What starts a flow (a topic, a contact card, a smart action), and what a visitor chose in it, for the operator. */
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { widgetFlowsEn as W } from '@/i18n/widgetFlows';
import en from '@/i18n/locales/en';
import { TemplateOptionsFields } from '@/components/app/widget/TemplateOptionsFields';
import { HomeCardsEditor } from '@/components/app/widget/HomeCardsEditor';
import { SmartRuleEditor } from '@/components/app/widget/smart/SmartRuleEditor';
import { FlowRunsCard, FlowSummaryRow } from '@/features/widgetFlows/FlowRuns';
import type { FlowOffer } from '@/features/widgetFlows/flowOffer';
import { createEmptySmartRule } from '@/lib/widget/smartRules';
import type { FlowRunView } from '@/lib/widget-flows-api';
import type { ChatTemplateOptions } from '../../../../shared/chatTemplateCatalog';
import type { PanelHomeCard } from '../../../../shared/widgetHomeCards';
import { W1, WS, sent, server, show, fakeServer } from './harness';

vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/shop${path}`, useCurrentWorkspace: () => ({ id: WS, slug: 'shop' }), useActiveWorkspace: () => ({ workspace: { id: WS, slug: 'shop' } }) }));

fakeServer();
const W2 = '22222222-2222-4222-8222-222222222222';
const offer = (patch: Partial<FlowOffer> = {}): FlowOffer => ({ planned: true, flows: [{ id: W2, name: 'Support', status: 'draft' }, { id: W1, name: 'Returns', status: 'live' }], ...patch });
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
async function options(trigger: Element) {
  fireEvent.keyDown(trigger, { key: 'Enter' });
  await waitFor(() => expect(q('[role="listbox"]')).not.toBeNull());
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}
async function choose(trigger: Element, name: string) {
  const found = (await options(trigger)).find((o) => o.textContent === name)!;
  await act(async () => { fireEvent.keyDown(found, { key: 'Enter' }); });
  await waitFor(() => expect(q('[role="listbox"]')).toBeNull());
}
const offered = async (trigger: Element) => {
  const names = (await options(trigger)).map((o) => o.textContent);
  fireEvent.keyDown(q('[role="listbox"]')!, { key: 'Escape' });
  await waitFor(() => expect(q('[role="listbox"]')).toBeNull());
  return names;
};
const flowSelect = () => within(q('[data-flow-select]')!).getByRole('combobox');

describe('a quick topic', () => {
  const STARTS = en.widgetCatalog.options.topicActions.flow;
  const latest = { options: {} as ChatTemplateOptions };
  function Topics({ flows, topic }: { flows?: FlowOffer; topic?: object }) {
    const [value, setValue] = useState<ChatTemplateOptions>({ topics: [{ label: 'Return an item', icon: 'return', ...topic }] });
    latest.options = value;
    return <TemplateOptionsFields templateId="t2" value={value} plan={{ quickTopics: true, booking: true, queuePlace: true, flows: !!flows?.planned }} onChange={setValue} idPrefix="x" flows={flows} />;
  }
  const action = () => screen.getByRole('combobox', { name: 'What topic 1 does' });

  it('starts a live flow the moment it is chosen, and another one when picked', async () => {
    show(<Topics flows={offer()} />);
    await choose(action(), STARTS);
    expect(latest.options.topics![0]).toEqual({ label: 'Return an item', icon: 'return', kind: 'link', flowId: W1 });
    expect(q('[data-flow-select]')!.textContent).not.toContain('not live');
    await choose(flowSelect(), 'Support (not published)');
    expect(latest.options.topics![0].flowId).toBe(W2);
    expect(q('[data-flow-select]')!.textContent).toContain('This flow is not live, so the button reads');
  });

  it('is not offered without a flow, without the plan, or for the platform’s defaults; what is stored stays readable', async () => {
    for (const flows of [undefined, offer({ flows: [] }), offer({ planned: false })]) {
      const view = show(<Topics flows={flows} />);
      expect(await offered(action())).not.toContain(STARTS);
      view.unmount();
    }
    show(<Topics flows={offer({ planned: false })} topic={{ kind: 'link', flowId: W1 }} />);
    expect(flowSelect().textContent).toContain('Returns');
    expect((flowSelect() as HTMLButtonElement).disabled).toBe(true);
    expect(q('[data-option-plan-locked]')).not.toBeNull();
  });
});

describe('a contact card', () => {
  const latest = { cards: [] as PanelHomeCard[] };
  const Cards = ({ flows, flow }: { flows?: FlowOffer; flow?: string }) => {
    const [cards, setCards] = useState<PanelHomeCard[]>([{ id: 'c1', type: 'contact', title: { en: 'Help' }, ...(flow ? { flow_id: flow } : {}) }]);
    latest.cards = cards;
    return <HomeCardsEditor workspaceId={WS} cards={cards} saved={cards} allowed locales={['en']} articles={[]} articlesFailed={false} kbEnabled chatEnabled flows={flows} onChange={setCards} />;
  };
  it('starts a flow, or a conversation as before', async () => {
    show(<Cards flows={offer()} />);
    expect(flowSelect().textContent).toBe(W.select.none);
    await choose(flowSelect(), 'Returns');
    expect(latest.cards[0]).toMatchObject({ flow_id: W1 });
    await choose(flowSelect(), W.select.none);
    expect(latest.cards[0]).not.toHaveProperty('flow_id');
  });
  it('names a deleted flow, and lets one go without the plan', async () => {
    const view = show(<Cards flows={offer({ flows: [] })} flow={W1} />);
    expect(flowSelect().textContent).toBe(W.select.gone);
    view.unmount();
    show(<Cards flows={offer({ planned: false })} flow={W1} />);
    expect(q('[data-flow-select]')!.textContent).toContain(W.select.locked);
    await choose(flowSelect(), W.select.none);
    expect(latest.cards[0]).not.toHaveProperty('flow_id');
    // And it is not offered again.
    expect(q('[data-flow-select]')).toBeNull();
  });
});

describe('a smart action', () => {
  const latest = { rule: createEmptySmartRule('en', null) };
  function Rule({ flows }: { flows?: FlowOffer }) {
    const [value, setValue] = useState(createEmptySmartRule('en', null));
    latest.rule = value;
    return <SmartRuleEditor value={value} locales={['en']} localeLabels={{ en: 'English' }} flows={flows} onChange={setValue} onCancel={() => undefined} onSave={() => undefined} />;
  }
  const message = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: new RegExp(en.widgetPage.smart.steps.message) })); });
  const action = () => screen.getAllByRole('combobox').find((el) => el.textContent === en.widgetPage.smart.message.actions[latest.rule.presentation_config.action])!;

  it('starts a flow; not offered while there is none', async () => {
    const view = show(<Rule flows={offer({ flows: [] })} />);
    await message();
    expect(await offered(action())).not.toContain(en.widgetPage.smart.message.actions.start_flow);
    view.unmount();
    show(<Rule flows={offer()} />);
    await message();
    await choose(action(), en.widgetPage.smart.message.actions.start_flow);
    expect(latest.rule.presentation_config).toMatchObject({ action: 'start_flow', flow_id: W1 });
    await choose(flowSelect(), 'Support (not published)');
    expect(latest.rule.presentation_config.flow_id).toBe(W2);
  });
});

describe('what a visitor chose', () => {
  const C = '77777777-7777-4777-8777-777777777777';
  const run = (patch: Partial<FlowRunView> = {}): FlowRunView => ({
    id: 'r1', conversation_id: C, flow_name: 'Returns', revision: 1, status: 'active', outcome: null, updated_at: '2026-12-26T10:00:00.000Z',
    lines: [{ step: 'hello1', question: 'What is wrong?', answer: 'Wrong size' }], ...patch,
  });

  it('stands in the thread as one card: the row’s own words until the choices are read', async () => {
    server.runs = [run({ status: 'ended', outcome: 'human' }), run({ id: 'r2' })];
    show(<FlowSummaryRow workspaceId={WS} conversationId={C} runId="r1" body={'Chosen so far\nWrong size'} at="2026-12-26T10:00:00.000Z" />);
    expect(q('[data-flow-summary="r1"]')!.textContent).toContain('Chosen so far');
    await waitFor(() => expect(within(q('[data-flow-summary]')!).getByText('Wrong size').tagName).toBe('DD'));
    expect(q('[data-flow-summary]')!.textContent).toContain(W.runs.outcomes.human);
    expect(q('[data-flow-summary]')!.textContent).toContain('Returns');
    expect(sent('GET', '/runs')[0].url).toContain(`conversation_id=${C}`);
  });

  it('is beside the conversation, read again as the visitor goes on, and on the contact', async () => {
    server.runs = [run()];
    const view = show(<FlowRunsCard workspaceId={WS} conversationId={C} refreshToken="m1" />);
    await waitFor(() => expect(q('[data-flow-run="r1"]')!.textContent).toContain(W.runs.active));
    server.runs = [run({ status: 'ended', outcome: 'finished', lines: [...run().lines, { step: 'x', question: 'And now?', answer: 'Nothing' }] })];
    view.again(<FlowRunsCard workspaceId={WS} conversationId={C} refreshToken="m2" />);
    await waitFor(() => expect(q('[data-flow-run="r1"]')!.textContent).toContain('Nothing'));
    expect(q('[data-flow-run="r1"]')!.textContent).toContain(W.runs.outcomes.finished);
    server.runs = [run({ status: 'ended', outcome: 'ticket' })];
    view.again(<FlowRunsCard workspaceId={WS} conversationId={C} refreshToken="m3" />);
    await waitFor(() => expect(q('[data-flow-run="r1"]')!.textContent).toContain(W.runs.outcomes.ticket));
    view.unmount();
    show(<FlowRunsCard workspaceId={WS} contactId="c9" />);
    await waitFor(() => expect(sent('GET', 'contact_id=c9')).toHaveLength(1));
  });

  it('shows nothing where there is nothing or it is not theirs to read, and says when it failed', async () => {
    for (const refuse of [null, { match: /runs/, status: 403, body: { error: 'forbidden' } }, { match: /runs/, status: 409, body: { error: 'flows_migration_required' } }]) {
      server.refuse = refuse;
      const seen = sent('GET', '/runs').length;
      const view = show(<FlowRunsCard workspaceId={WS} conversationId={C} />);
      await waitFor(() => expect(sent('GET', '/runs')).toHaveLength(seen + 1));
      await act(async () => { await Promise.resolve(); });
      expect(q('[data-flow-runs]')).toBeNull();
      view.unmount();
    }
    server.refuse = { match: /runs/, status: 400, body: { error: 'nope' } };
    server.runs = [run()];
    show(<FlowRunsCard workspaceId={WS} conversationId={C} />);
    await waitFor(() => expect(screen.getByText(W.runs.loadFailed)).toBeTruthy());
    await act(async () => { fireEvent.click(within(screen.getByRole('alert')).getByRole('button')); });
    await waitFor(() => expect(q('[data-flow-run="r1"]')).not.toBeNull());
  });
});
