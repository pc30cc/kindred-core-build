/**
 * Calls from the chat, and a screen in a call: the workspace's two switches,
 * in the two places they stand (docs/visitor-widget/P7.md §9): Widget →
 * Behavior and the call center's settings. The real pages and their data
 * hooks, over a server that keeps the contract of the settings, the plan and
 * the platform; what neither page is about here is replaced by markers.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { serve } from '../calls/fakeShareRoom';

const { WS, toast } = vi.hoisted(() => ({ WS: { id: 'ws-1', name: 'Acme', slug: 'acme' }, toast: vi.fn() }));
vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/use-toast', () => ({ toast, useToast: () => ({ toast }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => WS, useActiveWorkspace: () => ({ workspace: WS, notFound: false }), useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/features/phone-verification/PhoneVerificationGate', () => ({ PhoneVerificationGate: ({ children }: { children: unknown }) => children }));
vi.mock('@/features/branding/BrandingContext', () => ({ useBrandingContext: () => ({ branding: null, platformName: 'WebYar' }) }));
vi.mock('@/hooks/useWidgetPlatformSettings', () => ({ useWidgetPlatformPublicSettings: () => ({ data: null }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({
  usePlatformRegion: () => ({ mode: 'single', allowedLocales: ['en'], canSwitchLanguage: false, currency: 'USD' }),
}));
vi.mock('@/hooks/useEdition', () => ({
  useEdition: () => ({ edition: 'iran', isInternational: false, ready: true }), useKnownEdition: () => 'iran',
}));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/lib/workspace-departments-api', () => ({ listDepartments: async () => [] }));
vi.mock('@/features/contentTranslation/TranslateLink', () => ({ TranslateLink: () => null }));
vi.mock('@/components/app/widget/WidgetLivePreview', () => ({ WidgetLivePreview: () => <div data-stub="preview" />, FAB_ICONS: {} }));
vi.mock('@/components/app/widget/smart/SmartRulesTab', () => ({ SmartRulesTab: () => <div data-stub="smart" /> }));
vi.mock('@/components/app/widget/LauncherStylePicker', () => ({ LauncherStylePicker: () => <div data-stub="launcher" /> }));

const { default: WidgetPage } = await import('@/pages/app/WidgetPage');
const { default: CallCenterSettingsPage } = await import('@/pages/app/call-center/SettingsPage');
const { clearEffectiveEntitlementsCache } = await import('@/hooks/useEntitlements');

const W = en.widgetCalls;
const KEYS = ['widget_call_actions', 'call_screen_share'];
type Row = Record<string, unknown>;
/** The workspace's row of widget_settings; without the two columns it is from before migration 454. Null: it cannot be read. */
let row: Row | null;
/** The plan's switches that are on; null: it cannot be read. */
let plan: Record<string, boolean> | null;
/** Its modules: what a call needs besides. */
let modules: Record<string, boolean>;
/** What another plan on sale has. */
let onSale: string[];
/** The Super Admin's own switch for sharing. */
let platformShares: boolean;
let save: (patch: Row) => { status?: number; body: unknown } | Promise<{ body: unknown }>;
let server: ReturnType<typeof serve>;
let client: QueryClient;

const CENTER = {
  id: 's1', workspace_id: 'ws-1', enabled: true, public_key: 'pk', allowed_domains: [], widget_position: 'right', widget_theme: {}, widget_template_id: 'default',
  display_name: 'Support', avatar_url: null, voice_enabled: true, video_enabled: true, callback_enabled: true, pre_call_form_enabled: false, pre_call_form_schema: [],
  business_hours: {}, offline_behavior: 'show_callback', recording_enabled: false, recording_consent_required: false, operator_video_visible_to_visitor: true,
  routing_mode: 'broadcast', default_department_id: null, widget_default_locale: 'en', widget_enabled_locales: ['en'], widget_custom_texts: {},
};
const values = (on: Record<string, boolean>) => Object.fromEntries(Object.entries(on).map(([key, value]) => [key, { value }]));
const stored = (patch: Row) => { row = { ...row, ...patch }; return { body: { settings: row } }; };

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  toast.mockClear();
  clearEffectiveEntitlementsCache();
  row = { enabled: true, chat_enabled: true, allowed_domains: [], locale: 'en', call_actions_enabled: false, call_screen_share_enabled: false };
  plan = Object.fromEntries(KEYS.map((key) => [key, true]));
  modules = { call_center: true, voice_video: true };
  onSale = [];
  platformShares = true;
  save = stored;
  server = serve([
    ['GET', /^\/api\/widget-settings\/ws-1$/, () => (row ? { body: { settings: row } } : { status: 500, body: { error: 'unreadable' } })],
    ['PATCH', /^\/api\/widget-settings\/ws-1$/, ({ body }) => save(body as Row)],
    ['GET', /^\/api\/plans\/workspace\/ws-1\/effective$/, () => (plan
      ? { body: { modules: values(modules), channels: {}, limits: {}, features: values(plan) } }
      : { status: 500, body: { error: 'unreadable' } })],
    ['GET', /^\/api\/plans$/, () => ({ body: { plans: [{ id: 'p', entitlements: Object.fromEntries(onSale.map((key) => [key, true])) }] } })],
    ['GET', /^\/api\/call-center\/settings$/, () => ({ body: {
      settings: CENTER, effective: {}, recording: null, platform: { call_center_enabled: true, widget_available_locales: ['en'], screen_share_enabled: platformShares },
    } })],
  ]);
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });

