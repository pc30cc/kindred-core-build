/**
 * Settings pages of the workspace: what each shows is what is there.
 *   - Canned responses: a word typed asks the server once, not once a letter.
 *   - Domains, privacy requests: a list that could not be read says so, never
 *     "none yet".
 *   - General: a phone number pasted with its prefix or separators is read
 *     whole, never cut into another number.
 *     The contact fields are each kept when two are left in a row, wait for
 *     what is stored, and are not said to be shown to visitors.
 *   - Integrations: a channel that is a plugin leads to its page; "copied" is
 *     said once it is.
 *   - A change that was refused says so: canned responses, a privacy request.
 *   - Privacy: a session that ended with the account is asked for again.
 *   - Notifications: settings that could not be read are not a skeleton.
 *   - Providers: the call permissions table is there once, and nothing is
 *     offered that the platform does not do. The page is in the panel's
 *     language.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { plugin } from '../plugins/pluginsPages';
import { PLUGIN_REGISTRY } from '../../../server/plugins/registry';

const edition = vi.hoisted(() => ({ value: 'international' as 'iran' | 'international' }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast, useToast: () => ({ toast }) }));
const sonner = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: sonner }));
const refreshSession = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, refreshSession }) }));
vi.mock('@/hooks/useWorkspace', () => {
  const workspace = { id: 'ws-1', name: 'Acme', slug: 'acme' };
  return {
    useCurrentWorkspace: () => workspace,
    useActiveWorkspace: () => ({ workspace }),
    useWorkspacePath: () => (path: string) => `/acme${path}`,
  };
});
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner' }), isWorkspaceAdmin: () => true }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: edition.value, isIran: edition.value === 'iran' }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useWidgetPlatformSettings', () => ({ useWidgetPlatformPublicSettings: () => ({ data: { widget_api_base_url: 'https://api.example.com' }, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() }) }));
vi.mock('@/components/privacy/VisitorPrivacyCard', () => ({ VisitorPrivacyCard: () => null }));

const { default: CannedPage } = await import('@/pages/app/settings/CannedResponsesPage');
const { default: DomainsPage } = await import('@/pages/app/settings/DomainsPage');
const { default: PrivacyPage } = await import('@/pages/app/settings/PrivacyPage');
const { default: PrivacyRequestsPage } = await import('@/pages/app/PrivacyRequestsPage');
const { default: GeneralPage } = await import('@/pages/app/settings/GeneralPage');
const { default: IntegrationsPage } = await import('@/pages/app/settings/IntegrationsPage');
const { default: NotificationsPage } = await import('@/pages/app/settings/NotificationsPage');
const { default: ProvidersPage } = await import('@/pages/app/settings/ProvidersPage');

type Answer = { status?: number; body: unknown };
/** By path, or by method and path when a change answers otherwise than a read. */
let answers: Record<string, Answer | ((body: never) => Answer | Promise<Answer>)>;
let requests: Array<{ method: string; url: URL; body: Record<string, unknown> | null }>;

