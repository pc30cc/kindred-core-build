/**
 * The forms over the platform's stored settings (Super Admin → Branding and
 * Core settings):
 *
 *   - a first read that failed draws no form, only the error and a way to try
 *     again: a save would put the form's own defaults in the place of what is
 *     stored;
 *   - an install with no row yet still gets its form;
 *   - saving one language, or one card, keeps what was typed in the others;
 *   - what was changed while a save ran waits for its own save.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({
  down: new Set<string>(),
  settings: null as Record<string, unknown> | null,
  domains: null as Record<string, unknown> | null,
  localized: [] as Array<Record<string, unknown>>,
  puts: [] as Array<Record<string, unknown>>,
  /** Awaited before a write is answered. */
  answer: Promise.resolve(),
}));

vi.mock('@/hooks/useAdmin', () => ({
  adminFetch: vi.fn(async (path: string, options?: RequestInit) => {
    const name = path.split('/').pop() as string;
    const body = options?.body ? JSON.parse(String(options.body)) as Record<string, unknown> : null;
    if (srv.down.has(name)) throw new Error('HTTP 503');
    if (body) {
      srv.puts.push(body);
      await srv.answer;
    }
    if (name === 'platform-settings') {
      if (body) srv.settings = { ...srv.settings, ...body };
      return { settings: srv.settings };
    }
    if (name === 'platform-branding-localized') {
      if (!body) return { branding: srv.localized };
      srv.localized = srv.localized.map((r) => (r.locale === body.locale ? { ...r, ...body, updated_at: 'now' } : r));
      return { branding: srv.localized.find((r) => r.locale === body.locale) };
    }
    if (name === 'platform-domains') {
      if (body) srv.domains = { ...srv.domains, ...body };
      return { domains: srv.domains };
    }
    return { branding: null };
  }),
}));
vi.mock('@/lib/platformPublicConfig', async (orig) => ({
  ...(await orig<typeof import('@/lib/platformPublicConfig')>()),
  usePlatformPublicConfig: () => ({ data: { region: { region_mode: 'iran' }, brand_assets: null } }),
}));
const verification = vi.hoisted(() => ({ data: undefined as { readiness: { pepperConfigured: boolean } } | undefined }));
vi.mock('@/hooks/useVerificationAdmin', () => ({ useVerificationOverview: () => verification }));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined }));
vi.mock('@/i18n', () => ({
  useI18n: () => ({ locale: 'en', dir: 'ltr', t: (key: string) => key, setLocale: () => undefined }),
  useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (key: string) => key }),
}));
vi.mock('@/lib/native', () => ({ isNativePlatform: () => false, getNativePlatform: () => 'web' }));
vi.mock('@/components/admin/EmailTemplatesTab', () => ({ default: () => null }));
vi.mock('@/components/admin/BrandAssetUploads', () => ({ BrandAssetUploads: () => null }));
vi.mock('@/pages/admin/support/PlatformSupportCard', () => ({ default: () => null }));
// Native <select>s in place of Radix's, which jsdom cannot open.
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select data-testid="select" value={value} onChange={(e) => onValueChange(e.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, disabled, children }: { value: string; disabled?: boolean; children: ReactNode }) => <option value={value} disabled={disabled}>{children}</option>,
}));

const AdminBrandingPage = (await import('@/pages/admin/BrandingPage')).default;
const CoreSettingsPage = (await import('@/pages/admin/CoreSettingsPage')).default;

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const show = (page: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{page}</QueryClientProvider>,
);
const openTab = (name: string | RegExp) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0, ctrlKey: false });
const retry = () => fireEvent.click(screen.getAllByRole('button', { name: 'adminProviders.panel.retry' })[0]);
const SETTINGS_TABS = 'admin.brandingPage.settings.tabs';

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  srv.down.clear();
  srv.puts = [];
  srv.answer = Promise.resolve();
  srv.domains = null;
  srv.settings = { region_mode: 'iran', active_locales: ['fa'], default_locale: 'fa', timezone: 'Asia/Tehran', signup_enabled: true, signup_default_plan_mode: 'free' };
  srv.localized = [{ id: 'en', locale: 'en', platform_name: 'E1' }, { id: 'fa', locale: 'fa', platform_name: 'F1' }];
});

