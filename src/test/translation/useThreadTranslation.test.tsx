/**
 * The visitor's messages in the reader's language, as the open thread asks
 * for them: only where translation is on, the newest twenty, each once, never
 * in a hidden tab, never again by itself after a failure; and what the server
 * stored is read without asking.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fakeTranslationServer, held, refusal, settingsOf, viewOf } from './fakeTranslationServer';
import type { TranslatableMessage } from '@/hooks/useInboundTranslations';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined }));
const { useThreadTranslation } = await import('@/hooks/useThreadTranslation');

const server = fakeTranslationServer();
const asked = () => server.of('POST /messages').map((call) => call.body.message_ids as string[]);
const visitorSaid = (id: string, over: Partial<TranslatableMessage> = {}): TranslatableMessage =>
  ({ id, body: `Nachricht ${id}`, sender_type: 'contact', metadata: {}, ...over });
type Plan = Parameters<typeof useThreadTranslation>[0]['plan'];
const planOf = (status: Plan['status'], feature = false, module = feature): Plan =>
  ({ status, feature: (key) => feature && key === 'ai_message_translation', module: (key) => module && key === 'ai_assistant' });
const plan = planOf('ready', true);

interface Props {
  id?: string | null; messages: TranslatableMessage[] | undefined; plan?: Plan; translated?: boolean | null;
  /** Null: its row is not in yet. */
  row?: { metadata: object } | null;
}
let client: QueryClient;
function open(initialProps: Props) {
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(({ id = 'c-1', messages, translated, row = { metadata: {} }, plan: of = plan }: Props) => useThreadTranslation({
    workspaceId: 'ws-1', conversationId: id, conversation: row, messages, translated, draftKey: `inbox:me:ws-1:${id}`, draftText: '', plan: of,
  }), { wrapper, initialProps });
}
const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
function hideTab(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

beforeEach(() => {
  server.reset();
  server.settings['c-1'] = settingsOf();
  server.settings['c-2'] = settingsOf();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('fetch', server.fetch);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  hideTab(false);
});

it('nothing is asked for while translation is off', async () => {
  server.settings['c-1'] = settingsOf({ enabled: false });
  const { result } = open({ messages: [visitorSaid('a')] });
  await waitFor(() => expect(result.current.settingsState).toBe('ready'));
  await settle();
  expect(asked()).toEqual([]);
  expect(result.current.inboundOf(visitorSaid('a'))).toMatchObject({ state: 'none', canTranslate: false });
});

it('the newest twenty visitor messages are translated by themselves, once; an older one by hand', async () => {
  const messages = Array.from({ length: 23 }, (_, i) => visitorSaid(`m${i}`));
  const { result, rerender } = open({ messages });
  await waitFor(() => expect(result.current.inboundOf(messages[22]).state).toBe('ready'));
  expect(asked()).toEqual([messages.slice(3).map((m) => m.id)]);
  // Read again, drawn again: nothing more is asked.
  rerender({ messages: [...messages] });
  await settle();
  expect(asked()).toHaveLength(1);

  expect(result.current.inboundOf(messages[0])).toMatchObject({ state: 'none', canTranslate: true });
  act(() => result.current.inboundOf(messages[0]).translate());
  await waitFor(() => expect(result.current.inboundOf(messages[0]).view?.text).toBe('[tr] m0'));
  expect(asked()[1]).toEqual(['m0']);
});

it('only what the visitor wrote is asked for, and only what can be translated', async () => {
  const messages = [
    visitorSaid('agent', { sender_type: 'agent' }), visitorSaid('ai', { sender_type: 'ai' }), visitorSaid('system', { sender_type: 'system' }),
    visitorSaid('empty', { body: '  ' }), visitorSaid('erased', { body: '[deleted by user request]' }), visitorSaid('long', { body: 'x'.repeat(4001) }),
    visitorSaid('stored', { translation: viewOf({ text: 'zaten' }) }), visitorSaid('yes'),
  ];
  const { result } = open({ messages });
  await waitFor(() => expect(asked()).toEqual([['yes']]));
  await settle();
  expect(asked()).toHaveLength(1);
  expect(result.current.inboundOf(messages[6]).view?.text).toBe('zaten');
  for (const row of messages.slice(0, 6)) expect(result.current.inboundOf(row)).toMatchObject({ state: 'none', canTranslate: false });
});

it('a message that arrives is translated too', async () => {
  const { result, rerender } = open({ messages: [visitorSaid('a')] });
  await waitFor(() => expect(asked()).toEqual([['a']]));
  await settle();
  rerender({ messages: [visitorSaid('a'), visitorSaid('b')] });
  await waitFor(() => expect(result.current.inboundOf(visitorSaid('b')).state).toBe('ready'));
  expect(asked()).toEqual([['a'], ['b']]);
});

it('a hidden tab asks for nothing until it is looked at', async () => {
  hideTab(true);
  open({ messages: [visitorSaid('a')] });
  await settle(40);
  expect(asked()).toEqual([]);
  hideTab(false);
  await waitFor(() => expect(asked()).toEqual([['a']]));
});

describe('failures', () => {
  it('a failed message keeps its original and is tried again only by hand, as a new try', async () => {
    server.routes['POST /messages'] = () => ({ body: { results: [{ message_id: 'a', translation: viewOf({ status: 'failed', text: null, error: 'ai_unavailable' }) }], limited: false, stopped: null } });
    const { result, rerender } = open({ messages: [visitorSaid('a')] });
    await waitFor(() => expect(result.current.inboundOf(visitorSaid('a')).state).toBe('failed'));
    rerender({ messages: [visitorSaid('a')] });
    await settle();
    expect(asked()).toHaveLength(1);
    delete server.routes['POST /messages'];
    act(() => result.current.inboundOf(visitorSaid('a')).translate());
    await waitFor(() => expect(result.current.inboundOf(visitorSaid('a')).state).toBe('ready'));
    expect(server.of('POST /messages').map((c) => c.body.retry)).toEqual([undefined, true]);
  });

  it.each([
    ['the credit is used up', { body: { results: [], limited: false, stopped: 'ai_allowance_exhausted' } }, 'ai_allowance_exhausted'],
    ['the member’s limit is reached', { body: { results: [], limited: true, stopped: null } }, 'limited'],
    ['the request failed', refusal(503, 'translation_unavailable'), 'translation_unavailable'],
  ])('%s: nothing more is asked for, also of new messages, until the operator says so', async (_why, answer, stopped) => {
    server.routes['POST /messages'] = () => answer;
    const { result, rerender } = open({ messages: [visitorSaid('a')] });
    await waitFor(() => expect(result.current.stopped).toBe(stopped));
    rerender({ messages: [visitorSaid('a'), visitorSaid('b')] });
    await settle();
    expect(asked()).toEqual([['a']]);
    delete server.routes['POST /messages'];
    act(() => result.current.resume());
    await waitFor(() => expect(result.current.inboundOf(visitorSaid('b')).state).toBe('ready'));
    expect(asked()).toEqual([['a'], ['a', 'b']]);
    expect(result.current.stopped).toBeNull();
  });
});

it('one another worker has is asked for again every three seconds, forty times at most', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  server.routes['POST /messages'] = () => ({ body: { results: [{ message_id: 'a', translation: viewOf({ status: 'pending', text: null }) }], limited: false, stopped: null } });
  const { result } = open({ messages: [visitorSaid('a')] });
  await vi.waitFor(() => expect(asked()).toHaveLength(1));
  expect(result.current.inboundOf(visitorSaid('a')).state).toBe('pending');
  await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
  expect(asked()).toHaveLength(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
  expect(asked()).toHaveLength(41);
  expect(result.current.inboundOf(visitorSaid('a'))).toMatchObject({ state: 'none', canTranslate: true });
});

it('an answer for the thread left behind is not put in the one opened since', async () => {
  const first = held();
  server.routes['POST /messages'] = (call) => (call.body.conversation_id === 'c-1' ? first.answer
    : { body: { results: [{ message_id: 'b', translation: viewOf({ text: 'ikinci' }) }], limited: false, stopped: null } });
  const { result, rerender } = open({ messages: [visitorSaid('a')] });
  await waitFor(() => expect(asked()).toHaveLength(1));
  rerender({ id: 'c-2', messages: [visitorSaid('b')] });
  await waitFor(() => expect(result.current.inboundOf(visitorSaid('b')).view?.text).toBe('ikinci'));
  first.give({ body: { results: [{ message_id: 'a', translation: viewOf({ text: 'geç' }) }], limited: true, stopped: null } });
  await settle();
  expect(result.current.stopped).toBeNull();
  expect(result.current.inboundOf(visitorSaid('b')).view?.text).toBe('ikinci');
});

it('a message changed after it was translated is not shown with the old translation', async () => {
  const { result } = open({ messages: [visitorSaid('a')] });
  await waitFor(() => expect(result.current.inboundOf(visitorSaid('a')).state).toBe('ready'));
  expect(result.current.inboundOf(visitorSaid('a', { body: 'Etwas anderes' })).view).toBeNull();
});

it('a translation in another reading language is not this reader’s: it is asked for in theirs', async () => {
  const row = visitorSaid('a', { translation: viewOf({ target_language: 'fa', text: 'سلام' }) });
  const { result } = open({ messages: [row] });
  await waitFor(() => expect(result.current.inboundOf(row).view?.text).toBe('[tr] a'));
  expect(asked()).toEqual([['a']]);
});

it('stored translations stay readable without the plan, with nothing to click and nothing asked', async () => {
  const none = planOf('ready');
  const row = visitorSaid('a', { translation: viewOf({ text: 'eski' }) });
  const { result } = open({ messages: [row], plan: none });
  await settle();
  expect(result.current.inboundOf(row)).toMatchObject({ state: 'ready', canTranslate: false });
  expect(result.current.gate).toBe('off');
  expect(server.calls).toEqual([]);
});

it('a reply waits for the plan only in a conversation that is, or was, translated', async () => {
  const loading = planOf('loading');
  expect(open({ messages: [visitorSaid('a')], plan: loading }).result.current.gate).toBe('off');
  expect(open({ messages: [visitorSaid('a', { translation: viewOf() })], plan: loading }).result.current.gate).toBe('wait');
});

describe('a reply never goes unseen because something was slow or down', () => {
  const gate = (props: Partial<Props>) => open({ messages: [visitorSaid('a')], ...props }).result;
  const roleAnswers = (status: number) => vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => (
    /\/role$/.test(new URL(String(input), 'http://panel.test').pathname)
      ? new Response('{}', { status, headers: { 'content-type': 'application/json' } }) : server.fetch(input, init)));

  it.each(['loading', 'unavailable'] as const)('the plan is %s: the thread says it is translated, and the server is asked', async (status) => {
    // On, and nothing in the thread was translated yet.
    const result = gate({ translated: true, plan: planOf(status) });
    expect(result.current.gate).toBe('wait');
    await waitFor(() => expect(result.current.gate).toBe('on'));
    // The thread could not say: the server decides that too.
    server.settings['c-2'] = settingsOf({ enabled: false });
    const other = gate({ id: 'c-2', translated: null, plan: planOf(status) });
    expect(other.current.gate).toBe('wait');
    await waitFor(() => expect(other.current.gate).toBe('off'));
  });

  it('nothing is known yet: it waits; a plan that cannot be read leaves it to the server', async () => {
    expect(gate({ messages: undefined, plan: planOf('loading') }).current.gate).toBe('wait');
    const result = gate({ messages: undefined, plan: planOf('unavailable') });
    await waitFor(() => expect(result.current.gate).toBe('on'));
  });

  it('the member’s role cannot be read: the server decides', async () => {
    roleAnswers(500);
    const result = gate({ translated: true });
    await waitFor(() => expect(result.current.gate).toBe('on'));
    expect(gate({ translated: undefined }).current.gate).toBe('off');
  });

  it('the conversation’s row is not in yet: the server decides', async () => {
    const result = gate({ row: null, translated: true });
    expect(result.current.gate).toBe('wait');
    await waitFor(() => expect(result.current.gate).toBe('on'));
  });

  it('a conversation that cannot be answered asks nothing', async () => {
    expect(gate({ id: null, translated: true }).current.gate).toBe('off');
    await settle();
    expect(server.calls).toEqual([]);
  });
});