beforeEach(() => {
  edition.value = 'international';
  toast.mockReset();
  answers = {};
  requests = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ method, url, body });
    const given = answers[`${method} ${url.pathname}`] ?? answers[url.pathname] ?? { status: 404, body: { error: 'none' } };
    const answer = typeof given === 'function' ? await given(body as never) : given;
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(page: React.ReactElement, locale: 'en' | 'fa' | 'tr' = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={{ en, fa, tr }[locale]}>
        <MemoryRouter>{page}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe('Canned responses', () => {
  it('a word typed is one search', async () => {
    answers['/api/canned-responses'] = { body: { items: [] } };
    mount(<CannedPage />);
    const box = screen.getByPlaceholderText(en.canned.searchPlaceholder);
    for (const value of ['h', 'he', 'hel', 'hell', 'hello']) {
      fireEvent.change(box, { target: { value } });
    }
    const searched = () => requests.map((r) => r.url.searchParams.get('q')).filter(Boolean);
    await waitFor(() => expect(searched()).toContain('hello'));
    expect(searched()).toEqual(['hello']);
  });
});

describe('a change that was refused says so', () => {
  const refused = { status: 500, body: { error: 'x' } };
  const said = (title: string) => waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title, variant: 'destructive' })));
  const row = { id: 'c1', shortcut: 'hi', title: 'Hello', body: 'Hello there', locale: 'en', is_active: true, usage_count: 0, last_used_at: null, created_by: 'u1' };

  it('a canned response switched off', async () => {
    answers['/api/canned-responses'] = { body: { items: [row] } };
    answers['PATCH /api/canned-responses/c1'] = refused;
    mount(<CannedPage />);
    fireEvent.click(await screen.findByRole('switch'));
    await said(en.canned.updateFailed);
  });

  it('a canned response deleted: the question stays until it is gone', async () => {
    answers['/api/canned-responses'] = { body: { items: [row] } };
    answers['DELETE /api/canned-responses/c1'] = refused;
    mount(<CannedPage />);
    fireEvent.click(await screen.findByTitle(en.canned.delete));
    const confirm = () => within(screen.getByRole('alertdialog')).getByRole('button', { name: en.canned.delete });
    fireEvent.click(confirm());
    await said(en.canned.deleteFailed);
    expect(screen.getByText(en.canned.deleteTitle)).toBeTruthy();

    answers['DELETE /api/canned-responses/c1'] = { body: { ok: true } };
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(confirm());
    await waitFor(() => expect(screen.queryByText(en.canned.deleteTitle)).toBeNull());
  });

  it.each([
    ['the server failed', refused, en.settings.errors.generic],
    ['it had started', { status: 409, body: { error: 'Only pending jobs can be cancelled' } }, en.privacy.requests.cancelTooLate],
  ])('a privacy request cancelled: %s', async (_name, answer, description) => {
    const job = { id: 'j1', actor_user_id: 'u1', subject_type: 'contact', action: 'delete', status: 'pending', requested_at: null };
    answers['/api/privacy/jobs'] = { body: { jobs: [job] } };
    answers['POST /api/privacy/jobs/j1/cancel'] = answer;
    mount(<PrivacyRequestsPage />);
    fireEvent.click(await screen.findByRole('button', { name: en.common.cancel }));
    await said(en.privacy.requests.cancelFailed);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description }));
  });
});

describe('a list that could not be read', () => {
  it('Domains says so, and reads it again', async () => {
    const path = '/api/workspaces/ws-1/domains';
    answers[path] = { status: 500, body: { error: 'x' } };
    const D = en.settings.domainsPage;
    mount(<DomainsPage />);
    expect(await screen.findByText(D.loadFailed)).toBeTruthy();
    expect(screen.queryByText(D.empty)).toBeNull();

    answers[path] = { body: { domains: [{ id: 'd1', domain: 'shop.example', verified: true, is_primary: true }] } };
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText('shop.example')).toBeTruthy();
    expect(screen.queryByText(D.loadFailed)).toBeNull();
  });

  it.each([['Privacy', PrivacyPage], ['Privacy requests', PrivacyRequestsPage]])('%s says so', async (_name, Page) => {
    answers['/api/privacy/jobs'] = { status: 500, body: { error: 'x' } };
    mount(<Page />);
    expect(await screen.findByText(en.privacy.requests.loadFailed)).toBeTruthy();
    expect(screen.queryByText(en.privacy.requests.empty)).toBeNull();
  });
});

describe('Privacy: an account that was deleted', () => {
  it('the session went with it, so the page asks whose it is now', async () => {
    answers['/api/privacy/jobs'] = { status: 500, body: { error: 'x' } };
    mount(<PrivacyPage />);
    await screen.findByText(en.privacy.requests.loadFailed);
    expect(refreshSession).not.toHaveBeenCalled();
    cleanup();
    answers['/api/privacy/jobs'] = { status: 401, body: { error: 'Not authenticated' } };
    mount(<PrivacyPage />);
    await waitFor(() => expect(refreshSession).toHaveBeenCalledTimes(1));
  });
});

describe('Notifications', () => {
  it('settings that could not be read say so, and are read again', async () => {
    answers['/api/notifications/prefs'] = { status: 500, body: { error: 'x' } };
    mount(<NotificationsPage />);
    expect(await screen.findByText(en.notifications.loadFailed)).toBeTruthy();
    const reads = requests.length;
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(requests.length).toBeGreaterThan(reads));
  });
});

