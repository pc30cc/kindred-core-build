/**
 * The connection of Gmail and Yahoo Mail: on the plugin's page
 * (MailboxPanel) and on the Email page, both from the plugins' catalogue.
 *
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { MailboxPanel } from '@/features/plugins/mail/MailboxPanel';
import { canSetUp } from '@/features/plugins/panel';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import type { PluginState } from '../../../shared/plugins/state';
import { account, fromOldCore, plugin, TRANSLATIONS, WS } from './pluginsPages';

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: WS, slug: 'shop' } }),
  useCurrentWorkspace: () => ({ id: WS, slug: 'shop' }),
  useWorkspacePath: () => (path: string) => `/shop${path}`,
}));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
// A screen wide enough for the list and the open email side by side, which jsdom does not measure.
vi.mock('@/hooks/useInboxColumns', async (original) => ({
  ...(await original<typeof import('@/hooks/useInboxColumns')>()),
  useInboxColumns: () => ({ sideBySide: true, listWidth: 360, pageRef: { current: null } }),
}));
// A plain box in place of the rich editor, which jsdom cannot type into.
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({
  default: ({ value, onChange, placeholder }: { value: string; onChange: (html: string) => void; placeholder: string }) => (
    <textarea aria-label={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
// The written guide is another module's; the live piece inside it is ours.
vi.mock('@/features/plugins/SetupGuide', () => ({
  SetupGuide: ({ slots }: { slots: { connect: ReactNode } }) => <div>{slots.connect}</div>,
}));

const { clearComposerDrafts } = await import('@/lib/composerDrafts');
const { default: EmailInboxPage } = await import('@/pages/app/email/EmailInboxPage');

type Answer = { status: number; body: unknown } | 'lost';
const api = { catalog: [] as PluginCatalogItem[], sent: [] as [string, Record<string, unknown>][], answers: {} as Record<string, Answer | Promise<Answer>> };
const assign = vi.fn();

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  clearComposerDrafts();
  Object.assign(api, { catalog: [], sent: [], answers: {} });
  assign.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (init?.body) api.sent.push([pathname, JSON.parse(String(init.body)) as Record<string, unknown>]);
    const answer = await Object.entries(api.answers).find(([end]) => pathname.endsWith(end))?.[1];
    if (answer === 'lost') throw new TypeError('Failed to fetch');
    if (answer) return json(answer.body, answer.status);
    if (pathname === '/api/plugins/catalog') return json({ items: api.catalog });
    if (pathname.endsWith('/threads')) return json({ threads: [], nextBefore: null });
    return json({ ok: true });
  }));
  vi.stubGlobal('location', { ...window.location, assign });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}

function show(page: ReactNode, path = '/shop/email', locale: Locale = 'en') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
        <MemoryRouter initialEntries={[path]}>
          <Address />
          <Routes>
            <Route path="/shop/email/:threadId?" element={page} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const onChanged = vi.fn(async () => undefined);
function showPanel(id: 'gmail' | 'yahoomail', state: PluginState, over: Partial<PluginCatalogItem> = {}, { locale = 'en' as Locale, finishing = false } = {}) {
  const item = plugin(id, state, over);
  return show(<MailboxPanel workspaceId={WS} plugin={item} section="setup" canSetUp={canSetUp(item)} finishing={finishing} onChanged={onChanged} />, '/shop/email', locale);
}

const broken = (problem: string) => ({ accounts: [account({ label: 'support@example.com', problem })] });
const late = (warning: string) => ({ accounts: [account({ label: 'support@example.com', warning })] });

const { errors, mailbox: mailboxTexts, notice } = TRANSLATIONS.en.plugins;
const naming = (text: string, name = 'Yahoo Mail') => text.split('{{provider}}').join(name).split('{{name}}').join(name);

describe('MailboxPanel', () => {
  it.each([['gmail', 'Connect with Google', 'gmail'], ['yahoomail', 'Connect with Yahoo', 'yahoo']] as const)(
    '%s is connected on the provider’s own page, and comes back to the plugin',
    async (id, label, mailbox) => {
      api.answers['/oauth/start'] = { status: 200, body: { url: 'https://provider.example/consent' } };
      showPanel(id, 'setup');
      fireEvent.click(screen.getByRole('button', { name: label }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://provider.example/consent'));
      expect(api.sent).toEqual([[`/api/plugins/${mailbox}/oauth/start`, { workspace_id: WS, return_to: 'plugins' }]]);
      // The page is being left: a second press would start a second sign-in.
      expect((screen.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(true);
    },
  );

  it('a sign-in that cannot start leaves the button ready for another try', async () => {
    api.answers['/oauth/start'] = { status: 503, body: { error: 'gmail_not_configured' } };
    showPanel('gmail', 'setup');
    const button = screen.getByRole('button', { name: 'Connect with Google' }) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(true));
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(assign).not.toHaveBeenCalled();
  });

  it('a mailbox the platform has not made ready offers no dead button', () => {
    showPanel('gmail', 'unavailable');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Gmail is not ready to be connected yet')).toBeTruthy();
  });

  it('a connected mailbox names its address and leads to the Email Inbox', () => {
    showPanel('gmail', 'active', { accounts: [account({ label: 'support@example.com' })] });
    expect(screen.getByText('support@example.com')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Email Inbox' }).getAttribute('href')).toBe('/shop/email');
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });

  it('a withdrawn access is said in words, with Reconnect', () => {
    showPanel('yahoomail', 'attention', broken('yahoo_token_revoked'));
    expect(screen.getByText('Access to Yahoo Mail was withdrawn')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('yahoo_token_revoked');
  });

  it('new email that comes late is said, with Reconnect, and the mailbox stays open', () => {
    const said = naming(errors.mail_poll_failed.title);
    showPanel('yahoomail', 'active', late('mail_poll_failed'));
    expect(screen.getByText(said)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Email Inbox' })).toBeTruthy();
    cleanup();
    showPanel('yahoomail', 'paused', late('mail_poll_failed'));
    expect(screen.queryByText(said)).toBeNull();
  });

  it.each([['setup', 'Connect with Google'], ['attention', 'Reconnect']] as const)('while a sign-in is being finished no other can be started (%s)', (state, label) => {
    showPanel('gmail', state, state === 'attention' ? broken('gmail_token_revoked') : {}, { finishing: true });
    expect(screen.getByRole('button', { name: label })).toBeDisabled();
  });

  it.each(['paused', 'stopped'] as const)('%s: it can still be disconnected, after a question that says what stays', async (state) => {
    showPanel('yahoomail', state);
    expect(screen.queryByRole('link', { name: 'Open Email Inbox' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Your emails stay at Yahoo.');
    // It is off already: "switch it off instead" would send them nowhere.
    expect(dialog.textContent).not.toContain('switch it off');
    expect(api.sent).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.sent).toEqual([['/api/plugins/yahoo/disconnect', { workspace_id: WS }]]);
  });

  it('is not left behind its question when there is no connection to disconnect it over', async () => {
    onlineManager.setOnline(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    showPanel('gmail', 'active');
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it.each(['fa', 'tr'] as const)('shows no raw key in %s', (locale) => {
    for (const state of ['setup', 'attention', 'active', 'unavailable'] as const) {
      showPanel('gmail', state, state === 'attention' ? broken('gmail_token_revoked') : {}, { locale });
      expect(document.body.textContent).not.toMatch(/plugins\.\w/);
      cleanup();
    }
  });
});

const summary = { id: 't1', subject: 'Your order', participants: [{ email: 'sara@example.com' }], lastMessageAt: '2026-12-20T09:00:00Z', isRead: true, isStarred: false, lastMessageSnippet: null };
/** A message of ours that was not delivered; the server keeps why, as the worker wrote it. */
const undelivered = (deliveryError: string) => ({
  id: 'm1', externalMessageId: 'm1', direction: 'outbound', fromAddress: 'support@yahoo.com', toAddresses: [{ email: 'sara@example.com' }], ccAddresses: [], bccAddresses: [],
  textBody: 'It ships today.', htmlBody: null, snippet: null, isRead: true, deliveryStatus: 'failed', deliveryError, sentAt: '2026-12-20T09:00:00Z', attachments: [],
});

