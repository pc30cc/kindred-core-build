/**
 * The AI section's pages: a list or a setting that could not be read is said
 * and read again on request, never drawn as an empty one, as zeros or as the
 * defaults; and an action the server refused says so. Also what the pages read
 * and send: run topics, a cancelled reason, the days of a filter, topic
 * keywords and a minimum confidence as they are typed.
 */
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy, useToast: () => ({ toast: toastSpy }) }));
vi.mock('@/components/ui/use-toast', () => ({ toast: toastSpy, useToast: () => ({ toast: toastSpy }) }));

const WS = { id: 'ws-1', slug: 'acme', name: 'Shop' };
vi.mock('@/hooks/useWorkspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useWorkspace')>()),
  useActiveWorkspace: () => ({ workspace: WS }),
  useCurrentWorkspace: () => WS,
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/useWorkspaceRole', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useWorkspaceRole')>()),
  useWorkspaceRole: () => ({ data: 'owner' }),
}));

/** Every call of the client is refused unless a test says otherwise. */
const api = vi.hoisted(() => {
  const answers: Record<string, (...args: unknown[]) => unknown> = {};
  const calls: string[] = [];
  const sent: Array<{ name: string; args: unknown[] }> = [];
  const refusal = { code: 'request_failed_500' };
  const client = new Proxy({} as Record<string, unknown>, {
    get: (_target, name: string) => async (...args: unknown[]) => {
      calls.push(name);
      sent.push({ name, args });
      if (answers[name]) return answers[name](...args);
      throw Object.assign(new Error(refusal.code), { code: refusal.code });
    },
  });
  return { answers, calls, sent, refusal, client };
});
vi.mock('@/lib/ai-agent-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai-agent-api')>()),
  aiAgentApi: api.client,
}));

const page = async (name: string) => (await import(`../../pages/app/ai-agent/${name}.tsx`)).default as () => ReactElement;
async function open(name: string) {
  const Page = await page(name);
  localStorage.setItem('app-locale', 'en');
  localStorage.setItem('app-locale-choice', 'en');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider><MemoryRouter><Page /></MemoryRouter></I18nProvider>
    </QueryClientProvider>,
  );
}

const A = en.aiAgent;
const LOAD_FAILED = 'This could not be loaded.';
const TIMES = { created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T10:00:00Z' };
const CASE = {
  id: 'case-1', name: 'Shipping', input_message: 'How much?', locale: 'en', page_context: null, expected_behavior: 'answer',
  expected_source_type: null, expected_contains: [], expected_not_contains: [], min_confidence: null, enabled: true, ...TIMES,
};
const SUGGESTION = {
  id: 's-1', name: 'Shipping', input_message: 'How much?', expected_behavior: 'answer', expected_source_type: null, source_type: 'manual',
  status: 'pending', reason: null, metadata: {}, expected_contains: [], expected_not_contains: [], ...TIMES,
};
const TOOL = { id: 't-1', name: 'notify', tool_type: 'webhook', risk_level: 'low', enabled: false, description: null };
const SERVER = { id: 'srv-1', name: 'My MCP', server_type: 'mcp', status: 'disabled', auth_type: 'none', endpoint_url: 'https://mcp.example.com' };

beforeEach(() => {
  toastSpy.mockClear();
  for (const k of Object.keys(api.answers)) delete api.answers[k];
  api.calls.length = 0;
  api.sent.length = 0;
  api.refusal.code = 'request_failed_500';
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.spyOn(window, 'prompt').mockReturnValue('');
});

describe('a read that failed', () => {
  // [page, what it must not say, the read that is tried again]
  it.each<[string, string, string]>([
    ['ActivityPage', A.activity.empty, 'getRunsPaged'],
    ['BehaviorPage', '-', 'getSettings'],
    ['OverviewPage', '-', 'getOverview'],
    ['SourceHealthPage', A.adv.sourceHealth.empty, 'getSourceHealth'],
    ['SuggestedTestsPage', A.adv.suggested.emptyBefore, 'listSuggestedTestCases'],
    ['TestCasesPage', A.adv.testCases.empty.split('{{')[0], 'listTestCases'],
    ['RegressionRunsPage', A.adv.regression.schedule.none, 'listRegressionSchedules'],
    ['KnowledgePage', A.knowledge.empty.split('{{')[0], 'knowledgeCustomerSummary'],
    ['AnalyticsPage', A.analytics.title, 'getAnalytics'],
    ['IntegrationsPage', A.integrations.mcp.empty, 'listTools'],
    ['OperatorAssistPage', A.operatorAssist.settingsTitle, 'getSettings'],
  ])('%s says so and reads it again', async (name, notSaid, read) => {
    await open(name);
    await waitFor(() => expect(screen.getAllByText(LOAD_FAILED).length).toBeGreaterThan(0));
    expect(document.body.textContent).not.toContain(notSaid);
    const before = api.calls.filter((c) => c === read).length;
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: en.common.retry })[0]); });
    await waitFor(() => expect(api.calls.filter((c) => c === read).length).toBeGreaterThan(before));
  });

  it('the regression history that could not be read is not an empty one', async () => {
    api.answers.listRegressionSchedules = () => ({ items: [] });
    await open('RegressionRunsPage');
    expect(await screen.findByText(A.adv.regression.schedule.none)).toBeInTheDocument();
    expect(await screen.findByText(LOAD_FAILED)).toBeInTheDocument();
    expect(screen.queryByText(A.adv.regression.history.empty)).toBeNull();
  });
});