describe('General: the contact information', () => {
  const path = '/api/workspaces/ws-1/branding';
  let stored: Record<string, string>;
  const field = (placeholder: string) => screen.getByPlaceholderText(placeholder);
  const leave = (input: HTMLElement, value: string) => { fireEvent.change(input, { target: { value } }); fireEvent.blur(input); };

  beforeEach(() => {
    stored = { instagram: 'shop' };
    answers[`GET ${path}`] = () => ({ body: { branding: { contact_info: stored } } });
    // As the server does: the JSON column is replaced whole.
    answers[`PATCH ${path}`] = async (body: { contact_info: Record<string, string> }) => {
      await new Promise((r) => setTimeout(r, 30));
      stored = body.contact_info;
      return { body: { branding: { contact_info: stored } } };
    };
  });

  it('two fields left in a row are both kept', async () => {
    mount(<GeneralPage />);
    await waitFor(() => expect(field(en.workspaceInfo.telegramPlaceholder)).toBeEnabled());
    leave(field(en.workspaceInfo.telegramPlaceholder), 'shop_tg');
    leave(field(en.workspaceInfo.twitterPlaceholder), 'shop_x');
    await waitFor(() => expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(2));
    await wait(60);
    expect(stored).toEqual({ instagram: 'shop', telegram: 'shop_tg', twitter: 'shop_x' });
  });

  it('each refused save says so', async () => {
    answers[`PATCH ${path}`] = { status: 500, body: { error: 'x' } };
    mount(<GeneralPage />);
    await waitFor(() => expect(field(en.workspaceInfo.telegramPlaceholder)).toBeEnabled());
    leave(field(en.workspaceInfo.telegramPlaceholder), 'shop_tg');
    leave(field(en.workspaceInfo.twitterPlaceholder), 'shop_x');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
  });

  it('what is stored could not be read: nothing can be written over it', async () => {
    answers[`GET ${path}`] = { status: 500, body: { error: 'x' } };
    mount(<GeneralPage />);
    expect(await screen.findByText(en.workspaceInfo.contactLoadFailed)).toBeTruthy();
    expect(field(en.workspaceInfo.telegramPlaceholder)).toBeDisabled();
    answers[`GET ${path}`] = { body: { branding: { contact_info: stored } } };
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(field(en.workspaceInfo.instagramPlaceholder)).toHaveValue('shop'));
    expect(field(en.workspaceInfo.telegramPlaceholder)).toBeEnabled();
  });

  it('is not said to reach visitors while the widget is not given it', () => {
    expect(readFileSync('server/services/widget/configSnapshot.ts', 'utf8')).not.toContain('contact_info');
    expect(en.workspaceInfo.contactSubtitle).toContain('not shown to visitors');
    expect(fa.workspaceInfo.contactSubtitle).toContain('به بازدیدکنندگان نمایش داده نمی‌شود');
    expect(tr.workspaceInfo.contactSubtitle).toContain('ziyaretçilere gösterilmez');
  });
});

describe('General: the contact email', () => {
  const path = '/api/workspaces/ws-1/branding';
  const saved = () => requests.filter((r) => r.method === 'PATCH').map((r) => r.body);

  it('is an address or empty: anything else is not sent, and the field says why', async () => {
    answers[`GET ${path}`] = { body: { branding: { support_email: 'team@shop.test' } } };
    answers[`PATCH ${path}`] = (body: object) => ({ body: { branding: body } });
    const view = mount(<GeneralPage />);
    const input = view.container.querySelector<HTMLInputElement>('input[type="email"]')!;
    await waitFor(() => expect(input).toHaveValue('team@shop.test'));
    const leave = (value: string) => { fireEvent.change(input, { target: { value } }); fireEvent.blur(input); };

    leave('team at shop');
    expect(screen.getByRole('alert')).toHaveTextContent(en.auth.emailInvalid);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await wait(20);
    expect(saved()).toEqual([]);

    leave('help@shop.test');
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(saved()).toEqual([{ support_email: 'help@shop.test' }]));
    leave('');
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()[1]).toEqual({ support_email: null });
  });

  it('an address the server refuses is named in the panel\'s words', async () => {
    answers[`GET ${path}`] = { body: { branding: {} } };
    answers[`PATCH ${path}`] = { status: 400, body: { error: 'Invalid input', details: { support_email: ['Invalid email'] } } };
    const view = mount(<GeneralPage />);
    const input = view.container.querySelector<HTMLInputElement>('input[type="email"]')!;
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'help@shop.test' } });
    fireEvent.blur(input);
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0][0].description).toContain(en.workspaceInfo.email);
  });
});

