/**
 * A reply that does not go out: its channel is switched off or no longer in
 * the plan (403 plugin_paused / plan_locked), it fails, or its answer is
 * lost. The message boxes (the Inbox's, its box for the AI and the phone's
 * thread) say so in words, whatever page is open by then, and what was written
 * comes back into the box it was written in: not into another's, and not a
 * second time to the customer.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { TRANSLATIONS } from './pluginsPages';

const state = vi.hoisted(() => ({ me: 'me', role: 'owner', native: false }));
const toastError = vi.hoisted(() => vi.fn());

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: toastError, success: vi.fn() }) }));
vi.mock('@/lib/native', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isNativePlatform: () => state.native }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: state.me } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }),
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'shop' } }),
}));
vi.mock('@/hooks/useWorkspaceRole', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useWorkspaceRole: () => ({ data: state.role, isSuccess: true }),
}));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ ready: true, plan: { status: 'ready', feature: () => false }, visible: () => false }),
}));
vi.mock('@/lib/planAccess', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  aiQueueVisible: () => true,
  colleaguesQueueVisible: () => false,
  needsHumanQueueVisible: () => false,
}));
// The panels around the thread read their own data; none is under test.
vi.mock('@/components/inbox/ConversationActionPanel', () => ({ ConversationActionPanel: () => null }));
vi.mock('@/components/inbox/AiGuidancePanel', () => ({ AiGuidancePanel: () => null }));
vi.mock('@/components/inbox/ConversationActivityPanel', () => ({ ConversationActivityPanel: () => null }));
vi.mock('@/components/inbox/AiSuggestionCard', () => ({
  AiSuggestionCard: ({ onSendNow }: { onSendNow: (text: string) => Promise<boolean> }) => (
    <button type="button" onClick={(event) => { const card = event.currentTarget; void onSendNow('We open at nine.').then((sent) => { card.dataset.sent = String(sent); }); }}>Send the suggestion</button>
  ),
}));
vi.mock('@/components/inbox/OperatorAssistPanel', () => ({ OperatorAssistPanel: () => null }));
vi.mock('@/components/inbox/SidebarCallCard', () => ({ SidebarCallCard: () => null }));
vi.mock('@/components/inbox/TeamChatPanel', () => ({ default: () => null }));
vi.mock('@/components/canned-responses/CannedResponsePicker', async () => {
  const { forwardRef } = await import('react');
  return { CannedResponsePicker: forwardRef(() => null) };
});
vi.mock('@/features/contacts/ContactDrawer', () => ({ ContactDrawer: () => null }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null }));

const conversation = (id: string, name: string) => ({
  id, workspace_id: 'ws-1', status: 'open', subject: 'Chat', assigned_to: 'me', metadata: { channel: 'telegram', ai_state: 'human_active' },
  contacts: { name }, contact_id: null, created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T09:00:00Z',
  last_message_at: '2026-12-20T09:00:00Z', unread_count: 0,
});
const CONVERSATIONS = [conversation('c1', 'Sara'), conversation('c2', 'Omid'), conversation('c3', 'Mina')];
/** As Core lists them: the main queue leaves out what the AI holds. */
const queues: Record<string, typeof CONVERSATIONS> = {};
function aiHoldsMina(held: boolean) {
  CONVERSATIONS[2].metadata.ai_state = held ? 'ai_managed' : 'human_active';
  queues.main = held ? CONVERSATIONS.slice(0, 2) : [...CONVERSATIONS];
  queues.automated = held ? CONVERSATIONS.slice(2) : [];
}
vi.mock('@/hooks/useConversations', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useConversations: (_workspace: unknown, _status: unknown, queue: string) => ({ data: queues[queue], isLoading: false, isPlaceholderData: false }),
  useConversationMessages: () => ({ data: [] }),
  useUpdateConversation: () => ({ mutate: () => undefined, mutateAsync: async () => undefined, isPending: false }),
  useDeleteAllConversations: () => ({ mutateAsync: async () => ({ deleted: 0 }), isPending: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
  useMessageReaction: () => ({ mutate: () => undefined }),
}));
/** A chat opened by its id, whatever list it is in; none for one that is gone. */
const linkedTo: Record<string, typeof CONVERSATIONS> = {};
vi.mock('@/hooks/useLinkedConversation', () => ({
  useLinkedConversation: (_workspace: unknown, id: string | null) => ({
    data: id ? (linkedTo[id] ??= CONVERSATIONS.filter((one) => one.id === id)) : undefined, isPending: !id,
  }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');
const { default: MobileConversationPage } = await import('@/mobile/MobileConversationPage');

interface Sent { conversation_id: string; body: string; attachment_id: string | null; client_message_id: string }
type Answer = 'ok' | 'lost' | { refused: string; status?: number };

/** Core's side: a reply whose key it has seen is answered, and not sent again. */
const core = {
  asked: [] as Sent[],
  delivered: [] as Sent[],
  deletedFiles: 0,
  files: 0,
  /** What the next replies are answered with, in their order; `ok` after these. */
  answers: [] as Array<Answer | Promise<Answer>>,
};

/** The next reply's answer comes when the test gives it. */
function held(): (answer: Answer) => Promise<void> {
  let give: (answer: Answer) => void;
  core.answers.push(new Promise<Answer>((resolve) => { give = resolve; }));
  return (answer) => act(async () => { give(answer); });
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function answerAsCore(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { pathname } = new URL(String(input), 'http://localhost');
  if (pathname.startsWith('/api/conversation-attachments/')) {
    if (init?.method === 'DELETE') { core.deletedFiles += 1; return json({ ok: true }); }
    if (pathname.endsWith('/init')) { core.files += 1; return json({ attachment_id: `file-${core.files}` }); }
    return json({ status: 'uploaded' });
  }
  const viaAi = pathname === '/api/ai-agent/conversations/c3/ai-say-now';
  if (!viaAi && pathname !== '/api/conversations/send-message') return json({ error: 'not_here' }, 404);
  const reply = JSON.parse(String(init?.body)) as Sent;
  core.asked.push(reply);
  const answer = await (core.answers.shift() ?? 'ok');
  if (typeof answer === 'object') return json({ error: answer.refused }, answer.status ?? 403);
  if (viaAi && answer === 'lost') return new Response('<h1>Bad gateway</h1>', { status: 502 });
  const duplicate = core.delivered.some((one) => one.conversation_id === reply.conversation_id && one.client_message_id === reply.client_message_id);
  if (!duplicate) core.delivered.push(reply);
  if (answer === 'lost') throw new TypeError('Failed to fetch');
  return json({ ok: true, duplicate });
}

let go: NavigateFunction;
function Address() {
  go = useNavigate();
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}

function mount(path: string, locale: Locale = 'en') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
        <MemoryRouter initialEntries={[path]}>
          <Address />
          <Routes>
            <Route path="/:slug/inbox" element={<InboxPage />} />
            <Route path="/:slug/inbox/:conversationId" element={<MobileConversationPage />} />
            <Route path="/:slug/plugins/:pluginId" element={<p>the plugin</p>} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  ).container;
}

const box = (container: HTMLElement) => container.querySelector<HTMLTextAreaElement>('textarea')!;
const write = (container: HTMLElement, text: string) => fireEvent.change(box(container), { target: { value: text } });

/** Opens a chat of the Inbox's list. */
async function open(container: HTMLElement, id: string) {
  fireEvent.click(container.querySelector(`[data-conv-id="${id}"]`)!);
  await waitFor(() => expect(box(container)).toBeTruthy());
}

/** Writes a reply and sends it with Enter. */
async function reply(container: HTMLElement, text: string) {
  write(container, text);
  await act(async () => { fireEvent.keyDown(box(container), { key: 'Enter' }); });
}

async function replyInInbox(text = 'It ships today.', locale: Locale = 'en') {
  const container = mount('/shop/inbox?status=open', locale);
  await open(container, 'c1');
  await reply(container, text);
  return container;
}

async function pressSend(container: HTMLElement) {
  const send = Array.from(container.querySelectorAll('button')).filter((button) => button.querySelector('.lucide-send')).pop()!;
  await act(async () => { fireEvent.click(send); });
}

async function replyOnPhone(text: string) {
  const container = mount('/shop/inbox/c1');
  write(container, text);
  await pressSend(container);
  return container;
}

async function attach(container: HTMLElement, file: File) {
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  await waitFor(() => expect(container.textContent).toContain('Ready to send'));
}

/** The texts of a refused reply. */
const texts = (locale: Locale = 'en', name = 'Sara') => {
  const { inbox: { replyRefused }, plugins: { errors, telegram } } = TRANSLATIONS[locale];
  const telling = (text: string) => text.split('{{provider}}').join(telegram.name);
  return {
    ...replyRefused,
    notSentTo: replyRefused.notSentTo.split('{{name}}').join(name),
    unsure: replyRefused.unsure.split('{{name}}').join(name),
    paused: telling(errors.plugin_paused.title),
    locked: telling(errors.plan_locked.title),
  };
};
const words = texts();

/** What the last toast said, the marks that keep a name's direction taken out. */
function said() {
  const [title, { description = '', action } = {}] = toastError.mock.calls[toastError.mock.calls.length - 1];
  const plain = (text: string) => text.replace(/[\u2068\u2069]/g, '');
  return { title: plain(title), description: plain(description), action };
}

let members = 0;
beforeEach(() => {
  // The boxes outlive the page: a member of its own gives each test empty ones.
  members += 1;
  Object.assign(state, { me: `member-${members}`, role: 'owner', native: false });
  aiHoldsMina(false);
  Object.assign(core, { asked: [], delivered: [], deletedFiles: 0, files: 0, answers: [] });
  vi.stubGlobal('fetch', vi.fn(answerAsCore));
  toastError.mockClear();
  Element.prototype.scrollTo ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  URL.createObjectURL ??= () => 'blob:picture';
  URL.revokeObjectURL ??= () => undefined;
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe('a reply to a channel that sends nothing', () => {
  it('in the Inbox: says which plugin is off, keeps the text and leads the owner to it', async () => {
    core.answers = [{ refused: 'plugin_paused' }];
    const container = await replyInInbox();
    expect(box(container).value).toBe('It ships today.');
    const { title, description, action } = said();
    expect(title).toBe(words.paused);
    expect(description).toBe(`${words.notSentTo} ${words.back}`);
    expect(action.label).toBe(words.openPlugin);
    // Where the others stand, it would lie over the Send button.
    expect(toastError.mock.calls[0][1].position).toBe('top-center');
    act(() => action.onClick());
    expect(screen.getByTestId('address').textContent).toBe('/shop/plugins/telegram');
  });

  it('tells an operator whom to ask, with no way to a page they may not open', async () => {
    state.role = 'agent';
    core.answers = [{ refused: 'plan_locked' }];
    await replyInInbox('امروز ارسال می‌شود.', 'fa');
    const { locked, notSentTo, back, askOwner } = texts('fa');
    expect(said()).toEqual({ title: locked, description: `${notSentTo} ${back} ${askOwner}`, action: undefined });
  });

  it('never shows the code or the English text of any other failure', async () => {
    core.answers = [{ refused: 'Send failed: 500', status: 500 }];
    const container = await replyInInbox();
    expect(box(container).value).toBe('It ships today.');
    expect(said()).toEqual({ title: words.notSentTo, description: words.back, action: undefined });
  });

  it('on the phone: the same words, the text kept, and no link (it has no Plugins page)', async () => {
    state.native = true;
    core.answers = [{ refused: 'plugin_paused' }];
    const container = await replyOnPhone('It ships today.');
    expect(box(container).value).toBe('It ships today.');
    expect(said().title).toBe(words.paused);
    expect(said().action).toBeUndefined();
  });
});

describe('what was written', () => {
  it('comes back into its own box, whoever is written to by then', async () => {
    const answer = held();
    const container = await replyInInbox('Sara, your invoice is 1,200');
    await open(container, 'c2');
    write(container, 'Hello Omid, about your order');
    await answer({ refused: 'plugin_paused' });

    expect(box(container).value).toBe('Hello Omid, about your order');
    expect(said().description).toContain(words.notSentTo);
    await open(container, 'c1');
    expect(box(container).value).toBe('Sara, your invoice is 1,200');
    await open(container, 'c2');
    expect(box(container).value).toBe('Hello Omid, about your order');
  });

  it('is not lost when the page was closed: the operator is told, and led back to it', async () => {
    const answer = held();
    const container = await replyInInbox();
    act(() => go('/shop/plugins/bale'));
    expect(container.textContent).toContain('the plugin');
    await answer({ refused: 'Insert failed', status: 500 });

    expect(said().title).toBe(words.notSentTo);
    expect(said().action.label).toBe(words.openConversation);
    act(() => said().action.onClick());
    await waitFor(() => expect(box(container)?.value).toBe('It ships today.'));
  });

  it('on the phone too, where the way back is the thread’s own page', async () => {
    state.native = true;
    const answer = held();
    const container = await replyOnPhone('It ships today.');
    act(() => go('/shop/plugins/bale'));
    await answer({ refused: 'plugin_paused' });
    act(() => said().action.onClick());
    expect(screen.getByTestId('address').textContent).toBe('/shop/inbox/c1');
    expect(box(container).value).toBe('It ships today.');
  });

  it('stands before what was written since, in the order it was sent', async () => {
    const first = held();
    const second = held();
    const container = await replyInInbox('Hello Sara!');
    await reply(container, 'It ships today.');
    write(container, 'Anything else');
    await first({ refused: 'plugin_paused' });
    await second({ refused: 'plugin_paused' });
    expect(box(container).value).toBe('Hello Sara!\nIt ships today.\nAnything else');
  });

  it('is only this member’s: another who signs in here finds an empty box', async () => {
    core.answers = [{ refused: 'plugin_paused' }];
    await replyInInbox();
    cleanup();
    state.me = 'someone-else';
    const container = mount('/shop/inbox?status=open');
    await open(container, 'c1');
    expect(box(container).value).toBe('');
  });
});

describe('what the AI was to say', () => {
  beforeEach(() => aiHoldsMina(true));
  const words = texts('en', 'Mina');
  const { guidance } = TRANSLATIONS.en.inbox;

  async function sayNow() {
    const container = mount('/shop/inbox?queue=automated');
    await open(container, 'c3');
    fireEvent.click(screen.getByRole('button', { name: guidance.modeSayNow }));
    write(container, 'Your order is on its way');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: guidance.sayNowAction })); });
    return container;
  }

  it.each<[string, (container: HTMLElement) => Promise<void> | void]>([
    ['a chat the AI does not hold is open', (container) => { act(() => go('/shop/inbox')); return open(container, 'c1'); }],
    ['the Inbox is closed', () => act(() => go('/shop/plugins/bale'))],
  ])('comes back into its own box when %s by then', async (_where, leave) => {
    const answer = held();
    const container = await sayNow();
    await leave(container);
    await answer({ refused: 'rewrite_failed', status: 502 });
    expect(said()).toMatchObject({ title: words.notSentTo, description: words.back, action: { label: words.openConversation } });
    if (box(container)) expect(box(container).value).toBe('');
    act(() => said().action.onClick());
    await waitFor(() => expect(box(container)?.value).toBe('Your order is on its way'));
  });

  it('may have reached the customer when its answer was lost', async () => {
    core.answers = ['lost'];
    await sayNow();
    expect(said()).toEqual({ title: words.unsure, description: `${words.lost} ${words.back} ${words.checkFirst}`, action: undefined });
  });

  it('never stands in the box the customer is answered from', async () => {
    core.answers = [{ refused: 'plugin_paused' }];
    const container = await sayNow();
    expect(said().title).toBe(words.paused);
    expect(box(container).value).toBe('Your order is on its way');
    aiHoldsMina(false);
    act(() => go('/shop/inbox'));
    await open(container, 'c3');
    expect(screen.queryByRole('button', { name: guidance.modeSayNow })).toBeNull();
    expect(box(container).value).toBe('');
  });
});

