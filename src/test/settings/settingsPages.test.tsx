/**
 * Settings pages of the workspace: what each shows is what is there.
 *   - Canned responses: a word typed asks the server once, not once a letter.
 *   - Domains, privacy requests: a list that could not be read says so, never
 *     "none yet".
 *   - General: a phone number pasted with its prefix or separators is read
 *     whole, never cut into another number.
 *   - Integrations: a channel that is a plugin leads to its page.
 *   - Providers: the call permissions table is there once, and nothing is
 *     offered that the platform does not do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { PLUGIN_REGISTRY } from '../../../server/plugins/registry';

const edition = vi.hoisted(() => ({ value: 'international' as 'iran' | 'international' }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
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
vi.mock('@/hooks/useWidgetPlatformSettings', () => ({ useWidgetPlatformPublicSettings: () => ({ data: undefined }) }));
vi.mock('@/components/privacy/VisitorPrivacyCard', () => ({ VisitorPrivacyCard: () => null }));

const { default: CannedPage } = await import('@/pages/app/settings/CannedResponsesPage');
const { default: DomainsPage } = await import('@/pages/app/settings/DomainsPage');
const { default: PrivacyPage } = await import('@/pages/app/settings/PrivacyPage');
const { default: PrivacyRequestsPage } = await import('@/pages/app/PrivacyRequestsPage');
const { default: GeneralPage } = await import('@/pages/app/settings/GeneralPage');
const { default: IntegrationsPage } = await import('@/pages/app/settings/IntegrationsPage');
const { default: ProvidersPage } = await import('@/pages/app/settings/ProvidersPage');

type Answer = { status?: number; body: unknown };
let answers: Record<string, Answer>;
let requests: Array<{ method: string; url: URL; body: Record<string, unknown> | null }>;

beforeEach(() => {
  edition.value = 'international';
  answers = {};
  requests = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    requests.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const answer = answers[url.pathname] ?? { status: 404, body: { error: 'none' } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(page: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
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

describe('General: a pasted phone number', () => {
  /** What a browser does with a paste: the text is cut at maxLength before the page sees it. */
  async function paste(text: string) {
    answers['/api/workspaces/ws-1/branding'] = { body: { branding: { contact_info: {} } } };
    answers['/api/workspaces/ws-1/primary-domain'] = { body: { domain: null } };
    const view = mount(<GeneralPage />);
    await wait(20);
    const input = view.container.querySelector<HTMLInputElement>('input[type="tel"]')!;
    const cut = input.maxLength > 0 ? text.slice(0, input.maxLength) : text;
    fireEvent.change(input, { target: { value: cut } });
    fireEvent.blur(input);
    await wait(20);
    const saved = requests.find((r) => r.method === 'PATCH')?.body as { contact_info?: { phone?: string } } | undefined;
    return saved?.contact_info?.phone;
  }

  it.each(['+989123456789', '00989123456789', '+98 (0)912 345 6789', '0912 345 67 89', '9123456789'])('Iran: %s', async (text) => {
    edition.value = 'iran';
    expect(await paste(text)).toBe('09123456789');
  });

  it('International: separators do not cost the last digits', async () => {
    expect(await paste('+90 (530) 123 45 83')).toBe('+905301234583');
  });

  it('a number too short is still refused', async () => {
    edition.value = 'iran';
    expect(await paste('0912345')).toBeUndefined();
  });
});

describe('Integrations', () => {
  const channels = PLUGIN_REGISTRY.filter((p) => p.category === 'channels' && p.status === 'available').map((p) => p.id);
  const catalog = (hidden: string[] = [], soon: string[] = []) => ({
    body: {
      items: channels.filter((id) => !hidden.includes(id)).map((id) => ({
        id, slug: id, status: 'available', rolloutStatus: soon.includes(id) ? 'coming_soon' : 'stable',
      })),
    },
  });
  const nameOf = (id: string) => (en.plugins as unknown as Record<string, { name: string }>)[id].name;
  const linkOf = (id: string) => screen.queryAllByRole('link').find((a) => a.getAttribute('href') === `/acme/plugins/${id}`);

  it('every channel plugin has its name in the three languages', () => {
    for (const texts of [en, fa, tr]) {
      for (const id of channels) {
        const plugin = (texts.plugins as unknown as Record<string, { name?: string; description?: string }>)[id];
        expect(plugin?.name, id).toBeTruthy();
        expect(plugin?.description, id).toBeTruthy();
      }
    }
  });

  it('every channel plugin of the catalog leads to its page', async () => {
    answers['/api/plugins/catalog'] = catalog();
    mount(<IntegrationsPage />);
    await waitFor(() => { for (const id of channels) expect(linkOf(id)?.textContent, id).toContain(nameOf(id)); });
  });

  it('one the platform hides is not listed, one not out yet is not a link', async () => {
    answers['/api/plugins/catalog'] = catalog(['bale', 'whatsapp'], ['instagram']);
    mount(<IntegrationsPage />);
    await waitFor(() => expect(linkOf('whatsapp')).toBeUndefined());
    expect(screen.queryByText(nameOf('bale'))).toBeNull();
    expect(linkOf('instagram')).toBeUndefined();
    const soon = screen.getByText(nameOf('instagram')).closest('button')!;
    expect(within(soon).getByText(en.integrationsPage.comingSoon)).toBeTruthy();
  });

  it('without the catalog, the channels of this edition are listed', async () => {
    answers['/api/plugins/catalog'] = { status: 500, body: { error: 'x' } };
    mount(<IntegrationsPage />);
    await wait(20);
    expect(linkOf('telegram')).toBeTruthy();
    expect(linkOf('bale')).toBeUndefined();
  });
});

describe('Providers', () => {
  it('offers no webhook: nothing sends a workspace\'s events to an address of its own', async () => {
    mount(<ProvidersPage />);
    await wait(20);
    expect(screen.queryByText(/webhook/i)).toBeNull();
  });

  it('shows the call permissions of the roles once', async () => {
    const path = '/api/workspace-calls/ws-1';
    answers[`${path}/settings`] = { body: { overrides: {}, global_gates: { enabled: true }, effective: {} } };
    answers[`${path}/role-permissions`] = { body: { roles: [], permissions: [], workspace: {}, platform: {} } };
    mount(<ProvidersPage />);
    expect(await screen.findByText('Voice & Video')).toBeTruthy();
    await screen.findAllByText(/Role permissions/);
    await wait(50);
    expect(screen.getAllByText(/Role permissions/)).toHaveLength(1);
    expect(requests.filter((r) => r.url.pathname === `${path}/role-permissions`)).toHaveLength(1);
  });
});