describe('a run the assistant could not answer', () => {
  it('ActivityPage says when the AI credit was used up', async () => {
    const run = { status: 'handoff', run_type: 'handoff', created_at: TIMES.created_at };
    api.answers.getRunsPaged = () => ({
      runs: [
        { ...run, id: 'r1', input_text: 'How much is it?', skip_reason: 'no_credits' },
        { ...run, id: 'r2', input_text: 'A person please', skip_reason: 'human_request' },
      ],
      total: 2, totalPages: 1, page: 1, pageSize: 20,
    });
    await open('ActivityPage');
    const row = (await screen.findByText('How much is it?')).parentElement;
    expect(row?.textContent).toContain('The AI credit was used up');
    expect(screen.getByText('A person please').parentElement?.textContent).not.toContain('credit');
  });
});

describe('an action the server refused', () => {
  const refused = (title: string) => waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title, variant: 'destructive' })));
  const click = async (name: string | RegExp) => { fireEvent.click(await screen.findByRole('button', { name })); };

  it.each<[string, string]>([
    [A.adv.testCases.actions.run, 'The test was not run'],
    [A.adv.testCases.actions.delete, 'The test case was not deleted'],
    [A.adv.testCases.seed, 'The recommended tests were not added'],
  ])('test cases: %s', async (button, title) => {
    api.answers.listTestCases = () => ({ items: [CASE] });
    await open('TestCasesPage');
    await screen.findByText('Shipping');
    api.refusal.code = 'test_rate_limited';
    await click(button);
    await refused(title);
    expect(toastSpy.mock.calls.at(-1)?.[0].description).toBe(A.adv.testCases.errors.rate_limited);
  });

  it.each<[string, string]>([
    [A.adv.suggested.actions.reject, 'The suggestion was not rejected'],
    [A.adv.suggested.actions.delete, 'The suggestion was not deleted'],
  ])('suggested tests: %s', async (button, title) => {
    api.answers.listSuggestedTestCases = () => ({ items: [SUGGESTION], counts: null });
    await open('SuggestedTestsPage');
    await click(button);
    await refused(title);
  });

  it('regression runs: creating the schedule', async () => {
    api.answers.listRegressionSchedules = () => ({ items: [] });
    await open('RegressionRunsPage');
    await click(A.adv.regression.schedule.create);
    await refused(A.adv.regression.toast.saveFailed);
  });

  describe('tools and servers', () => {
    const tools = (over = {}) => {
      api.answers.listTools = () => ({ items: [TOOL], defaultInternalTools: [], ...over });
      api.answers.listToolServers = () => ({ items: [SERVER] });
    };

    it.each<[string, string, string]>([
      ['a server', 'https://mcp.example.com', A.integrations.form.namePlaceholder],
      ['a webhook', 'https://hooks.example.com/...', 'notify_slack'],
    ])('%s that was not added stays in its form, and leaves it once added', async (_what, urlHint, nameHint) => {
      tools();
      await open('IntegrationsPage');
      await screen.findByText('My MCP');
      const name = screen.getByPlaceholderText(nameHint);
      const url = screen.getByPlaceholderText(urlHint);
      fireEvent.change(name, { target: { value: 'mine' } });
      fireEvent.change(url, { target: { value: 'https://a.example' } });
      const add = screen.getAllByRole('button', { name: A.integrations.form.add })[urlHint.includes('hooks') ? 1 : 0];
      fireEvent.click(add);
      await refused(A.integrations.toast.failed);
      expect(name).toHaveValue('mine');
      expect(url).toHaveValue('https://a.example');
      api.answers.createTool = api.answers.createToolServer = () => ({ item: {} });
      await waitFor(() => expect(add).toBeEnabled());
      fireEvent.click(add);
      await waitFor(() => expect(name).toHaveValue(''));
    });

    it.each([['tool', 'notify'], ['server', 'My MCP']] as const)('removing a %s', async (kind, name) => {
      tools();
      await open('IntegrationsPage');
      await click(A.integrations[kind].remove.replace('{{name}}', name));
      await refused(A.integrations.toast.failed);
    });

    it('a server is added without a key, and a test that failed says what to do', async () => {
      tools();
      api.answers.createToolServer = () => ({ item: {} });
      api.answers.testToolServer = () => ({
        ok: false, runtimeExecutionEnabled: false, message: '',
        validations: [{ key: 'name', ok: true }, { key: 'endpoint_url', ok: true }, { key: 'auth_config', ok: false }],
      });
      await open('IntegrationsPage');
      await screen.findByText('My MCP');
      expect(screen.getAllByRole('combobox')).toHaveLength(1); // the webhook's risk; no choice of a key nobody can give
      fireEvent.change(screen.getByPlaceholderText(A.integrations.form.namePlaceholder), { target: { value: 'mine' } });
      fireEvent.change(screen.getByPlaceholderText('https://mcp.example.com'), { target: { value: 'https://a.example' } });
      fireEvent.click(screen.getAllByRole('button', { name: A.integrations.form.add })[0]);
      await waitFor(() => expect(api.sent.find((c) => c.name === 'createToolServer')?.args[0]).toMatchObject({ auth_type: 'none' }));
      await click(A.integrations.server.test.replace('{{name}}', 'My MCP'));
      await refused(A.integrations.server.testFailed);
      expect(toastSpy.mock.calls.at(-1)?.[0].description).toBe(A.integrations.check.auth_config);
    });

    it('the default tools: how many were added and how many were not', async () => {
      const tool = (name: string) => ({ name, description: name, risk_level: 'low' });
      tools({ defaultInternalTools: [tool('a'), tool('b'), tool('c')] });
      api.answers.createTool = (input) => {
        if ((input as { name: string }).name === 'b') throw new Error('network_error');
        return { item: {} };
      };
      await open('IntegrationsPage');
      await screen.findByText('My MCP');
      await click(A.integrations.internal.addDefaults);
      await refused('Added 2 internal tools; 1 could not be added');
      expect(toastSpy.mock.calls.at(-1)?.[0].description).toBe(A.integrations.error.network_error);
    });
  });
});