it('the address of a chat that is in no list shows the main queue, with no chat open', () => {
  const container = mount('/shop/inbox?c=gone');
  expect(screen.getByTestId('address').textContent).toBe('/shop/inbox?status=all');
  expect(container.querySelector('[data-conv-id="c1"]')).toBeTruthy();
  expect(box(container)).toBeNull();
});

it('on a narrow phone the text gives way to Send, which stays on the screen', () => {
  const text = box(mount('/shop/inbox/c1'));
  expect(text).toHaveClass('min-w-0');
  expect(text.parentElement).toHaveClass('min-w-0');
});

describe('a file', () => {
  const invoice = new File(['x'], 'invoice.pdf', { type: 'application/pdf' });

  it('comes back with its text, and both go out once', async () => {
    core.answers = ['lost'];
    const container = mount('/shop/inbox?status=open');
    await open(container, 'c1');
    await attach(container, invoice);
    await reply(container, 'Your invoice');
    expect(container.textContent).toContain('invoice.pdf');

    await reply(container, 'Your invoice');
    expect(container.textContent).not.toContain('invoice.pdf');
    expect(core.asked.map(({ attachment_id }) => attachment_id)).toEqual(['file-1', 'file-1']);
    expect(core.delivered).toHaveLength(1);
  });

  it.each(['Your invoice', ''])('is asked for again when another one is in its place by then (written with it: "%s")', async (written) => {
    const answer = held();
    const container = mount('/shop/inbox?status=open');
    await open(container, 'c1');
    await attach(container, invoice);
    await reply(container, written);
    await attach(container, new File(['y'], 'map.pdf', { type: 'application/pdf' }));
    await answer({ refused: 'Insert failed', status: 500 });
    expect(container.textContent).toContain('map.pdf');
    expect(box(container).value).toBe(written);
    expect(said().description).toBe(written ? `${words.back} ${words.fileAgain}` : words.fileAgain);
  });

  it('that may have reached the customer is not deleted with the box’s copy', async () => {
    core.answers = ['lost'];
    const container = mount('/shop/inbox?status=open');
    await open(container, 'c1');
    await attach(container, invoice);
    fireEvent.click(screen.getByLabelText('Remove'));
    expect(core.deletedFiles).toBe(1);
    await attach(container, invoice);
    await reply(container, '');
    // Nothing was written.
    expect(said().description).toBe(`${words.lost} ${words.fileBack} ${words.checkFirst}`);
    fireEvent.click(screen.getByLabelText('Remove'));
    expect(container.textContent).not.toContain('invoice.pdf');
    expect(core.deletedFiles).toBe(1);
  });

  it('still uploading stays with the customer it was picked for', async () => {
    const container = mount('/shop/inbox?status=open');
    await open(container, 'c1');
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [invoice] } });
    await open(container, 'c2');
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(container.textContent).not.toContain('Ready to send');
    await open(container, 'c1');
    await waitFor(() => expect(container.textContent).toContain('Ready to send'));
  });

  it('is seen again on the phone', async () => {
    core.answers = [{ refused: 'plugin_paused' }];
    const container = mount('/shop/inbox/c1');
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['z'], 'shoe.png', { type: 'image/png' })] } });
    await waitFor(() => expect(container.querySelectorAll('.lucide-send')).toHaveLength(2));
    await waitFor(() => expect(container.querySelector('.animate-spin')).toBeNull());
    await pressSend(container);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(screen.getByAltText('shoe.png')).toBeInTheDocument();
  });
});