/** Writes a new email, and hands back its dialog, its text and its Send. */
async function newEmail(text: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Compose' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByPlaceholderText(/^To/), { target: { value: 'sara@example.com' } });
  fireEvent.change(within(dialog).getByPlaceholderText('Subject'), { target: { value: 'Your order' } });
  const body = within(dialog).getByLabelText('Write your message…') as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: text } });
  return { dialog, body, send: () => act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send' })); }) };
}

/** The same for a reply, in the thread that is open. */
async function replyEmail(text: string) {
  const body = await screen.findByLabelText<HTMLTextAreaElement>(TRANSLATIONS.en.emailInbox.replyPlaceholder);
  fireEvent.change(body, { target: { value: text } });
  return { body, send: () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); }) };
}

describe('the Email page', () => {
  it('without a mailbox offers those that can be connected, and comes back here', async () => {
    api.catalog = [plugin('yahoomail', 'available'), plugin('gmail', 'setup')];
    api.answers['/oauth/start'] = { status: 200, body: { url: 'https://provider.example/consent' } };
    show(<EmailInboxPage />);
    await screen.findByText('Connect your mailbox');
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Connect with Google', 'Connect with Yahoo']);
    fireEvent.click(screen.getByRole('button', { name: 'Connect with Google' }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(api.sent).toEqual([['/api/plugins/gmail/oauth/start', { workspace_id: WS }]]);
  });

  it('calls no mailbox missing while an API from before this panel answers', async () => {
    api.catalog = [fromOldCore(plugin('gmail', 'active'))];
    show(<EmailInboxPage />);
    expect(await screen.findByText(TRANSLATIONS.en.emailInbox.loadFailed)).toBeTruthy();
    expect(screen.queryByText('Connect your mailbox')).toBeNull();
  });

  it.each([
    ['its own reason each', 'locked', [naming(errors.not_configured.title, 'Gmail'), naming(notice.locked.title)]],
    ['one reason for both', 'unavailable', [naming(errors.not_configured.title, 'Gmail')]],
  ] as const)('with no mailbox that could be connected says why: %s', async (_what, yahoo, titles) => {
    api.catalog = [plugin('gmail', 'unavailable'), plugin('yahoomail', yahoo)];
    show(<EmailInboxPage />);
    await screen.findByText('Connect your mailbox');
    expect(Array.from(document.querySelectorAll('[data-plugin-notice] > div > p'), ({ textContent }) => textContent)).toEqual(titles);
  });

  it('says in words why a sign-in was refused, and forgets it in the address', async () => {
    api.catalog = [plugin('gmail', 'setup')];
    show(<EmailInboxPage />, '/shop/email?gmail=error&reason=gmail_insufficient_scope', 'fa');
    expect(await screen.findByText('یکی از دسترسی‌ها داده نشد')).toBeTruthy();
    expect(screen.getByTestId('address').textContent).toBe('/shop/email');
    expect(document.body.textContent).not.toContain('gmail_insufficient_scope');
  });

  it('finishes a sign-in with the member’s own session', async () => {
    api.catalog = [plugin('yahoomail', 'setup')];
    show(<EmailInboxPage />, '/shop/email?mail_oauth=yahoo&state=s1&code=c1');
    await waitFor(() => expect(api.sent).toContainEqual(['/api/plugins/yahoo/oauth/complete', { state: 's1', code: 'c1' }]));
    expect(screen.getByTestId('address').textContent).toBe('/shop/email');
  });

  it('offers no other sign-in between the end of one and its mailbox', async () => {
    const answer = vi.mocked(fetch).getMockImplementation();
    let arrive = null as (() => void) | null;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (api.sent.length && String(input).includes('/plugins/catalog')) await new Promise<void>((resolve) => { arrive = resolve; });
      return answer(input, init);
    });
    api.catalog = [plugin('yahoomail', 'setup')];
    show(<EmailInboxPage />, '/shop/email?mail_oauth=yahoo&state=s1&code=c1');
    await waitFor(() => expect(arrive).not.toBeNull());
    api.catalog = [plugin('yahoomail', 'active')];
    expect(screen.getByText('Connect your mailbox')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect with Yahoo' })).toBeNull();
    arrive();
    expect(await screen.findByText('No emails yet')).toBeTruthy();
  });

  it('shows the mailbox that was just connected, however slow the reading from before it is', async () => {
    const answer = vi.mocked(fetch).getMockImplementation();
    let readings = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await answer(input, init);
      if (String(input).includes('/plugins/catalog') && ++readings === 1) await new Promise((resolve) => { setTimeout(resolve, 150); });
      return response;
    });
    api.catalog = [plugin('yahoomail', 'setup')];
    api.answers['/oauth/complete'] = new Promise<Answer>((resolve) => {
      setTimeout(() => {
        api.catalog = [plugin('yahoomail', 'active')];
        resolve({ status: 200, body: { ok: true } });
      }, 50);
    });
    show(<EmailInboxPage />, '/shop/email?mail_oauth=yahoo&state=s1&code=c1');
    expect(await screen.findByText('No emails yet')).toBeTruthy();
  });

  it('takes back a refusal once the mailbox works: only the answer had been lost', async () => {
    let lose = null as ((answer: Answer) => void) | null;
    api.catalog = [plugin('yahoomail', 'setup')];
    api.answers['/oauth/complete'] = new Promise<Answer>((resolve) => { lose = resolve; });
    show(<EmailInboxPage />, '/shop/email?mail_oauth=yahoo&state=s1&code=c1');
    await screen.findByText('Connect your mailbox');
    api.catalog = [plugin('yahoomail', 'active')];
    lose?.('lost');
    expect(await screen.findByText('No emails yet')).toBeTruthy();
    expect(document.querySelector('[data-plugin-notice]')).toBeNull();
  });

  it('takes back a refusal once the mailbox works: a colleague signed in', async () => {
    const { title } = errors.mail_access_denied;
    api.catalog = [plugin('yahoomail', 'setup')];
    show(<EmailInboxPage />, '/shop/email?yahoo=error&reason=mail_access_denied');
    await screen.findByText('Connect your mailbox');
    expect(screen.getByText(naming(title))).toBeTruthy();
    api.catalog = [plugin('yahoomail', 'active')];
    fireEvent(window, new Event('visibilitychange'));
    expect(await screen.findByText('No emails yet')).toBeTruthy();
    expect(screen.queryByText(naming(title))).toBeNull();
  });

  it('a mailbox that is switched off can be switched on here, and nothing else is offered', async () => {
    api.catalog = [plugin('gmail', 'paused')];
    show(<EmailInboxPage />);
    expect(await screen.findByRole('button', { name: 'Switch on' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect with Google' })).toBeNull();
  });

  it.each([
    ['switched off', { status: 409, body: { error: 'email_not_connected' } }, 'paused', 'Yahoo Mail is switched off', 'Switch on'],
    ['taken by the plan', { status: 403, body: { error: 'Upgrade your plan', upgrade_required: true } }, 'stopped', 'Your plan no longer includes Yahoo Mail', null],
    // Not "on this plugin's page": the button stands right here.
    ['disconnected', { status: 409, body: { error: 'email_not_connected' } }, 'available', mailboxTexts.wasDisconnected, 'Reconnect'],
  ] as const)('keeps an email that is being written when its mailbox was %s meanwhile', async (_why, refusal, state, reason, remedy) => {
    api.catalog = [plugin('yahoomail', 'active', { accounts: [account({ label: 'support@yahoo.com' })] })];
    api.answers['/send'] = refusal;
    show(<EmailInboxPage />);
    const { dialog, body, send } = await newEmail('It ships today.');
    api.catalog = [plugin('yahoomail', state)];
    await send();
    // The reason stands above what was written, with what puts it right.
    expect(await within(dialog).findByText(reason)).toBeTruthy();
    if (remedy) expect(within(dialog).getByRole('button', { name: remedy })).toBeTruthy();
    expect(body.value).toBe('It ships today.');
  });

  it.each([
    ['a new email', newEmail, '', 'lost'],
    ['a reply', replyEmail, '/t1', 'lost'],
    // Core itself had no answer from the provider.
    ['a reply as well', replyEmail, '/t1', { status: 500, body: { error: 'send_outcome_unknown' } }],
  ] as const)('%s whose answer was lost: may have gone out, and is never taken for another', async (_what, written, thread, answer) => {
    const said = vi.spyOn(toast, 'error');
    const { lost, kept } = TRANSLATIONS.en.inbox.replyRefused;
    const { title, body: advice } = errors.mail_outcome_unknown;
    api.catalog = [plugin('yahoomail', 'active', { accounts: [account({ label: 'support@yahoo.com' })] })];
    api.answers['/threads/t1'] = { status: 200, body: { thread: summary, messages: [undelivered('unknown error')] } };
    api.answers['/send'] = answer;
    show(<EmailInboxPage />, `/shop/email${thread}`);
    const { body, send } = await written('It ships today.');
    await send();
    expect(said).toHaveBeenLastCalledWith(title, expect.objectContaining({ description: `${lost} ${kept} ${naming(advice)}`, position: 'top-center' }));
    expect(body.value).toBe('It ships today.');
    await send();
    delete api.answers['/send'];
    fireEvent.change(body, { target: { value: 'It ships tomorrow.' } });
    await send();
    await (await written('It ships tomorrow.')).send();
    const ids = api.sent.filter(([path]) => path.endsWith('/send')).map(([, email]) => email.client_request_id);
    // Again as it was: the same email. Edited, or written anew after it went out: another one.
    expect(ids).toHaveLength(4);
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(3);
  });

  it.each([
    ['a new email: its addresses', newEmail, '', false, TRANSLATIONS.en.emailInbox.checkAddresses],
    // Its address is the thread's, and there is nothing to type it in.
    ['a reply with a file: its files', replyEmail, '/t1', true, TRANSLATIONS.en.emailInbox.attachmentsTooLarge],
    ['a reply without one: nothing we know of', replyEmail, '/t1', false, `${errors.generic.body} (invalid_payload)`],
  ] as const)('says what to put right in an email that cannot be taken as it is: %s', async (_what, written, thread, withFile, advice) => {
    const said = vi.spyOn(toast, 'error');
    api.catalog = [plugin('gmail', 'active')];
    api.answers = {
      '/threads/t1': { status: 200, body: { thread: summary, messages: [undelivered('unknown error')] } },
      '/send': { status: 400, body: { error: 'invalid_payload' } },
    };
    const { container } = show(<EmailInboxPage />, `/shop/email${thread}`);
    const { body, send } = await written('It ships today.');
    if (withFile) fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['1'], 'invoice.pdf')] } });
    await send();
    await waitFor(() => expect(said).toHaveBeenCalled());
    const [title, options] = said.mock.lastCall;
    const notSent = `${TRANSLATIONS.en.emailInbox.sendFailed} ${TRANSLATIONS.en.inbox.replyRefused.kept}`;
    expect(`${title} ${String(options.description)}`).toContain(`${notSent} ${advice}`);
    expect(body.value).toBe('It ships today.');
  });

  it('sends to every address, whichever comma or semicolon stands between them', async () => {
    api.catalog = [plugin('yahoomail', 'active')];
    show(<EmailInboxPage />);
    const { dialog, send } = await newEmail('It ships today.');
    fireEvent.change(within(dialog).getByPlaceholderText(/^To/), { target: { value: 'a@example.com, b@example.com، c@example.com؛ d@example.com;' } });
    await send();
    const [, email] = api.sent.find(([path]) => path.endsWith('/send'));
    expect(email.to).toEqual(['a', 'b', 'c', 'd'].map((name) => `${name}@example.com`));
  });

  it.each([['is still open', true], ['gave way to another', false]] as const)('a refused reply whose email %s: says that it was not sent, and it waits at its own email', async (_what, stays) => {
    const said = vi.spyOn(toast, 'error');
    const another = { ...summary, id: 't2', subject: 'Another order' };
    let refuse: (answer: Answer) => void;
    api.catalog = [plugin('yahoomail', 'active', { accounts: [account({ label: 'support@yahoo.com' })] })];
    api.answers = {
      '/threads': { status: 200, body: { threads: [summary, another], nextBefore: null } },
      '/threads/t1': { status: 200, body: { thread: summary, messages: [undelivered('unknown error')] } },
      '/threads/t2': { status: 200, body: { thread: another, messages: [undelivered('unknown error')] } },
      '/send': new Promise((resolve) => { refuse = resolve; }),
    };
    show(<EmailInboxPage />, '/shop/email/t1');
    await (await replyEmail('It ships today.')).send();
    if (!stays) fireEvent.click(await screen.findByText('Another order'));
    await act(async () => { refuse({ status: 502, body: { error: 'email_send_failed' } }); });
    const { description } = said.mock.lastCall[1];
    expect(description).toContain(TRANSLATIONS.en.emailInbox.sendFailed);
    expect(description).toContain(TRANSLATIONS.en.inbox.replyRefused.kept);
    const reply = () => screen.findByLabelText<HTMLTextAreaElement>(TRANSLATIONS.en.emailInbox.replyPlaceholder);
    if (!stays) {
      expect((await reply()).value).toBe('');
      fireEvent.click(screen.getByText('Your order'));
    }
    await waitFor(async () => expect((await reply()).value).toBe('It ships today.'));
  });

  it.each(['gmail', 'yahoomail'] as const)('%s that lost its access and is not in the plan leads to the plans, not to a sign-in', async (id) => {
    const lost = plugin(id, 'attention', { ...broken(`${id === 'gmail' ? 'gmail' : 'yahoo'}_token_revoked`), blockedReason: 'plan_locked' });
    api.catalog = [lost];
    show(<EmailInboxPage />);
    expect((await screen.findByRole('link', { name: notice.plans })).getAttribute('href')).toBe('/shop/billing');
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    cleanup();

    show(<MailboxPanel workspaceId={WS} plugin={lost} section="setup" canSetUp={canSetUp(lost)} finishing={false} onChanged={onChanged} />);
    expect(screen.getByRole('link', { name: notice.plans })).toBeTruthy();
  });

  it('a mailbox whose new email comes late is read as before, and says so with the sign-in', async () => {
    api.catalog = [plugin('gmail', 'active', late('mail_watch_failed'))];
    show(<EmailInboxPage />);
    expect(await screen.findByText(errors.mail_watch_failed.title)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
    expect(await screen.findByText('No emails yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Compose' })).toBeEnabled();
  });

  it.each([
    ['is gone: says so, and there is nothing to retry', { status: 404, body: { error: 'email_thread_not_found' } }, TRANSLATIONS.en.emailInbox.threadNotFound, false],
    ['cannot be read now: can be tried again', { status: 502, body: { error: 'email_provider_error' } }, TRANSLATIONS.en.emailInbox.threadLoadFailed, true],
  ] as const)('an email that %s, with the way back to the list', async (_what, answer, words, retry) => {
    api.catalog = [plugin('yahoomail', 'active', { accounts: [account({ label: 'support@yahoo.com' })] })];
    api.answers['/threads/t1'] = answer;
    show(<EmailInboxPage />, '/shop/email/t1');
    expect(await screen.findByText(words)).toBeTruthy();
    expect(!!screen.queryByRole('button', { name: 'Try again' })).toBe(retry);
    fireEvent.click(screen.getByRole('button', { name: 'Back to emails' }));
    expect(screen.getByTestId('address').textContent).toBe('/shop/email');
  });

  it.each([
    ['send_outcome_unknown: an earlier attempt handed this mail over', 'unknown'],
    ['attachment_unreadable: invoice.pdf (HTTP 500)', 'file'],
    ['plugin_paused', 'paused'],
    ['plan_locked', 'plan'],
    ['unknown error', 'other'],
  ] as const)('says in words why an email of ours was not delivered: %s', async (stored, reason) => {
    const words = naming(TRANSLATIONS.en.emailInbox.notSent[reason]);
    api.catalog = [plugin('yahoomail', 'active', { accounts: [account({ label: 'support@yahoo.com' })] })];
    api.answers['/threads/t1'] = { status: 200, body: { thread: summary, messages: [undelivered(stored)] } };
    const { container } = show(<EmailInboxPage />, '/shop/email/t1');
    expect((await screen.findAllByTitle(words)).length).toBeGreaterThan(0);
    const reader = new DOMParser().parseFromString(container.querySelector('iframe')!.srcdoc, 'text/html');
    expect(reader.querySelector('.err')?.textContent).toBe(words);
    expect(screen.getByRole('button', { name: 'Star', pressed: false })).toBeTruthy();
  });
});
