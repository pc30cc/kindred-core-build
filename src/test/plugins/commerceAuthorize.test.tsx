/**
 * /commerce/authorize: the page a shop sends its owner to. Who may approve
 * and for which workspace, what the approval changes there, every way a
 * request can have ended, and that somebody who has to sign in first comes
 * back to it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { RequireAuth } from '@/features/auth/RequireAuth';
import type { PairingRequest, PairingTarget, StoreProvider } from '@/features/plugins/stores/api';
import { backToShop, leaveTo } from '@/features/plugins/stores/leave';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import CommerceAuthorizePage from '@/pages/CommerceAuthorizePage';
import ForgotPasswordPage from '@/pages/auth/ForgotPasswordPage';
import LoginPage from '@/pages/auth/LoginPage';
import SignupPage from '@/pages/auth/SignupPage';
import { TRANSLATIONS } from './pluginsPages';

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: auth.user, isLoading: false }) }));
vi.mock('@/features/plugins/stores/leave', async (original) => ({ ...(await original<typeof import('@/features/plugins/stores/leave')>()), leaveTo: vi.fn() }));

const words = TRANSLATIONS.en.commerceAuthorize;
const STATE = 'state-0123456789abcdef';
const WORDPRESS = 'https://shop.example.com/wp-admin/admin-post.php?action=webyar_wc_pairing_callback';
const CALLBACK: Record<StoreProvider, string> = {
  woocommerce: WORDPRESS,
  whmcs: 'https://my.example.com/admin/addonmodules.php?module=webyar&a=pair_callback',
  opencart: 'https://store.example.com/index.php?route=extension/webyar/module/webyar.pair',
};

type Workspace = { id: string; name: string; slug: string; owner_id: string; role?: string };
const MINE: Workspace = { id: 'w1', name: 'My shop', slug: 'my-shop', owner_id: 'me' };
const ADMIN: Workspace = { id: 'w2', name: 'Partner shop', slug: 'partner', owner_id: 'other', role: 'admin' };
const AGENT: Workspace = { id: 'w3', name: 'Not mine', slug: 'not-mine', owner_id: 'other', role: 'agent' };

let request: PairingRequest | null;
let target: PairingTarget;
let workspaces: Workspace[];
let approval: { status: number; body: unknown };
let calls: Array<{ path: string; method: string; body: { workspaceId?: string; permissions?: Record<string, boolean> } | null }>;

const asking = (provider: StoreProvider, over: Partial<PairingRequest> = {}): PairingRequest => ({
  redirectUri: CALLBACK[provider], requestedOrigin: new URL(CALLBACK[provider]).origin, providerType: provider, storeUrl: null, expired: false, used: false, ...over,
});

beforeEach(() => {
  auth.user = { id: 'me' };
  request = asking('woocommerce');
  target = { blocked: null, replaces: null, reconnects: false };
  workspaces = [MINE];
  approval = { status: 200, body: { redirectUrl: `${WORDPRESS}&code=abc`, replaces: null } };
  calls = [];
  vi.mocked(leaveTo).mockClear();
  // What these pages ask of a browser, and jsdom does not have.
  const observer = class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal('ResizeObserver', observer);
  vi.stubGlobal('IntersectionObserver', observer);
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/workspaces') return json({ workspaces });
    if (path.endsWith('/role')) return json({ role: workspaces.find(({ id }) => path.includes(`/${id}/`))?.role ?? null });
    if (path.endsWith('/commerce/connections')) return json({ entitled: true, features: { orders: false, customer_history: false }, connections: [] });
    if (path.endsWith('/approve')) return json(approval.body, approval.status);
    if (path.includes('/workspaces/')) return json(target);
    if (path.startsWith('/api/commerce/pairing/')) return request ? json(request) : json({ error: 'not_found' }, 404);
    return json({});
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}

function open(path = `/commerce/authorize?state=${STATE}`, locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/commerce/authorize" element={<RequireAuth comeBack><CommerceAuthorizePage /></RequireAuth>} />
            <Route path="/auth/login" element={<LoginPage />} />
            <Route path="/auth/signup" element={<SignupPage />} />
            <Route path="/auth/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="*" element={null} />
          </Routes>
          <Address />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const approveButton = () => screen.findByRole('button', { name: words.approve });
const approved = () => calls.find(({ path }) => path.endsWith('/approve'));

describe('approving', () => {
  it('names the shop, shares what is switched on, and goes back to the shop once', async () => {
    open();
    expect(await screen.findByText('Connect WooCommerce')).toBeInTheDocument();
    expect(screen.getByText('shop.example.com')).toBeInTheDocument();
    const button = await approveButton();
    await waitFor(() => expect(button).toBeEnabled());
    // Not in this plan: shown, and not to be pressed.
    expect(screen.getByRole('switch', { name: TRANSLATIONS.en.plugins.woocommerce.permissions.orders })).toBeDisabled();
    fireEvent.click(screen.getByRole('switch', { name: TRANSLATIONS.en.plugins.woocommerce.permissions.stock }));
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: words.approving })).toBeDisabled();
    expect(approved()?.body).toEqual({
      workspaceId: 'w1',
      permissions: { products: true, prices: true, stock: false, orders: false, order_status: false, customer_history: false, tracking: false },
    });
    expect(leaveTo).toHaveBeenCalledTimes(1);
    expect(leaveTo).toHaveBeenCalledWith(`${WORDPRESS}&code=abc`);
  });

  it('lists only the workspaces this person may manage, and asks which', async () => {
    workspaces = [AGENT, MINE, ADMIN];
    open();
    const button = await approveButton();
    expect(button).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('combobox', { name: words.workspace }), { key: 'ArrowDown' });
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['My shop', 'Partner shop']);
    fireEvent.keyDown(screen.getByRole('option', { name: 'Partner shop' }), { key: 'Enter' });
    await waitFor(() => expect(button).toBeEnabled());
    expect(calls.filter(({ path }) => path.includes(`${STATE}/workspaces/`)).map(({ path }) => path)).toEqual([`/api/commerce/pairing/${STATE}/workspaces/w2`]);
  });

  it('says which store gives way', async () => {
    target.replaces = { name: null, url: 'https://old.example.com' };
    open();
    expect((await screen.findByRole('alert')).textContent).toContain('This takes the place of old.example.com');
  });

  it('a store that was connected there before keeps its permissions', async () => {
    target.reconnects = true;
    open();
    expect(await screen.findByText(words.reconnects.title)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(await approveButton());
    await waitFor(() => expect(approved()?.body?.permissions).toEqual({}));
  });

  it('WHMCS starts with the public products only, and says so', async () => {
    request = asking('whmcs');
    open();
    expect(await screen.findByText(words.whmcsPermissions)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('a plan without stores: the reason and the way to the plans, and no approval', async () => {
    target.blocked = 'plan_locked';
    open();
    expect(await screen.findByRole('link', { name: words.plans })).toHaveAttribute('href', '/my-shop/billing');
    expect(screen.getByRole('button', { name: words.approve })).toBeDisabled();
  });

  it('a refusal is said in words and can be tried again', async () => {
    approval = { status: 500, body: { error: 'internal_error' } };
    open();
    const button = await approveButton();
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).not.toMatch(/internal_error|plugins\./);
    expect(button).toBeEnabled();
    expect(leaveTo).not.toHaveBeenCalled();
  });

  it('cancel goes back to the shop without approving', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: words.cancel }));
    expect(leaveTo).toHaveBeenCalledWith('https://shop.example.com/wp-admin/admin.php?page=webyar-woocommerce');
    expect(approved()).toBeUndefined();
  });

  it('nobody but an owner or admin can go on, and is told what to do', async () => {
    workspaces = [AGENT];
    open();
    expect(await screen.findByText(words.noWorkspace.title)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: words.approve })).toBeNull();
  });
});

describe('a request that is over', () => {
  it('no request in the link', async () => {
    open('/commerce/authorize');
    expect(await screen.findByText(words.missing.title)).toBeInTheDocument();
    expect(calls.some(({ path }) => path.includes('/pairing/'))).toBe(false);
  });

  it('unknown', async () => {
    request = null;
    open();
    expect(await screen.findByText(words.unknown.title)).toBeInTheDocument();
  });

  it('used is not called expired', async () => {
    request = asking('woocommerce', { expired: true, used: true });
    open();
    expect(await screen.findByText(words.used.title)).toBeInTheDocument();
  });

  it.each(['woocommerce', 'whmcs', 'opencart'] as const)('too late, for %s: where to start again', async (provider) => {
    request = asking(provider, { expired: true });
    open();
    fireEvent.click(await screen.findByRole('button', { name: words.back }));
    expect(leaveTo).toHaveBeenCalledWith(backToShop(provider, CALLBACK[provider], STATE, 'expired'));
    expect(screen.queryByRole('button', { name: words.approve })).toBeNull();
  });

  it('that ran out while the page was open', async () => {
    approval = { status: 400, body: { error: 'expired', message: 'pairing request expired' } };
    open();
    const button = await approveButton();
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText(words.expiredHint)).toBeInTheDocument();
  });
});

describe('the way back to the shop', () => {
  it('is our plugin’s own page, or the callback that says why', () => {
    expect(backToShop('whmcs', CALLBACK.whmcs, STATE, 'access_denied')).toBe('https://my.example.com/admin/addonmodules.php?module=webyar');
    const opencart = new URL(backToShop('opencart', CALLBACK.opencart, STATE, 'access_denied') ?? '');
    expect(opencart.searchParams.get('error')).toBe('access_denied');
    expect(opencart.searchParams.get('state')).toBe(STATE);
    expect(opencart.searchParams.has('code')).toBe(false);
    expect(backToShop('woocommerce', 'javascript:alert(1)', STATE, 'expired')).toBeNull();
  });
});

describe('signing in first', () => {
  const back = `/commerce/authorize?state=${STATE}`;
  const login = `/auth/login?redirect=${encodeURIComponent(back)}`;
  const address = () => screen.getByTestId('address').textContent;

  it('goes to the sign-in page, and comes back to this very request', async () => {
    auth.user = null;
    const page = open();
    await waitFor(() => expect(address()).toBe(login));
    page.unmount();
    auth.user = { id: 'me' };
    open(login);
    await waitFor(() => expect(address()).toBe(back));
  });

  it.each(['/auth/signup', '/auth/forgot-password'])('is not forgotten on the way through %s', async (page) => {
    auth.user = null;
    const { container } = open(login);
    const link = (to: string) => container.querySelector<HTMLAnchorElement>(`a[href^="${to}"]`);
    await waitFor(() => expect(link(page)).not.toBeNull());
    fireEvent.click(link(page));
    await waitFor(() => expect(address()).toBe(login.replace('/auth/login', page)));
    await waitFor(() => expect(link('/auth/login')).not.toBeNull());
    fireEvent.click(link('/auth/login'));
    await waitFor(() => expect(address()).toBe(login));
  });
});

describe.each(['en', 'fa', 'tr'] as const)('every word is there in %s', (locale) => {
  it.each(['woocommerce', 'whmcs', 'opencart'] as const)('%s', async (provider) => {
    request = asking(provider);
    target.replaces = { name: 'Old', url: 'https://old.example.com' };
    const { container } = open(undefined, locale);
    await screen.findByRole('button', { name: TRANSLATIONS[locale].commerceAuthorize.approve });
    await waitFor(() => expect(container.textContent).toContain('Old'));
    expect(container.textContent).not.toMatch(/commerceAuthorize\.|plugins\.[a-z]|\{\{/i);
    cleanup();
    request = asking(provider, { expired: true });
    const late = open(undefined, locale).container;
    await screen.findByText(TRANSLATIONS[locale].commerceAuthorize.expiredHint);
    expect(late.textContent).not.toMatch(/commerceAuthorize\.|\{\{/);
  });
});