describe('the customer', () => {
  it('gets a reply once when its answer was lost and it is sent again', async () => {
    core.answers = ['lost'];
    const container = await replyOnPhone('It ships today.');
    expect(said()).toMatchObject({ title: words.unsure, description: `${words.lost} ${words.back} ${words.checkFirst}` });
    expect(box(container).value).toBe('It ships today.');
    await pressSend(container);
    expect(core.asked).toHaveLength(2);
    expect(core.delivered.map(({ body }) => body)).toEqual(['It ships today.']);
    expect(box(container).value).toBe('');
  });

  it('gets the words that were changed after a lost answer', async () => {
    core.answers = ['lost'];
    const container = await replyInInbox();
    await reply(container, 'It ships tomorrow.');
    expect(core.delivered.map(({ body }) => body)).toEqual(['It ships today.', 'It ships tomorrow.']);
  });

  it.each<Answer>(['ok', { refused: 'plugin_paused' }])('gets the second of two quick replies too, after the first (%j), while others do not wait for it', async (answer) => {
    const first = held();
    const container = await replyInInbox('Hello Sara!');
    await reply(container, 'It ships today.');
    await open(container, 'c2');
    await reply(container, 'Hello Omid!');
    const asked = () => core.asked.map(({ body }) => body);
    expect(asked()).toEqual(['Hello Sara!', 'Hello Omid!']);
    await first(answer);
    expect(asked()).toEqual(['Hello Sara!', 'Hello Omid!', 'It ships today.']);
    expect(toastError).toHaveBeenCalledTimes(answer === 'ok' ? 0 : 1);
  });

  it('gets the same words a second time when they are written a second time', async () => {
    core.answers = ['lost'];
    const container = await replyInInbox('Thank you!');
    write(container, '');
    await reply(container, 'Thank you!');
    expect(core.delivered.map(({ body }) => body)).toEqual(['Thank you!', 'Thank you!']);
  });

  it('gets what waited for the connection, also when another chat is open by then', async () => {
    onlineManager.setOnline(false);
    const container = await replyInInbox('Sara, your invoice is 1,200');
    expect(core.asked).toEqual([]);
    await open(container, 'c2');
    await act(async () => { onlineManager.setOnline(true); });
    await waitFor(() => expect(core.delivered.map(({ conversation_id, body }) => [conversation_id, body])).toEqual([['c1', 'Sara, your invoice is 1,200']]));
  });

  it('gets a suggestion once; until then it stays in its card, not in the box', async () => {
    core.answers = ['lost'];
    const container = mount('/shop/inbox?status=open');
    await open(container, 'c1');
    write(container, 'My own words');
    const card = screen.getByText('Send the suggestion');
    await act(async () => { fireEvent.click(card); });
    expect(card.dataset.sent).toBe('false');
    expect(box(container).value).toBe('My own words');
    expect(said().description).toBe(`${words.lost} ${words.checkFirst}`);
    await act(async () => { fireEvent.click(card); });
    expect(card.dataset.sent).toBe('true');
    expect(core.delivered.map(({ body }) => body)).toEqual(['We open at nine.']);
  });
});