describe('no AI here, so no translation: replies go as always', () => {
  it.each([[503, 'ai_agent_platform_disabled'], [403, 'ai_assistant_plan_required']])('%s %s', async (status, code) => {
    // As server/services/ai-agent/platformGuards.ts answers: the code is in `error`.
    server.routes['GET /settings'] = () => ({ status, body: { error: code } });
    const { result } = open({ messages: [visitorSaid('a')] });
    await waitFor(() => expect(result.current.settingsState).toBe('ready'));
    expect(result.current.gate).toBe('off');
    await settle();
    expect(asked()).toEqual([]);
  });

  it('the plan has the feature but not the AI: nothing is asked', async () => {
    const { result } = open({ messages: [visitorSaid('a')], plan: planOf('ready', true, false) });
    await settle();
    expect(result.current.gate).toBe('off');
    expect(server.calls).toEqual([]);
  });
});

it('the thread’s own read says whether it is translated, a later read too; a server that says nothing means no', async () => {
  const { useConversationMessages } = await import('@/hooks/useConversations');
  let answer: Record<string, unknown> = {};
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ messages: [], older: null, ...answer }), { headers: { 'content-type': 'application/json' } }));
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useConversationMessages('c-9'), { wrapper });
  await waitFor(() => expect(result.current.data).toEqual([]));
  expect(result.current.translated).toBe(false);
  for (const said of [true, null, undefined]) {
    answer = said === undefined ? {} : { translation_on: said };
    await act(async () => { await result.current.refetch(); });
    await waitFor(() => expect(result.current.translated).toBe(said === undefined ? false : said));
  }
});

it('when a message turns out to be in another language, the visitor’s language is read again', async () => {
  server.settings['c-1'] = settingsOf({ visitor_language: 'en', visitor_language_source: 'widget' });
  server.routes['POST /messages'] = () => {
    server.settings['c-1'] = settingsOf({ visitor_language: 'de', visitor_language_source: 'detected' });
    return { body: { results: [{ message_id: 'a', translation: viewOf({ source_language: 'de' }) }], limited: false, stopped: null } };
  };
  const { result } = open({ messages: [visitorSaid('a', { body: 'Wo ist meine Bestellung geblieben?' })] });
  await waitFor(() => expect(result.current.settings?.visitor_language).toBe('de'));
});