describe('a first read that failed', () => {
  it('Platform settings: the error and Retry, never the defaults', async () => {
    srv.down.add('platform-settings');
    show(<AdminBrandingPage />);
    openTab('admin.brandingPage.tabs.settings');
    expect(await screen.findByRole('alert')).toHaveTextContent('adminProviders.panel.settingsLoadFailed');
    expect(screen.queryByTestId('timezone-trigger')).toBeNull();
    srv.down.clear();
    retry();
    await screen.findByTestId('timezone-trigger');
    fireEvent.change(screen.getAllByTestId('select')[1], { target: { value: 'single_language' } }); // the language switcher
    fireEvent.click(screen.getByRole('button', { name: /common\.save/ }));
    await waitFor(() => expect(srv.puts).toHaveLength(1));
    expect(srv.puts[0]).toMatchObject({ region_mode: 'iran', active_locales: ['fa'], timezone: 'Asia/Tehran' });
  });

  it('an install with no settings row still gets the form', async () => {
    srv.settings = null;
    show(<AdminBrandingPage />);
    openTab('admin.brandingPage.tabs.settings');
    expect(await screen.findByTestId('timezone-trigger')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['identity', 'platform-branding'],
    ['uiDefaults', 'platform-branding'],
    ['domains', 'platform-domains'],
  ])('the %s tab', async (tab, read) => {
    srv.down.add(read);
    show(<AdminBrandingPage />);
    openTab(`admin.brandingPage.tabs.${tab}`);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /common\.save/ })).toBeNull();
  });

  it('the localized texts', async () => {
    srv.down.add('platform-branding-localized');
    show(<AdminBrandingPage />);
    openTab('admin.brandingPage.tabs.settings');
    await screen.findByTestId('timezone-trigger');
    openTab(`${SETTINGS_TABS}.localized`);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /saveLocale/ })).toBeNull();
  });

  it('the signup cards', async () => {
    srv.down.add('platform-settings');
    show(<CoreSettingsPage />);
    expect(await screen.findAllByRole('alert')).toHaveLength(3);
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

describe('saving one of several', () => {
  it('a language keeps the text typed in another one', async () => {
    srv.settings = { ...srv.settings, region_mode: 'multi', active_locales: ['en', 'fa'], default_locale: 'en' };
    show(<AdminBrandingPage />);
    openTab('admin.brandingPage.tabs.settings');
    await screen.findByTestId('timezone-trigger');
    openTab(`${SETTINGS_TABS}.localized`);
    fireEvent.change(await screen.findByDisplayValue('E1'), { target: { value: 'E2' } });
    openTab(/languages\.fa/);
    fireEvent.change(await screen.findByDisplayValue('F1'), { target: { value: 'F2' } });
    fireEvent.click(screen.getByRole('button', { name: /saveLocale/ }));
    await waitFor(() => expect(srv.puts).toHaveLength(1));
    expect(srv.puts[0]).toMatchObject({ locale: 'fa', platform_name: 'F2' });
    // Persian is saved, English still waits.
    await waitFor(() => expect(screen.getAllByText('admin.brandingPage.common.unsaved')).toHaveLength(1));
    openTab(/languages\.en/);
    expect(await screen.findByDisplayValue('E2')).toBeInTheDocument();
  });

  it('a signup card keeps the choice made in another one', async () => {
    show(<CoreSettingsPage />);
    fireEvent.click(await screen.findByRole('switch'));
    const plan = screen.getAllByTestId('select').at(-1) as HTMLSelectElement;
    fireEvent.change(plan, { target: { value: 'trial' } });
    const saves = () => screen.getAllByRole('button', { name: /common\.save/ });
    fireEvent.click(saves()[2]);
    await waitFor(() => expect(srv.puts).toEqual([{ signup_default_plan_mode: 'trial' }]));
    await waitFor(() => expect(saves()[2]).toBeDisabled());
    expect(plan.value).toBe('trial');
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(saves()[0]);
    await waitFor(() => expect(srv.puts.at(-1)).toEqual({ signup_enabled: false }));
  });
});

describe('the sign-up code', () => {
  const GENERAL = 'admin.brandingPage.settings.general';
  it.each([[undefined, false], [{ readiness: { pepperConfigured: true } }, false], [{ readiness: { pepperConfigured: false } }, true]])(
    'is offered unless the server cannot make one (%j)', async (data, off) => {
      verification.data = data;
      show(<CoreSettingsPage />);
      expect((await screen.findByText<HTMLOptionElement>(`${GENERAL}.signupMethodOtp`, { selector: 'option' })).disabled).toBe(off);
      expect(screen.queryByText(`${GENERAL}.signupMethodOtpUnavailable`) !== null).toBe(off);
    });
});

describe('a change made while a save runs', () => {
  const holdAnswer = () => {
    let release = () => {};
    srv.answer = new Promise<void>((done) => { release = done; });
    return () => release();
  };
  const save = () => screen.getByRole('button', { name: /common\.save/ });

  it('Platform settings', async () => {
    show(<AdminBrandingPage />);
    openTab('admin.brandingPage.tabs.settings');
    await screen.findByTestId('timezone-trigger');
    const switcher = () => screen.getAllByTestId('select')[1] as HTMLSelectElement;
    fireEvent.change(switcher(), { target: { value: 'single_language' } });
    const release = holdAnswer();
    fireEvent.click(save());
    await waitFor(() => expect(srv.puts).toHaveLength(1));
    fireEvent.change(switcher(), { target: { value: 'multi_language' } });
    release();
    await waitFor(() => expect(srv.settings?.site_mode).toBe('single_language'));
    await new Promise((done) => setTimeout(done, 50));
    expect(switcher().value).toBe('multi_language');
    expect(save()).toBeEnabled();
    fireEvent.click(save());
    await waitFor(() => expect(srv.settings?.site_mode).toBe('multi_language'));
    await waitFor(() => expect(save()).toBeDisabled());
  });

  it('Domain URLs', async () => {
    srv.domains = { id: 'd', primary_domain: 'a.example' };
    show(<AdminBrandingPage />);
    openTab('admin.brandingPage.tabs.domains');
    const field = await screen.findByDisplayValue('a.example');
    fireEvent.change(field, { target: { value: 'b.example' } });
    const release = holdAnswer();
    fireEvent.click(save());
    await waitFor(() => expect(srv.puts).toHaveLength(1));
    fireEvent.change(field, { target: { value: 'c.example' } });
    release();
    await waitFor(() => expect(srv.domains?.primary_domain).toBe('b.example'));
    await new Promise((done) => setTimeout(done, 50));
    expect(field).toHaveValue('c.example');
    expect(save()).toBeEnabled();
  });
});

describe('the localized text tab', () => {
  it('opens on an active language', async () => {
    show(<AdminBrandingPage />);
    openTab('admin.brandingPage.tabs.settings');
    await screen.findByTestId('timezone-trigger');
    openTab(`${SETTINGS_TABS}.localized`);
    expect(await screen.findByDisplayValue('F1')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('E1')).toBeNull();
  });
});
