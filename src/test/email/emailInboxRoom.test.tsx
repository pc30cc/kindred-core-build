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
import { mailCatalog, type Box } from './mailCatalog';

type Answer = (url: string, init?: RequestInit) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>;
const state = vi.hoisted(() => ({
  windowWidth: 390, pageWidth: 390, theme: 'classic', workspace: 'ws-1', toast: { success: vi.fn(), error: vi.fn() },
  lists: {} as Record<string, Answer>, thread: null as Answer | null, send: null as Answer | null,
  /** The mailboxes, as the plugins' catalogue says them when it is asked. */
  boxes: {} as Record<string, Box>,
  asked: [] as Array<{ url: string; body: Record<string, unknown> | null }>,
}));

vi.mock('@/lib/toast', () => ({ toast: state.toast }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: state.workspace, slug: 'shop' } }),
  useCurrentWorkspace: () => ({ id: state.workspace, slug: 'shop' }),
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
const GONE = { status: 409, body: { error: 'email_not_connected' } };
/** The provider withdrew its access: the catalogue says so, and every route refuses. */
const lose = (box: 'gmail' | 'yahoo' = 'gmail') => {
  state.boxes[box] = { address: 'team@shop.example', problem: `${box}_token_revoked` };
  return GONE;
};
const router = { path: '', navigate: (() => {}) as NavigateFunction };
function Browser() {
  router.path = useLocation().pathname;
  router.navigate = useNavigate();
  return null;
}

beforeEach(() => {
  Object.assign(state, {
    windowWidth: 390, pageWidth: 390, theme: 'classic', workspace: 'ws-1', asked: [],
    boxes: { gmail: 'team@shop.example', yahoo: null },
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
  state.toast.error.mockClear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: state.windowWidth >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? Infinity), media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => state.pageWidth);
  vi.stubGlobal('fetch', vi.fn(async (at: string, init?: RequestInit) => {
    const url = String(at);
    state.asked.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const box = /provider=(\w+)/.exec(url)?.[1] ?? 'gmail';
    const { status = 200, body = {} } = /plugins\/catalog/.test(url) ? { body: { items: mailCatalog(state.boxes) } }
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
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledTimes(1));
    const { description } = state.toast.error.mock.calls[0][1];
    expect(description).toContain(`${en.emailInbox.sendFailed} ${en.inbox.replyRefused.kept}`);
    await pick('b2');
    await pick('a1');
    submit();
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledTimes(2));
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
  const withdrawn = (box: 'gmail' | 'yahoo' = 'gmail') =>
    screen.findByText(en.plugins.errors.mail_token_revoked.title.replace('{{provider}}', box === 'gmail' ? 'Gmail' : 'Yahoo Mail'));
  const reconnect = () => screen.getByRole('button', { name: en.plugins.mailbox.reconnect });
  const refresh = () => fireEvent.click(screen.getByLabelText(en.inbox.refresh));

  it.each(['gmail', 'yahoo'] as const)('%s: says so on the first open, and offers that mailbox again', async (box) => {
    state.boxes = { gmail: null, yahoo: null, [box]: 'team@shop.example' };
    // Known only once it is read: the catalogue is asked again on that answer.
    state.lists[box] = () => lose(box);
    await open();
    await withdrawn(box);
    fireEvent.click(reconnect());
    await waitFor(() => expect(state.asked.some((a) => a.url.includes(`plugins/${box}/oauth/start`))).toBe(true));
  });

  it('is there from the start: nothing of it is asked for', async () => {
    lose();
    await open();
    await withdrawn();
    expect(part('list')).toBeNull();
    expect(state.asked.some((a) => a.url.includes('/threads'))).toBe(false);
  });

  it('says so on refresh', async () => {
    await open();
    await screen.findByText('Subject a1');
    state.lists.gmail = () => lose();
    refresh();
    await withdrawn();
  });

  it('says so when a mail is opened', async () => {
    state.thread = () => lose();
    await open();
    fireEvent.click((await screen.findByText('Subject a1')).closest('button')!);
    await withdrawn();
  });

  it('says so on sending, and keeps what was written on the page until it is connected again', async () => {
    state.send = () => lose();
    await open('/email/a1');
    await waitFor(() => expect(part('composer')).toBeTruthy());
    fireEvent.change(editor(), { target: { value: '<p>Dear A</p>' } });
    submit();
    await withdrawn();
    expect(editor().value).toBe('<p>Dear A</p>');
    // A page that is left while it is not sent asks first.
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    // Connected again elsewhere: the same mail, the notice gone.
    state.boxes.gmail = 'team@shop.example';
    fireEvent(document, new Event('visibilitychange', { bubbles: true }));
    await waitFor(() => expect(screen.queryByRole('button', { name: en.plugins.mailbox.reconnect })).toBeNull());
    expect(editor().value).toBe('<p>Dear A</p>');
  });

  it('Yahoo alone: a Gmail can be connected in its place', async () => {
    state.boxes.gmail = null;
    lose('yahoo');
    await open();
    await withdrawn('yahoo');
    fireEvent.click(screen.getByRole('button', { name: en.plugins.gmail.connect }));
    await waitFor(() => expect(state.asked.some((a) => a.url.includes('plugins/gmail/oauth/start'))).toBe(true));
  });

  it('is not left for the other mailbox without a word', async () => {
    state.boxes.yahoo = 'team@yahoo.example';
    await open('/email/a1');
    await screen.findByText('Subject b2');
    state.lists.gmail = () => lose();
    refresh();
    await withdrawn();
    // The open mail stays; the other mailbox is one step away, and it is named beside it too.
    expect(part('reader-header')?.textContent).toContain('Subject a1');
    const picker = part('mailbox-picker') as HTMLSelectElement;
    expect(picker.selectedOptions[0].textContent).toBe(`team@shop.example (${en.emailInbox.lostShort})`);
    fireEvent.change(picker, { target: { value: 'yahoo' } });
    await screen.findByText('Subject c3');
    expect(part('mailbox-picker')).toBeNull();
    await withdrawn();
  });

  describe('with a mail written and not sent', () => {
    beforeEach(async () => {
      state.send = () => lose();
      await open('/email/a1');
      await waitFor(() => expect(part('composer')).toBeTruthy());
      fireEvent.change(editor(), { target: { value: '<p>Dear A</p>' } });
      submit();
      await withdrawn();
      state.toast.error.mockClear();
    });

    it('connects in a tab of its own, and says that the mail waits', async () => {
      expect(screen.getByText(en.emailInbox.unsentKept)).toBeTruthy();
      const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
      vi.stubGlobal('open', vi.fn(() => tab));
      fireEvent.click(reconnect());
      await waitFor(() => expect(tab.location.href).toBe('https://accounts.example/consent'));
      expect(tab.opener).toBeNull();
      expect(editor().value).toBe('<p>Dear A</p>');
    });

    it('keeps it on the page when the browser opens no new tab', async () => {
      vi.stubGlobal('open', vi.fn(() => null));
      fireEvent.click(reconnect());
      await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith(en.emailInbox.newTabBlocked));
      expect(state.asked.some((a) => a.url.includes('oauth/start'))).toBe(false);
    });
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
    expect(screen.queryByRole('button', { name: en.plugins.mailbox.reconnect })).toBeNull();
  });
});