describe('two clicks at once', () => {
  const twice = async (name: string, all = false) => {
    const button = all ? (await screen.findAllByRole('button', { name })).at(-1)! : await screen.findByRole('button', { name });
    await waitFor(() => expect(button).toBeEnabled());
    await act(async () => { button.click(); button.click(); await new Promise((done) => setTimeout(done, 20)); });
  };
  const sent = (name: string) => api.calls.filter((c) => c === name).length;

  it('the ready tools are added once', async () => {
    api.answers.listTools = () => ({ items: [], defaultInternalTools: ['a', 'b'].map((name) => ({ name, description: name, risk_level: 'low' })) });
    api.answers.listToolServers = () => ({ items: [] });
    api.answers.createTool = async (input) => {
      await new Promise((done) => setTimeout(done, 1));
      return (input as { name: string }).name === 'b' ? { item: {}, existed: true } : { item: {} };
    };
    await open('IntegrationsPage');
    await twice(A.integrations.internal.addDefaults);
    await waitFor(() => expect(toastSpy).toHaveBeenCalled());
    expect(sent('createTool')).toBe(2);
    // One was there already, so one was added.
    expect(toastSpy.mock.calls[0][0].title).toBe(A.integrations.internal.seeded.replace('{{count}}', '1'));
  });

  it('the default routing rules are added once', async () => {
    api.answers.listRouting = () => ({ items: [] });
    api.answers.createRouting = () => ({ item: {} });
    await open('RoutingPage');
    await twice(A.routing.empty.addDefaults);
    await waitFor(() => expect(toastSpy).toHaveBeenCalled());
    const names = api.sent.filter((c) => c.name === 'createRouting').map((c) => (c.args[0] as { name: string }).name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
  });

  it('a test case is saved once', async () => {
    api.answers.listTestCases = () => ({ items: [CASE] });
    api.answers.updateTestCase = () => ({ item: CASE });
    await open('TestCasesPage');
    fireEvent.click(await screen.findByRole('button', { name: A.adv.testCases.actions.edit }));
    await twice(A.adv.testCases.form.save);
    expect(sent('updateTestCase')).toBe(1);
  });
});

describe('suggested tests: the totals', () => {
  it("are the workspace's, whichever tab is open", async () => {
    api.answers.listSuggestedTestCases = () => ({ items: [SUGGESTION], counts: { pending: 1, converted: 4, rejected: 7 } });
    await open('SuggestedTestsPage');
    expect(await screen.findByText('Pending 1 · Converted 4 · Rejected 7')).toBeInTheDocument();
  });

  it('are left out when they could not be counted', async () => {
    api.answers.listSuggestedTestCases = () => ({ items: [SUGGESTION], counts: null });
    await open('SuggestedTestsPage');
    await screen.findByText('Shipping');
    expect(document.body.textContent).not.toMatch(/Converted \d/);
  });
});

describe('what a page reads and sends', () => {
  const zone = process.env.TZ;
  afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

  it('the analytics count the topics the runs were given', async () => {
    const run = (...names: string[]) => ({
      id: names.join(), status: 'success', run_type: 'auto_reply', created_at: TIMES.created_at,
      metadata: { topics: { detectedTopics: names.map((name) => ({ slug: name.toLowerCase(), name })), topTopic: null, language: 'en' } },
    });
    Object.assign(api.answers, {
      getAnalytics: () => ({ total: 2, replies: 2, handoffs: 0, no_answer: 0 }),
      getRuns: () => ({ runs: [run('Billing', 'Refund'), run('Billing')] }),
      getOverview: () => ({ counts: {} }),
    });
    await open('AnalyticsPage');
    expect((await screen.findByText('Billing')).parentElement!.textContent).toBe('Billing2');
    expect(screen.getByText('Refund').parentElement!.textContent).toBe('Refund1');
  });

  it("a topic's keywords are set apart by the Persian comma too", async () => {
    api.answers.listTopics = () => ({ items: [] });
    api.answers.createTopic = () => ({ item: {} });
    await open('TopicsPage');
    fireEvent.click((await screen.findAllByRole('button', { name: A.topics.addTopic }))[0]);
    fireEvent.change(await screen.findByPlaceholderText(A.topics.dialog.namePlaceholder), { target: { value: 'قیمت' } });
    fireEvent.change(screen.getByPlaceholderText(A.topics.dialog.keywordsPlaceholder), { target: { value: 'قیمت، هزینه؛ price' } });
    fireEvent.click(screen.getByRole('button', { name: A.topics.dialog.createTopic }));
    await waitFor(() => expect(api.sent.find((c) => c.name === 'createTopic')?.args[0]).toMatchObject({ keywords: ['قیمت', 'هزینه', 'price'] }));
  });

  it.each<[string, string, string, string, string, () => void]>([
    ['TestCasesPage', A.adv.testCases.actions.edit, 'tc-min-confidence', A.adv.testCases.form.save, 'updateTestCase',
      () => { api.answers.listTestCases = () => ({ items: [CASE] }); }],
    ['SuggestedTestsPage', A.adv.suggested.actions.accept, 'suggested-min-confidence', A.adv.suggested.dialog.save, 'acceptSuggestedTestCase',
      () => { api.answers.listSuggestedTestCases = () => ({ items: [SUGGESTION], counts: null }); }],
  ])('%s: a minimum confidence is kept as typed in any digits, and never dropped', async (name, edit, field, save, call, answer) => {
    answer();
    await open(name);
    fireEvent.click(await screen.findByRole('button', { name: edit }));
    const type = (value: string) => {
      fireEvent.change(document.getElementById(field)!, { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: save }));
    };
    await waitFor(() => expect(document.getElementById(field)).not.toBeNull());
    type('60');
    expect(toastSpy).toHaveBeenLastCalledWith(expect.objectContaining({ title: A.routing.toast.invalidConfidence, variant: 'destructive' }));
    expect(api.calls).not.toContain(call);
    type('۰٫۶');
    await waitFor(() => expect(JSON.stringify(api.sent.find((c) => c.name === call)?.args)).toContain('"min_confidence":0.6'));
  });

  it('Cancel in the reason prompt rejects nothing', async () => {
    api.answers.listSuggestedTestCases = () => ({ items: [SUGGESTION], counts: null });
    api.answers.rejectSuggestedTestCase = () => ({ item: SUGGESTION });
    await open('SuggestedTestsPage');
    const reject = await screen.findByRole('button', { name: A.adv.suggested.actions.reject });
    vi.mocked(window.prompt).mockReturnValueOnce(null);
    await act(async () => { fireEvent.click(reject); await new Promise((done) => setTimeout(done, 20)); });
    expect(api.calls).not.toContain('rejectSuggestedTestCase');
    fireEvent.click(reject);
    await waitFor(() => expect(api.calls).toContain('rejectSuggestedTestCase'));
  });

  it('the regression history starts with the first day here, as it ends with the last', async () => {
    process.env.TZ = 'Asia/Tehran';
    api.answers.listRegressionSchedules = () => ({ items: [] });
    api.answers.listRegressionBatches = () => ({ items: [] });
    await open('RegressionRunsPage');
    await screen.findByText(A.adv.regression.schedule.none);
    for (const id of ['from', 'to']) fireEvent.change(document.getElementById(`regression-filter-${id}`)!, { target: { value: '2026-12-20' } });
    await waitFor(() => expect(api.sent.filter((c) => c.name === 'listRegressionBatches').at(-1)!.args[1]).toMatchObject({
      dateFrom: '2026-12-19T20:30:00.000Z', dateTo: '2026-12-20T20:29:59.000Z',
    }));
  });
});
