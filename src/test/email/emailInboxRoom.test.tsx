/**
 * The Email inbox by the room there is, and what is written in it:
 *   - on a phone the list has the whole width, an open mail covers it, and
 *     its own way back and the browser's Back both close it;
 *   - wider, the mail keeps at least 380px beside the list, else they take turns;
 *   - a reply and a new mail wait, text and files, until they went out;
 *   - a mailbox that is no longer connected says so at once, wherever the
 *     server says it, and an ordinary failure does not.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { createPanelQueryClient } from '@/lib/queryClient';

type Answer = (url: string, init?: RequestInit) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>;
const state = vi.hoisted(() => ({
  windowWidth: 390, pageWidth: 390, theme: 'classic', workspace: 'ws-1', toast: vi.fn(),
  lists: {} as Record<string, Answer>, thread: null as Answer | null, send: null as Answer | null,
  connection: {} as Record<string, { connected: boolean; emailAddress: string | null; status: string | null }>,
  asked: [] as Array<{ url: string; body: Record<string, unknown> | null }>,
}));

vi.mock('@/hooks/use-toast', () => ({ toast: state.toast }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: state.workspace, slug: 'shop' } }),
  useWorkspacePath: () => (path: string) => path,
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: state.theme }) }));
vi.mock('@/realtime', () => ({ resolveClientRealtimeProvider: async () => ({ vendor: 'none', subscribe: async () => ({ unsubscribe: () => undefined }) }) }));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (html: string) => void }) => (
    <textarea aria-label="editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const { default: EmailInboxPage } = await import('@/pages/app/email/EmailInboxPage');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

const row = (id: string) => ({
  id, provider: 'gmail', subject: `Subject ${id}`, participants: [{ email: `${id}@example.com` }], lastMessageAt: '2026-12-01T10:00:00.000Z',
  isRead: true, isStarred: false, labels: [], lastMessageSnippet: 'hi',
});
const ON = (address: string) => ({ connected: true, emailAddress: address, status: 'connected' });
const OFF = { connected: false, emailAddress: null, status: null };
const GONE = { status: 409, body: { error: 'email_not_connected' } };
const router = { path: '', navigate: (() => {}) as NavigateFunction };
function Browser() {
  router.path = useLocation().pathname;
  router.navigate = useNavigate();
  return null;
}

beforeEach(() => {
  Object.assign(state, {
    windowWidth: 390, pageWidth: 390, theme: 'classic', workspace: 'ws-1', asked: [],
    connection: { gmail: ON('team@shop.example'), yahoo: OFF },
    lists: { gmail: () => ({ body: { threads: [row('a1'), row('b2')], nextPageToken: null } }), yahoo: () => ({ body: { threads: [row('c3')] } }) },
    thread: (url: string) => {
      const id = /threads\/([^/?]+)/.exec(url)![1];
      return { body: { thread: row(id), messages: [{
        id: `m-${id}`, externalMessageId: '<x@y>', direction: 'inbound', fromAddress: `${id}@example.com`, toAddresses: [{ email: 'team@shop.example' }],
        ccAddresses: [], bccAddresses: [], textBody: 'hi', htmlBody: null, snippet: 'hi', isRead: true, deliveryStatus: 'sent', deliveryError: null, sentAt: '2026-12-01T10:00:00.000Z', attachments: [],
      }] } };
    },
    send: () => ({ body: { messageId: 'sent-1' } }),
  });
  state.toast.mockClear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: state.windowWidth >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? Infinity), media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => state.pageWidth);
  vi.stubGlobal('fetch', vi.fn(async (at: string, init?: RequestInit) => {
    const url = String(at);
    state.asked.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const box = /provider=(\w+)/.exec(url)?.[1] ?? 'gmail';
    const connection = /plugins\/(\w+)\/connection/.exec(url)?.[1];
    const { status = 200, body = {} } = connection ? { body: { connection: state.connection[connection], platformConfigured: true } }
      : /oauth\/start/.test(url) ? { body: { url: 'https://accounts.example/consent' } }
        : /\/send/.test(url) ? await state.send!(url, init)
          : /\/threads\//.test(url) ? await state.thread!(url, init)
            : await state.lists[box](url, init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => { cleanup(); clearComposerDrafts(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function open(path = '/email') {
  render(
    <QueryClientProvider client={createPanelQueryClient()}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={['/before', path]}>
          <Browser />
          <Routes>
            <Route path="/before" element={<p>before</p>} />
            <Route path="/email" element={<EmailInboxPage />} />
            <Route path="/email/:threadId" element={<EmailInboxPage />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  await screen.findAllByText('team@shop.example').catch(() => null);
}
const part = (name: string) => document.querySelector<HTMLElement>(`[data-email="${name}"]`);
const shown = (name: string) => !!part(name) && !part(name)!.classList.contains('hidden');
const pick = async (id: string) => {
  fireEvent.click((await screen.findAllByText(`Subject ${id}`)).map((e) => e.closest('button')).find(Boolean)!);
  await waitFor(() => expect(part('reader-header')?.textContent).toContain(`Subject ${id}`));
};
const at = () => router.path;
const editor = () => screen.getByLabelText('editor') as HTMLTextAreaElement;
const attach = (...files: File[]) => fireEvent.change(part('composer')!.querySelector('input[type=file]')!, { target: { files } });
const submit = () => fireEvent.click(part('composer-actions')!.querySelector<HTMLButtonElement>('button:last-child')!);
const wide = () => Object.assign(state, { windowWidth: 1400, pageWidth: 1200 });

describe.each(['classic', 'art'])('on a phone (%s)', (theme) => {
  beforeEach(() => { state.theme = theme; });

  it('the list has the whole width, and an open mail covers it until Back', async () => {
    await open();
    await screen.findByText('Subject a1');
    expect([shown('list'), shown('bar'), shown('empty')]).toEqual([true, true, false]);
    expect(part('list')!.style.width).toBe('');
    await pick('a1');
    expect([shown('list'), shown('bar'), shown('reader')]).toEqual([false, false, true]);
    // The mail has the room: the reply is one line until it is asked for.
    expect(part('composer')).toBeNull();
    fireEvent.click(part('reply-open')!);
    expect(part('composer')).toBeTruthy();
    await act(async () => { router.navigate(-1); });
    expect([at(), shown('list')]).toEqual(['/email', true]);
  });

  it('its own way back leaves no mail behind that Back would open again', async () => {
    await open();
    await pick('a1');
    fireEvent.click(part('back')!);
    await waitFor(() => expect(at()).toBe('/email'));
    await act(async () => { router.navigate(-1); });
    expect(at()).toBe('/before');
  });

  it('a mail opened from a link goes back to the list', async () => {
    await open('/email/a1');
    await waitFor(() => expect(part('reader-header')).toBeTruthy());
    expect(shown('list')).toBe(false);
    fireEvent.click(part('back')!);
    await waitFor(() => expect(at()).toBe('/email'));
    expect(shown('list')).toBe(true);
  });
});

describe('beside each other', () => {
  it.each([
    [1200, 'classic', '360px'], [1200, 'art', '320px'], [704, 'classic', '324px'], [600, 'classic', null],
  ])('%ipx (%s): the list is %s', async (pageWidth, theme, width) => {
    Object.assign(state, { windowWidth: Math.max(pageWidth, 768), pageWidth, theme });
    vi.stubGlobal('innerWidth', state.windowWidth);
    await open();
    await pick('a1');
    expect(shown('list')).toBe(width !== null);
    if (width) expect(part('list')!.style.width).toBe(width);
    expect(!!part('back')).toBe(width === null);
  });

  it('from mail to mail and back to the list in one step, once the window became narrow', async () => {
    wide();
    await open();
    await pick('a1');
    await pick('b2');
    Object.assign(state, { pageWidth: 600 });
    fireEvent(window, new Event('resize'));
    fireEvent.click(part('back')!);
    await waitFor(() => expect(at()).toBe('/email'));
    await act(async () => { router.navigate(-1); });
    expect(at()).toBe('/before');
  });
});

describe('what is written and not sent', () => {
  const file = new File(['x'], 'offer.pdf', { type: 'application/pdf' });
  beforeEach(wide);

  it('waits at its own mail, with its files, and nowhere else', async () => {
    await open();
    await pick('a1');
    fireEvent.change(editor(), { target: { value: '<p>Dear A</p>' } });
    attach(file);
    await pick('b2');
    expect(editor().value).toBe('');
    expect(screen.queryByText('offer.pdf')).toBeNull();
    await act(async () => { router.navigate('/before'); });
    await act(async () => { router.navigate('/email/a1'); });
    await waitFor(() => expect(editor().value).toBe('<p>Dear A</p>'));
    expect(screen.getByText('offer.pdf')).toBeTruthy();
    state.workspace = 'ws-2';
    await act(async () => { router.navigate('/email/b2'); });
    await act(async () => { router.navigate('/email/a1'); });
    await waitFor(() => expect(editor().value).toBe(''));
  });

  it('is gone once it went, also when another mail was opened meanwhile', async () => {
    let answer = (_: { body: unknown }) => {};
    state.send = () => new Promise((done) => { answer = done; });
    await open();
    await pick('a1');
    fireEvent.change(editor(), { target: { value: '<p>Dear A</p>' } });
    attach(file);
    submit();
    await waitFor(() => expect(state.asked.some((a) => /\/send/.test(a.url))).toBe(true));
    await pick('b2');
    fireEvent.change(editor(), { target: { value: '<p>Dear B</p>' } });
    await pick('a1');
    // On its way: it cannot be sent a second time.
    expect(part('composer-actions')!.querySelector('button:last-child')).toBeDisabled();
    await act(async () => { answer({ body: { messageId: 'sent-1' } }); });
    await waitFor(() => expect(editor().value).toBe(''));
    expect(screen.queryByText('offer.pdf')).toBeNull();
    await pick('b2');
    expect(editor().value).toBe('<p>Dear B</p>');
  });

  it('keeps its request id until it goes out, and says in words that it did not', async () => {
    state.send = () => ({ status: 500, body: { error: 'email_provider_error' } });
    await open();
    await pick('a1');
    fireEvent.change(editor(), { target: { value: '<p>Dear A</p>' } });
    submit();
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    expect(state.toast.mock.calls[0][0]).toMatchObject({ title: en.emailInbox.sendFailed, description: en.emailInbox.sendFailedKept });
    await pick('b2');
    await pick('a1');
    submit();
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(2));
    const ids = state.asked.filter((a) => /\/send/.test(a.url)).map((a) => a.body!.client_request_id);
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it('is gone with the session', async () => {
    await open();
    await pick('a1');
    fireEvent.change(editor(), { target: { value: '<p>Dear A</p>' } });
    act(() => clearComposerDrafts());
    expect(editor().value).toBe('');
  });
});

describe('a mailbox that is no longer connected', () => {
  beforeEach(wide);
  const connect = () => screen.findByText(en.emailInbox.lostTitle);
  const refresh = () => fireEvent.click(screen.getByLabelText(en.inbox.refresh));

  it.each(['gmail', 'yahoo'])('%s: says so on the first open, and offers that mailbox again', async (box) => {
    state.connection = { gmail: OFF, yahoo: OFF, [box]: ON('team@shop.example') };
    // Yahoo's list says it with an empty page, as the server does for the apps.
    state.lists[box] = () => (box === 'gmail' ? GONE : { body: { threads: [], nextBefore: null, syncing: false, connected: false } });
    await open();
    await connect();
    expect(part('list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: box === 'gmail' ? en.emailInbox.connectGmail : en.emailInbox.connectYahoo }));
    await waitFor(() => expect(state.asked.some((a) => a.url.includes(`plugins/${box}/oauth/start`))).toBe(true));
  });

  it('says so on refresh', async () => {
    await open();
    await screen.findByText('Subject a1');
    state.lists.gmail = () => GONE;
    refresh();
    await connect();
  });

  it('says so when a mail is opened', async () => {
    state.thread = () => GONE;
    await open();
    fireEvent.click((await screen.findByText('Subject a1')).closest('button')!);
    await connect();
  });

  it('says so on sending, keeps what was written, and connects in a tab of its own', async () => {
    state.send = () => GONE;
    await open('/email/a1');
    await waitFor(() => expect(part('composer')).toBeTruthy());
    fireEvent.change(editor(), { target: { value: '<p>Dear A</p>' } });
    submit();
    await connect();
    expect(screen.getByText(en.emailInbox.unsentKept)).toBeTruthy();
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    vi.stubGlobal('open', vi.fn(() => tab));
    fireEvent.click(screen.getByRole('button', { name: en.emailInbox.connectGmail }));
    await waitFor(() => expect(tab.location.href).toBe('https://accounts.example/consent'));
    // Back on this page the connection is asked for again.
    fireEvent(document, new Event('visibilitychange', { bubbles: true }));
    await waitFor(() => expect(editor().value).toBe('<p>Dear A</p>'));
  });

  it('keeps what was written on the page when the browser opens no new tab', async () => {
    state.send = () => GONE;
    await open('/email/a1');
    await waitFor(() => expect(part('composer')).toBeTruthy());
    fireEvent.change(editor(), { target: { value: '<p>Dear A</p>' } });
    submit();
    await connect();
    state.toast.mockClear();
    vi.stubGlobal('open', vi.fn(() => null));
    fireEvent.click(screen.getByRole('button', { name: en.emailInbox.connectGmail }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith(expect.objectContaining({ title: en.emailInbox.newTabBlocked })));
    expect(state.asked.some((a) => a.url.includes('oauth/start'))).toBe(false);
  });

  it('Yahoo alone: a Gmail can be connected in its place', async () => {
    state.connection = { gmail: OFF, yahoo: { connected: false, emailAddress: 'team@shop.example', status: 'error' } };
    await open();
    await connect();
    fireEvent.click(screen.getByRole('button', { name: en.emailInbox.connectGmail }));
    await waitFor(() => expect(state.asked.some((a) => a.url.includes('plugins/gmail/oauth/start'))).toBe(true));
  });

  it('is not left for the other mailbox without a word', async () => {
    state.connection.yahoo = ON('team@yahoo.example');
    await open();
    await screen.findByText('Subject a1');
    state.lists.gmail = () => GONE;
    refresh();
    await connect();
    const picker = part('mailbox-picker') as HTMLSelectElement;
    expect(picker.selectedOptions[0].textContent).toBe(`team@shop.example (${en.emailInbox.lostShort})`);
    fireEvent.change(picker, { target: { value: 'yahoo' } });
    await screen.findByText('Subject c3');
    expect(screen.queryByText(en.emailInbox.lostTitle)).toBeNull();
  });

  it.each([
    ['an error of the server', () => ({ status: 503, body: {} })],
    ['no network', () => { throw new TypeError('Failed to fetch'); }],
  ])('%s says nothing of the kind: the list stays', async (_name, answer) => {
    await open();
    await screen.findByText('Subject a1');
    const asked = state.asked.length;
    state.lists.gmail = answer as Answer;
    refresh();
    await waitFor(() => expect(state.asked.length).toBeGreaterThan(asked));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.getByText('Subject a1')).toBeTruthy();
    expect(screen.queryByText(en.emailInbox.lostTitle)).toBeNull();
  });
});
