/**
 * Widget → Chat tools on the page itself: when the tab is there, what the
 * page hands it (the plan, the worn template, the visitors' languages), and
 * its saves through the page's own save layer. The settings, the plan and the
 * plans on sale are read over fetch as they are; the page's other data is
 * stubbed (as in src/test/widget/widgetPageAppearance.test.tsx).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { chatControlsEn as W } from '@/i18n/chatControls';
import { clearEffectiveEntitlementsCache } from '@/hooks/useEntitlements';
import { CONTROLS_PLAN_KEYS } from '@/lib/widgetTabs';
import { WIDGET_TRANSCRIPT_EMAIL_KEY } from '../../../shared/visitorWidgetPlanKeys';
import { menu, note, part, parts, press, row, toggle } from './harness';

const WS = { id: '66666666-6666-4666-8666-666666666666', name: 'Acme', slug: 'acme' };
const server = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  /** The features of the plan; the others of the page are not named, so allowed. */
  plan: {} as Record<string, boolean>,
  onSale: [] as Array<Record<string, boolean>>,
  refuse: null as { status: number; body: Record<string, unknown> } | null,
  patches: [] as Array<Record<string, unknown>>,
  template: { id: 'default', options: {} as Record<string, unknown> },
  languages: null as Record<string, unknown> | null,
}));
const toasts = vi.hoisted(() => [] as { title?: string; description?: string }[]);