describe('General: a pasted phone number', () => {
  /** What a browser does with a paste: the text is cut at maxLength before the page sees it. */
  async function paste(text: string) {
    answers['/api/workspaces/ws-1/branding'] = { body: { branding: { contact_info: {} } } };
    answers['/api/workspaces/ws-1/primary-domain'] = { body: { domain: null } };
    const view = mount(<GeneralPage />);
    const input = view.container.querySelector<HTMLInputElement>('input[type="tel"]')!;
    await waitFor(() => expect(input).toBeEnabled());
    const cut = input.maxLength > 0 ? text.slice(0, input.maxLength) : text;
    fireEvent.change(input, { target: { value: cut } });
    fireEvent.blur(input);
    await wait(20);
    const saved = requests.find((r) => r.method === 'PATCH')?.body as { contact_info?: { phone?: string } } | undefined;
    return saved?.contact_info?.phone;
  }

  it.each(['+989123456789', '00989123456789', '+98 (0)912 345 6789', '0098 (0)912 345 6789', '0912 345 67 89', '9123456789'])('Iran: %s', async (text) => {
    edition.value = 'iran';
    expect(await paste(text)).toBe('09123456789');
  });

  it('International: separators do not cost the last digits', async () => {
    expect(await paste('+90 (530) 123 45 83')).toBe('+905301234583');
  });

  it('a number too short is still refused', async () => {
    edition.value = 'iran';
    expect(await paste('0912345')).toBeUndefined();
    expect(screen.getByText(en.workspaceInfo.phoneInvalidIran)).toBeTruthy();
  });
});

describe('Integrations', () => {
  it('says "copied" only when the browser copied', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
    mount(<IntegrationsPage />);
    fireEvent.click(screen.getByRole('button', { name: en.integrationsPage.chatboxCta }));
    const button = within(await screen.findByRole('dialog')).getByRole('button', { name: en.common.copy });
    fireEvent.click(button);
    await waitFor(() => expect(sonner.error.mock.calls).toEqual([[en.plugins.field.copyFailed]]));
    expect(button).toHaveTextContent(en.common.copy);
    expect(button).not.toHaveTextContent(en.common.copied);

    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveTextContent(en.common.copied));
    expect(sonner.error).toHaveBeenCalledTimes(1);
  });

  const channels = PLUGIN_REGISTRY.filter((p) => p.category === 'channels' && p.status === 'available').map((p) => p.id);
  const catalog = (hidden: string[] = [], soon: string[] = []) => ({
    body: {
      items: channels.filter((id) => !hidden.includes(id)).map((id) => plugin(id, soon.includes(id) ? 'coming_soon' : 'available')),
    },
  });
  const nameOf = (id: string) => (en.plugins as unknown as Record<string, { name: string }>)[id].name;
  const linkOf = (id: string) => screen.queryAllByRole('link').find((a) => a.getAttribute('href') === `/acme/plugins/${id}`);

  it('every channel plugin has its name in the three languages', () => {
    for (const texts of [en, fa, tr]) {
      for (const id of channels) {
        const words = (texts.plugins as unknown as Record<string, { name?: string; description?: string }>)[id];
        expect(words?.name, id).toBeTruthy();
        expect(words?.description, id).toBeTruthy();
      }
    }
  });

  it('every channel plugin of the catalog leads to its page', async () => {
    edition.value = 'iran';
    answers['/api/plugins/catalog'] = catalog();
    mount(<IntegrationsPage />);
    await waitFor(() => { for (const id of channels) expect(linkOf(id)?.textContent, id).toContain(nameOf(id)); });
  });

  it('one the platform hides is not listed, one not out yet has nothing to open here', async () => {
    answers['/api/plugins/catalog'] = catalog(['bale', 'whatsapp'], ['instagram']);
    mount(<IntegrationsPage />);
    await waitFor(() => expect(linkOf('whatsapp')).toBeUndefined());
    await waitFor(() => expect(linkOf('telegram')).toBeTruthy());
    for (const id of ['bale', 'whatsapp', 'instagram']) expect(screen.queryByText(nameOf(id)), id).toBeNull();
  });

  it('without the catalog, it says so and asks again, and lists none as missing', async () => {
    answers['/api/plugins/catalog'] = { status: 500, body: { error: 'x' } };
    mount(<IntegrationsPage />);
    const again = await screen.findByRole('button', { name: en.plugins.list.retry });
    expect(linkOf('telegram')).toBeUndefined();
    answers['/api/plugins/catalog'] = catalog();
    fireEvent.click(again);
    await waitFor(() => expect(linkOf('telegram')).toBeTruthy());
    // Bale is offered in the Iranian edition only.
    expect(linkOf('bale')).toBeUndefined();
  });
});