async function show(page: JSX.Element, tab: string) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter>{page}</MemoryRouter></I18nProvider>
    </QueryClientProvider>,
  );
  fireEvent.mouseDown(await screen.findByRole('tab', { name: new RegExp(tab) }), { button: 0 });
  // Everything the tab reads has answered.
  await waitFor(() => expect(client.isFetching()).toBe(0));
}
const behavior = () => show(<WidgetPage />, en.widgetPage.tabs.behavior);
const channels = () => show(<CallCenterSettingsPage />, en.callCenter.settingsPage.tabs.channels);

const part = (name: 'actions' | 'share') => document.querySelector<HTMLElement>(`[data-call-part="${name}"]`);
const toggle = (name: 'actions' | 'share') => screen.queryByRole('switch', { name: W[name] }) as HTMLButtonElement | null;
const notes = (name: 'actions' | 'share') => [...part(name)!.querySelectorAll('[data-calls-note]')].map((el) => el.textContent);
const locked = () => document.querySelector('[data-locked-widget-features]');
const click = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
const saves = () => server.of('PATCH', /widget-settings/).map((asked) => asked.body);
const on = (el: HTMLElement | null) => el?.getAttribute('aria-checked') === 'true';

vi.setConfig({ testTimeout: 40_000 });
describe.each([['Widget → Behavior', behavior], ['the call center\'s settings', channels]])('in %s', (_place, open) => {
  it('each is off until it is turned on, is saved at once and by itself, and says what else it needs', async () => {
    await open();
    expect([on(toggle('actions')), on(toggle('share'))]).toEqual([false, false]);
    expect(notes('actions')).toEqual([`${W.needsWidget} ${W.install}`]);
    expect(within(part('actions')!).getByRole('link', { name: W.install }).getAttribute('href')).toBe('/acme/call-center/install');
    expect(notes('share')).toEqual([]);
    // What the switch is about is read with it.
    expect(document.getElementById(toggle('share')!.getAttribute('aria-describedby')!)!.textContent).toContain(W.shareHint);
    await click(toggle('actions')!);
    await waitFor(() => expect(on(toggle('actions'))).toBe(true));
    expect(on(toggle('share'))).toBe(false);
    await click(toggle('share')!);
    await waitFor(() => expect(on(toggle('share'))).toBe(true));
    await click(toggle('actions')!);
    await waitFor(() => expect(on(toggle('actions'))).toBe(false));
    expect(saves()).toEqual([{ call_actions_enabled: true }, { call_screen_share_enabled: true }, { call_actions_enabled: false }]);
    expect(locked()).toBeNull();
  });

  it('says that the platform has sharing off, and takes the choice all the same', async () => {
    platformShares = false;
    await open();
    expect(notes('share')).toEqual([W.platformOff]);
    expect(toggle('share')!.disabled).toBe(false);
    await click(toggle('share')!);
    await waitFor(() => expect(on(toggle('share'))).toBe(true));
  });

  it('a plan without them: another plan on sale is named with the way to it, and there is no switch', async () => {
    plan = {};
    onSale = KEYS;
    await open();
    expect(locked()!.getAttribute('data-locked-widget-features')).toBe(KEYS.join(' '));
    expect(within(locked() as HTMLElement).getByRole('link').getAttribute('href')).toBe('/acme/billing');
    expect([toggle('actions'), toggle('share')]).toEqual([null, null]);
  });

  it('with no plan on sale that has them there is no word of it', async () => {
    plan = {};
    await open();
    expect(document.body.textContent).not.toContain(W.title);
    expect(locked()).toBeNull();
    expect(document.querySelector('[data-widget-calls]')!.childElementCount).toBe(0);
  });

  it('one of the two in the plan: it is there, the other is named', async () => {
    plan = { call_screen_share: true };
    onSale = KEYS;
    await open();
    expect(toggle('share')!.disabled).toBe(false);
    expect(toggle('actions')).toBeNull();
    expect(locked()!.getAttribute('data-locked-widget-features')).toBe('widget_call_actions');
  });

  it('kept through a downgrade: said to be off for now, and may be turned off but not on again', async () => {
    plan = {};
    row = { ...row, call_actions_enabled: true, call_screen_share_enabled: true };
    await open();
    for (const name of ['actions', 'share'] as const) {
      expect(on(toggle(name))).toBe(true);
      expect(notes(name)).toEqual([W.lockedKept]);
      expect(toggle(name)!.disabled).toBe(false);
    }
    await click(toggle('share')!);
    await waitFor(() => expect(toggle('share')).toBeNull());
    expect(saves()).toEqual([{ call_screen_share_enabled: false }]);
    expect(on(toggle('actions'))).toBe(true);
  });

  it('before its columns are there it says that it is on its way, and only where the plan has it', async () => {
    row = { enabled: true, chat_enabled: true, allowed_domains: [], locale: 'en' };
    await open();
    expect(document.querySelector('[data-calls-updating]')!.textContent).toBe(W.updating);
    expect([toggle('actions'), toggle('share')]).toEqual([null, null]);
    cleanup();
    clearEffectiveEntitlementsCache();
    plan = {};
    onSale = KEYS;
    await open();
    expect(document.querySelector('[data-calls-updating], [data-widget-calls], [data-locked-widget-features]')).toBeNull();
  });

  it('a plan that cannot be read locks nothing', async () => {
    plan = null;
    await open();
    expect([toggle('actions')!.disabled, toggle('share')!.disabled]).toEqual([false, false]);
    expect(document.body.textContent).not.toContain(W.lockedKept);
  });

  it.each([
    [409, 'calls_migration_required', W.errors.calls_migration_required],
    [403, 'plan_upgrade_required', en.widgetPage.save.errorPlan],
    [503, 'entitlements_unavailable', en.widgetPage.save.errorPlanUnread],
  ])('a refused save (%i %s) is said, and the switch stays as the server has it', async (status, error, words) => {
    save = () => ({ status, body: { error } });
    await open();
    await click(toggle('share')!);
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: en.widgetPage.save.failedTitle, description: words, variant: 'destructive' }));
    await waitFor(() => expect(toggle('share')!.disabled).toBe(false));
    expect(on(toggle('share'))).toBe(false);
  });

  it('one save at a time: both wait while one is on its way', async () => {
    let answer: () => void = () => {};
    save = (patch) => new Promise((resolve) => { answer = () => resolve(stored(patch)); });
    await open();
    await click(toggle('actions')!);
    expect([toggle('actions')!.disabled, toggle('share')!.disabled]).toEqual([true, true]);
    await act(async () => { answer(); });
    await waitFor(() => expect([toggle('actions')!.disabled, toggle('share')!.disabled]).toEqual([false, false]));
    expect(on(toggle('actions'))).toBe(true);
  });
});