vi.mock('@/features/phone-verification/PhoneVerificationGate', () => ({ PhoneVerificationGate: ({ children }: { children: unknown }) => children }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => WS, useActiveWorkspace: () => ({ workspace: WS }), useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/features/branding/BrandingContext', () => ({ useBrandingContext: () => ({ branding: { primary_color: '#3B82F6' }, platformName: 'WebYar' }) }));
vi.mock('@/hooks/useWidgetFlows', async (original) => ({ ...(await original<object>()), useWidgetFlows: () => ({ data: undefined }) }));
vi.mock('@/hooks/useVisitorLanguages', async (original) => ({ ...(await original<object>()), useWorkspaceVisitorLanguages: () => server.languages }));
vi.mock('@/hooks/useWidgetCatalog', () => ({
  useWorkspaceWidgetCatalog: () => ({ data: undefined, refetch: vi.fn() }), effectiveWorkspaceTemplate: () => server.template, templateCardVisible: () => false,
}));
vi.mock('@/hooks/useKnowledgeBase', () => ({ useKBArticles: () => ({ data: [] }), useKBCategories: () => ({ data: [] }) }));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({ data: undefined }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ mode: 'single', allowedLocales: ['en'], canSwitchLanguage: false, currency: 'USD' }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran', isInternational: false, ready: true }), useKnownEdition: () => 'iran' }));
vi.mock('@/hooks/use-toast', () => ({ toast: (said: object) => { toasts.push(said); } }));
vi.mock('@/components/app/widget/WidgetLivePreview', () => ({ WidgetLivePreview: () => null, FAB_ICONS: { chat: '', message: '', help: '', headset: '', phone: '', sparkles: '', smile: '' } }));
vi.mock('@/components/app/widget/LauncherStylePicker', () => ({ LauncherStylePicker: () => null }));

const { default: WidgetPage } = await import('@/pages/app/WidgetPage');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function answer(url: string, init?: RequestInit): Response {
  if (url.endsWith(`/api/widget-settings/${WS.id}`)) {
    if (init?.method !== 'PATCH') return json({ settings: server.row });
    const patch = JSON.parse(String(init.body)) as Record<string, unknown>;
    server.patches.push(patch);
    if (server.refuse) return json(server.refuse.body, server.refuse.status);
    server.row = { ...server.row, ...patch };
    return json({ settings: server.row });
  }
  if (url.includes('/effective')) return json({ modules: {}, channels: {}, limits: {}, features: Object.fromEntries(Object.entries(server.plan).map(([key, value]) => [key, { value }])) });
  if (url.endsWith('/api/plans')) return json({ plans: server.onSale.map((entitlements, i) => ({ id: `plan-${i}`, slug: `plan-${i}`, name: `Plan ${i}`, entitlements })) });
  return json({}, 404);
}
const gives = (...keys: string[]) => Object.fromEntries(keys.map((key) => [key, true]));

// A busy machine draws slower than the default second.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });
beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  clearEffectiveEntitlementsCache();
  toasts.length = 0;
  Object.assign(server, {
    row: { id: 'row-1', workspace_id: WS.id, enabled: true, allowed_domains: [], locale: 'en', ...row() },
    plan: {}, onSale: [], refuse: null, patches: [], template: { id: 'default', options: {} }, languages: null,
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => answer(String(url), init)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(address = '/acme/widget') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <MemoryRouter initialEntries={[address]}>
      <QueryClientProvider client={client}><I18nProvider initialLocale="en" initialTranslations={en}><WidgetPage /></I18nProvider></QueryClientProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('tab', { name: en.widgetPage.tabs.install });
  return view;
}
const tab = () => screen.queryByRole('tab', { name: new RegExp(en.widgetPage.tabs.tools) });
const lock = () => tab()?.querySelector('[aria-label]') ?? null;

describe('the tab', () => {
  it('is there with any of its keys, after Shopping’s place and before the pre-chat form', async () => {
    server.plan = gives(CONTROLS_PLAN_KEYS[2]);
    await open();
    expect(screen.getAllByRole('tab').map((el) => el.textContent)).toEqual(
      (['appearance', 'behavior', 'smart', 'tools', 'prechat', 'availability', 'domains', 'install'] as const).map((v) => en.widgetPage.tabs[v]),
    );
    expect(lock()).toBeNull();
    fireEvent.mouseDown(tab()!, { button: 0 });
    expect(parts()).toEqual(['end']);
  });

  it('without the plan is there for what is stored, for what another plan on sale has, and by its address; else it is not', async () => {
    const first = await open();
    expect(tab()).toBeNull();
    first.unmount();

    server.onSale = [{ ai_model_choice: true }, gives(CONTROLS_PLAN_KEYS[0])];
    const sold = await open();
    await waitFor(() => expect(tab()).not.toBeNull());
    expect(lock()!.getAttribute('aria-label')).toBe(en.plan.locked.upgradeHint);
    sold.unmount();

    server.onSale = [];
    for (const kept of [{ end_chat_enabled: true }, { rating_style: 'faces' }]) {
      server.row = { ...server.row, ...row(kept as object) };
      const view = await open();
      expect(tab(), JSON.stringify(kept)).not.toBeNull();
      expect(lock(), 'no plan to go to').toBeNull();
      view.unmount();
    }

    server.row = { ...server.row, ...row() };
    await open('/acme/widget?tab=tools');
    expect(tab()!.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[data-controls-none]')!.textContent).toBe(W.none);
  });

  it('is not there for the mail parts alone while the platform mails no visitor', async () => {
    server.row = { ...server.row, transcript_email_enabled: true, rating_reminder_enabled: true };
    server.plan = gives(WIDGET_TRANSCRIPT_EMAIL_KEY);
    server.onSale = [gives(WIDGET_TRANSCRIPT_EMAIL_KEY)];
    await open();
    expect(tab()).toBeNull();
  });
});

describe('what the page hands it', () => {
  it('the worn template, its options and the languages visitors have to choose from', async () => {
    server.plan = gives(...CONTROLS_PLAN_KEYS);
    server.template = { id: 't2', options: { csat: false } };
    server.row = { ...server.row, chat_menu_enabled: true };
    const alone = await open('/acme/widget?tab=tools');
    expect(menu()).toEqual(['history', 'sound']);
    expect(note(part('menu'))).toBe(W.parts.menuOneLanguage);
    expect(document.querySelector('[data-rating-drawn]')!.getAttribute('data-rating-drawn')).toBe('faces');
    expect(note(document.querySelector('[data-controls-rating]')!)).toContain(en.widgetCatalog.options.csat);
    alone.unmount();

    server.languages = { on: true, fallback: 'en', offered: [{ id: 'en' }, { id: 'de' }] };
    await open('/acme/widget?tab=tools');
    expect(menu()).toEqual(['history', 'sound', 'language']);
  });
});

describe('a save', () => {
  it('shows at once and sends the column alone; two at once are two saves', async () => {
    server.plan = gives(...CONTROLS_PLAN_KEYS);
    await open('/acme/widget?tab=tools');
    await press(toggle('end'));
    await press(toggle('window'));
    expect([toggle('end'), toggle('window')].map((el) => el.getAttribute('aria-checked'))).toEqual(['true', 'true']);
    expect(menu()).toEqual(['window', 'end']);
    await waitFor(() => expect(server.patches).toEqual([{ end_chat_enabled: true }, { chat_window_enabled: true }]));
    await waitFor(() => expect(screen.getByText(en.widgetPage.save.saved)).not.toBeNull());
    expect(server.row).toMatchObject({ end_chat_enabled: true, chat_window_enabled: true, chat_menu_enabled: false });
  });

  it('a refused one goes back and says why in the owner’s words', async () => {
    server.plan = gives(...CONTROLS_PLAN_KEYS);
    await open('/acme/widget?tab=tools');
    const refusals: [number, Record<string, unknown>, string][] = [
      [409, { error: 'chat_controls_migration_required' }, W.errors.chat_controls_migration_required],
      [403, { error: 'visitor_email_disabled' }, W.errors.visitor_email_disabled],
      [403, { error: 'plan_upgrade_required', denied: ['widget_end_chat'] }, en.widgetPage.save.errorPlan],
      [400, { error: 'invalid_settings', issues: [{ path: 'end_chat_enabled', message: 'Expected boolean' }] }, en.widgetPage.save.errorInvalidField.replace('{{field}}', W.parts.end)],
    ];
    for (const [status, body, words] of refusals) {
      server.refuse = { status, body };
      await press(toggle('end'));
      expect(toggle('end').getAttribute('aria-checked')).toBe('true');
      await waitFor(() => expect(toasts.at(-1)?.description, String(body.error)).toBe(words));
      await waitFor(() => expect(toggle('end').getAttribute('aria-checked')).toBe('false'));
      toasts.length = 0;
    }
    expect(server.row.end_chat_enabled).toBe(false);
  });

  it('one that still waits is sent when the page is left', async () => {
    server.plan = gives(...CONTROLS_PLAN_KEYS);
    const view = await open('/acme/widget?tab=tools');
    await press(document.querySelector<HTMLElement>('[data-rating-style="numbers"]')!);
    expect(server.patches).toEqual([]);
    await act(async () => { view.unmount(); });
    expect(server.patches).toEqual([{ rating_style: 'numbers' }]);
  });
});