describe('Providers', () => {
  const path = '/api/workspace-calls/ws-1';

  it.each(['fa', 'tr'] as const)('every word of the page is in the panel\'s language: %s', async (locale) => {
    const permissions = ['can_start_audio_call', 'can_manage_call_queue'];
    const cells = { can_start_audio_call: null, can_manage_call_queue: true };
    answers[`${path}/settings`] = { body: { overrides: { default_video_quality: 'auto' }, global_gates: { enabled: false }, effective: {} } };
    answers[`${path}/role-permissions`] = { body: { roles: ['owner', 'agent'], permissions, workspace: { owner: cells, agent: cells }, platform: { owner: cells, agent: cells } } };
    answers['/api/workspace-integrations/ws-1/privacy-storage'] = { body: { storage: { provider_name: 's3', config: {} } } };
    const view = mount(<ProvidersPage />, locale);
    const P = { fa, tr }[locale].settings.providersPage;
    await screen.findByText(P.permissions.title);
    await screen.findByText(P.calls.title);
    await screen.findByText(P.storage.remove);
    // What may stay as it is: names and words both languages write in Latin.
    const kept = /Amazon S[3۳]|Region|Endpoint|Bucket|Storage zone|API|HD|https?|widget/g;
    if (locale === 'fa') {
      expect(view.container.textContent!.replace(kept, '').match(/[A-Za-z]{2,}/g)).toBeNull();
    } else {
      expect(view.container.textContent!.replace(kept, '').match(/\b(the|this|and|not|allow|deny|save|remove|call|calls|video|voice|settings|on|off|platform default)\b/gi)).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: P.storage.remove }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(P.storage.removeDescription)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: P.storage.removeConfirm })).toBeTruthy();
  });

  it('a storage address that is refused says why', async () => {
    const storage = '/api/workspace-integrations/ws-1/privacy-storage';
    answers[storage] = { body: { storage: null } };
    answers[`PUT ${storage}`] = { status: 400, body: { error: 'invalid_storage_config', message: 'server words' } };
    mount(<ProvidersPage />);
    const save = await screen.findByRole('button', { name: en.settings.providersPage.storage.save });
    for (const field of ['bucket', 'access_key_id', 'secret_access_key']) {
      fireEvent.change(document.getElementById(`privacy-storage-${field}`)!, { target: { value: 'x' } });
    }
    fireEvent.click(save);
    await waitFor(() => expect(sonner.error).toHaveBeenCalledWith(
      en.settings.providersPage.saveFailed, { description: en.settings.providersPage.storage.refused },
    ));
  });

  it('offers no webhook: nothing sends a workspace\'s events to an address of its own', async () => {
    mount(<ProvidersPage />);
    await wait(20);
    expect(screen.queryByText(/webhook/i)).toBeNull();
  });

  it('shows the call permissions of the roles once', async () => {
    answers[`${path}/settings`] = { body: { overrides: {}, global_gates: { enabled: true }, effective: {} } };
    answers[`${path}/role-permissions`] = { body: { roles: [], permissions: [], workspace: {}, platform: {} } };
    mount(<ProvidersPage />);
    const P = en.settings.providersPage;
    expect(await screen.findByText(P.calls.title)).toBeTruthy();
    await screen.findAllByText(P.permissions.title);
    await wait(50);
    expect(screen.getAllByText(P.permissions.title)).toHaveLength(1);
    expect(requests.filter((r) => r.url.pathname === `${path}/role-permissions`)).toHaveLength(1);
  });
});
