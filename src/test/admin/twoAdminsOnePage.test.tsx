/**
 * Two admins with the same page open: a save carries only what was changed on
 * it, so what the other one saved meanwhile stays (Map & Geo, the platform's
 * addresses and brand, the plan editor, whose prices above all).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

type Row = Record<string, unknown>;
/** What the server holds, by the end of its address; a save is merged as the server merges it. */
let stored: Record<string, Row>;
let puts: Row[];
const PLAN = 'plan-pro';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('wy-edition', 'international');
  puts = [];
  stored = {
    map: {
      geo: { enabled: true, default_provider: 'maxmind_local', allow_centroid_fallback: true, raw_ip_retention_days: 7, auto_enrich_on_session_create: true, cache_ttl_seconds: 3600 },
      maxmind_local: { enabled: false, db_path: '', auto_reload: true, cache_ttl_seconds: 3600 },
      maxmind_update: { mode: 'manual', account_id: '', license_key: '', edition_id: 'GeoLite2-City', interval_hours: 168 },
      tiles: { provider: 'custom', url_template: 'https://tiles.example/{z}/{x}/{y}.png', attribution: '', min_zoom: 0, max_zoom: 19 },
      display: { height_px: 480, fill_viewport: false },
      behavior: { default_center_mode: 'auto', default_center_lat: 20, default_center_lng: 0, default_zoom: 2 },
      presence: {},
    },
    domains: { id: 'd', primary_domain: 'a.example', help_center_base_url: null, app_base_url: null },
    branding: { id: 'b', primary_color: '#111111', secondary_color: '#222222', default_ui_font_size: 'md' },
    plan: {
      id: PLAN, name: 'Pro', slug: 'pro', description: '', is_free: false, is_active: true, is_hidden: false, sort_order: 1, trial_days: 0,
      default_currency: 'USD', prices: { USD: { monthly: 2900, yearly: 29000 }, TRY: { monthly: 90000, yearly: 900000 } },
      entitlements: {}, limits: { max_agents: 3 }, localized: {}, ai_allowance: {},
    },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const body = init?.method === 'PUT' ? JSON.parse(String(init.body)) as Row : null;
    if (body) puts.push(body);
    if (url.endsWith('/map-geo/settings')) {
      if (body) stored.map = Object.fromEntries(Object.entries(stored.map).map(([k, v]) => [k, { ...(v as Row), ...(body[k] as Row | undefined) }]));
      return json({ settings: stored.map });
    }
    if (url.endsWith('/platform-domains')) { if (body) stored.domains = { ...stored.domains, ...body }; return json({ domains: stored.domains }); }
    if (url.endsWith('/platform-branding')) { if (body) stored.branding = { ...stored.branding, ...body }; return json({ branding: stored.branding, assets: null }); }
    if (url.endsWith('/plans/admin/all')) return json({ plans: [stored.plan] });
    if (url.endsWith(`/plans/admin/${PLAN}`)) { stored.plan = { ...stored.plan, ...body }; return json({ plan: stored.plan }); }
    if (url.endsWith('/capabilities') || url.includes('catalog')) return json({ capabilities: [] });
    return json({ issues: [], plans: [], subscriptions: [], workspaces: [], accounts: [] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (page: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter>{page}</MemoryRouter></I18nProvider>
  </QueryClientProvider>,
);
const tab = async (name: string) => fireEvent.mouseDown(await screen.findByRole('tab', { name }), { button: 0, ctrlKey: false });

describe('Map & Geo', () => {
  it('saves the field that was changed, and an edit of another tab never brings an old value back', async () => {
    const { default: MapGeoPage } = await import('@/pages/admin/MapGeoPage');
    const M = en.admin.mapGeo;
    show(<MapGeoPage />);
    await tab(M.tabs.updates);
    // The other admin, meanwhile.
    (stored.map.geo as Row).raw_ip_retention_days = 9;
    (stored.map.maxmind_update as Row).edition_id = 'GeoLite2-Country';
    fireEvent.change(await screen.findByLabelText(M.updates.intervalHours), { target: { value: '72' } });
    const save = () => fireEvent.click(screen.getByText(M.actions.save, { selector: 'button' }));
    save();
    await waitFor(() => expect(puts).toEqual([{ maxmind_update: { interval_hours: 72 } }]));
    await tab(M.tabs.geo);
    // What the other admin saved is shown now, and is not taken for an edit made here.
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(M.geo.rawIpRetentionDays).value).toBe('9'));
    expect(screen.queryByText(new RegExp(M.actions.unsaved))).toBeNull();
    fireEvent.change(screen.getByDisplayValue('3600'), { target: { value: '7200' } });
    save();
    await waitFor(() => expect(puts.at(-1)).toEqual({ geo: { cache_ttl_seconds: 7200 } }));
    expect(stored.map).toMatchObject({ geo: { raw_ip_retention_days: 9 }, maxmind_update: { edition_id: 'GeoLite2-Country' } });
  }, 20_000);

  it('a centre is a place on the earth', async () => {
    const { default: MapGeoPage } = await import('@/pages/admin/MapGeoPage');
    const M = en.admin.mapGeo;
    show(<MapGeoPage />);
    await tab(M.tabs.tiles);
    fireEvent.change(await screen.findByLabelText(M.display.defaultLat), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText(M.display.defaultLng), { target: { value: '-999' } });
    fireEvent.click(screen.getByText(M.actions.save, { selector: 'button' }));
    await waitFor(() => expect(puts).toEqual([{ behavior: { default_center_lat: 90, default_center_lng: -180 } }]));
  }, 20_000);
});

describe('Branding', () => {
  const B = en.admin.brandingPage;
  it.each([
    [B.tabs.domains, 'a.example', 'b.example', 'domains', { help_center_base_url: 'https://help.example' }, { primary_domain: 'b.example' }],
    [B.tabs.identity, '#111111', '#333333', 'branding', { secondary_color: '#444444' }, { primary_color: '#333333' }],
  ] as const)('%s: saves the field that was changed', async (name, from, to, row, theirs, mine) => {
    const { default: BrandingPage } = await import('@/pages/admin/BrandingPage');
    show(<BrandingPage />);
    await tab(name);
    const field = (await screen.findAllByDisplayValue(from)).at(-1) as HTMLElement;
    stored[row] = { ...stored[row], ...theirs };
    fireEvent.change(field, { target: { value: to } });
    fireEvent.click(screen.getAllByRole('button', { name: B.common.save })[0]);
    await waitFor(() => expect(puts).toEqual([mine]));
    expect(stored[row]).toMatchObject({ ...theirs, ...mine });
  }, 20_000);
});

describe('the plan editor', () => {
  const openPlan = async () => {
    const { default: PlansPage } = await import('@/pages/admin/PlansPage');
    show(<PlansPage />);
    await waitFor(() => expect(document.querySelector('button[aria-haspopup="dialog"]')).toBeTruthy());
    const edit = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].find((b) => !b.textContent?.trim());
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(edit);
    return screen.findByRole('dialog');
  };

  it('saves what was changed over the plan as it is stored by then: a price set meanwhile stays', async () => {
    const dialog = await openPlan();
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.plans.form.sections.pricing }));
    fireEvent.change(await waitFor(() => {
      const field = document.getElementById('plan-price-USD-yearly');
      expect(field).toBeTruthy();
      return field!;
    }), { target: { value: '300' } });
    // The other admin, meanwhile: another price, another limit, the trial.
    stored.plan = { ...stored.plan, trial_days: 5, limits: { max_agents: 8 }, prices: { USD: { monthly: 3900, yearly: 29000 }, TRY: { monthly: 95000, yearly: 900000 } } };
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.plans.form.updatePlan }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(Object.keys(puts[0])).toEqual(['prices']);
    expect(stored.plan).toMatchObject({
      trial_days: 5, limits: { max_agents: 8 },
      prices: { USD: { monthly: 3900, yearly: 30000 }, TRY: { monthly: 95000, yearly: 900000 } },
    });
  }, 20_000);

  it('what was emptied is saved empty, and a save that changes nothing sends nothing', async () => {
    stored.plan = { ...stored.plan, description: 'For teams', locked_data_retention_days: 60 };
    const update = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: en.admin.plans.form.updatePlan }));
    const dialog = await openPlan();
    fireEvent.change(within(dialog).getByDisplayValue('For teams'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByTestId('plan-locked-retention'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.plans.form.sections.pricing }));
    fireEvent.change(await waitFor(() => {
      const field = document.getElementById('plan-price-USD-monthly');
      expect(field).toBeTruthy();
      return field!;
    }), { target: { value: '' } });
    update(dialog);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(Object.keys(puts[0]).sort()).toEqual(['description', 'locked_data_retention_days', 'prices']);
    expect(puts[0]).toMatchObject({
      description: '', locked_data_retention_days: null,
      prices: { USD: { monthly: 0, yearly: 29000 }, TRY: { monthly: 90000, yearly: 900000 } },
    });
    cleanup();
    puts = [];
    update(await openPlan());
    await waitFor(() => expect(puts).toEqual([{}]));
  }, 20_000);
});
