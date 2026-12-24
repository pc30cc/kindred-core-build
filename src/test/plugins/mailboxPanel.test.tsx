/**
 * The connection of Gmail and Yahoo Mail: on the plugin's page
 * (MailboxPanel) and on the Email page, both from the plugins' catalogue.
 *
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { MailboxPanel } from '@/features/plugins/mail/MailboxPanel';
import { canSetUp } from '@/features/plugins/panel';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import type { PluginState } from '../../../shared/plugins/state';
import { account, plugin, TRANSLATIONS, WS } from './pluginsPages';

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: WS, slug: 'shop' } }),
  useCurrentWorkspace: () => ({ id: WS, slug: 'shop' }),
  useWorkspacePath: () => (path: string) => `/shop${path}`,
}));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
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

const { default: EmailInboxPage } = await import('@/pages/app/email/EmailInboxPage');

const api = { catalog: [] as PluginCatalogItem[], sent: [] as [string, Record<string, unknown>][], answers: {} as Record<string, { status: number; body: unknown }> };
const assign = vi.fn();

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  Object.assign(api, { catalog: [], sent: [], answers: {} });
  assign.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (init?.body) api.sent.push([pathname, JSON.parse(String(init.body)) as Record<string, unknown>]);
    const answer = Object.entries(api.answers).find(([end]) => pathname.endsWith(end))?.[1];
    if (answer) return json(answer.body, answer.status);
    if (pathname === '/api/plugins/catalog') return json({ items: api.catalog });
    if (pathname.endsWith('/threads')) return json({ threads: [], nextBefore: null });
    return json({ ok: true });
  }));
  vi.stubGlobal('location', { ...window.location, assign });
});
afterEach(() => {
  cleanup();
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
function showPanel(id: 'gmail' | 'yahoomail', state: PluginState, over: Partial<PluginCatalogItem> = {}, locale: Locale = 'en') {
  const item = plugin(id, state, over);
  return show(<MailboxPanel workspaceId={WS} plugin={item} section="setup" canSetUp={canSetUp(item)} onChanged={onChanged} />, '/shop/email', locale);
}

const broken = (problem: string) => ({ accounts: [account({ label: 'support@example.com', problem })] });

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

  it.each(['fa', 'tr'] as const)('shows no raw key in %s', (locale) => {
    for (const state of ['setup', 'attention', 'active', 'unavailable'] as const) {
      showPanel('gmail', state, state === 'attention' ? broken('gmail_token_revoked') : {}, locale);
      expect(document.body.textContent).not.toMatch(/plugins\.\w/);
      cleanup();
    }
  });
});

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

  it('a mailbox that is switched off can be switched on here, and nothing else is offered', async () => {
    api.catalog = [plugin('gmail', 'paused')];
    show(<EmailInboxPage />);
    expect(await screen.findByRole('button', { name: 'Switch on' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect with Google' })).toBeNull();
  });

  it.each([
    ['switched off', { status: 409, body: { error: 'email_not_connected' } }, 'paused', 'Yahoo Mail is switched off', 'Switch on'],
    ['taken by the plan', { status: 403, body: { error: 'Upgrade your plan', upgrade_required: true } }, 'stopped', 'Your plan no longer includes Yahoo Mail', null],
  ] as const)('keeps an email that is being written when its mailbox was %s meanwhile', async (_why, refusal, state, reason, remedy) => {
    api.catalog = [plugin('yahoomail', 'active', { accounts: [account({ label: 'support@yahoo.com' })] })];
    api.answers['/send'] = refusal;
    show(<EmailInboxPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Compose' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByPlaceholderText(/^To/), { target: { value: 'sara@example.com' } });
    fireEvent.change(within(dialog).getByPlaceholderText('Subject'), { target: { value: 'Your order' } });
    const body = within(dialog).getByLabelText('Write your message…') as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: 'It ships today.' } });
    api.catalog = [plugin('yahoomail', state)];
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send' })); });
    // The reason stands above what was written, with what puts it right.
    expect(await within(dialog).findByText(reason)).toBeTruthy();
    if (remedy) expect(within(dialog).getByRole('button', { name: remedy })).toBeTruthy();
    expect(body.value).toBe('It ships today.');
  });
});