describe('Widget → Behavior', () => {
  it('keeps the switches outside the card a plan may lock', async () => {
    plan = { ...plan, widget_behavior: false };
    await behavior();
    expect(document.querySelector('[data-plan-read-only="widget_behavior"]')).not.toBeNull();
    expect(document.querySelector('[data-plan-read-only] [data-widget-calls]')).toBeNull();
    await click(toggle('actions')!);
    await waitFor(() => expect(on(toggle('actions'))).toBe(true));
  });

  it('a plan with a switch and not the calls behind it: what else it takes is said by its name', async () => {
    modules = {};
    await behavior();
    const needs = (feature: string) => [W.needsPlan.replace('{{feature}}', feature)];
    expect(notes('actions')).toEqual(needs('Call Center'));
    expect(notes('share')).toEqual(needs('Voice & Video'));
  });

  it('asks nothing of the call center for a workspace whose plan has no sharing', async () => {
    plan = { widget_call_actions: true };
    await behavior();
    expect(toggle('actions')).not.toBeNull();
    expect(server.of('GET', /call-center/)).toEqual([]);
  });
});

describe('the call center\'s settings', () => {
  it('says that it is saved, apart from the page\'s own changes', async () => {
    await channels();
    // A change of the page itself, waiting for its save bar.
    await click(within(screen.getByText(en.callCenter.settingsPage.voiceCalls).closest<HTMLElement>('.border-b')!).getByRole('switch'));
    const bar = () => screen.queryByRole('button', { name: en.callCenter.common.saveChanges });
    expect(bar()).not.toBeNull();
    await click(toggle('share')!);
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: en.callCenter.settingsPage.saved }));
    expect(saves()).toEqual([{ call_screen_share_enabled: true }]);
    expect(server.of('PUT', /call-center/)).toEqual([]);
    expect(bar()).not.toBeNull();
  });

  it('a workspace whose owner has no verified number: that is said, for no check stands before this page', async () => {
    save = () => ({ status: 403, body: { error: 'phone_verification_required' } });
    await channels();
    await click(toggle('actions')!);
    const description = en.phoneVerification.errors.phone_verification_required;
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: en.widgetPage.save.failedTitle, description, variant: 'destructive' }));
    expect(on(toggle('actions'))).toBe(false);
  });

  it('settings that cannot be read: said, with a way to try again, and the rest of the page works', async () => {
    const good = row;
    row = null;
    await channels();
    expect(screen.getByText(en.callCenter.settingsPage.voiceCalls)).toBeTruthy();
    expect([toggle('actions'), toggle('share')]).toEqual([null, null]);
    row = good;
    await click(screen.getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(toggle('share')).not.toBeNull());
  });
});
