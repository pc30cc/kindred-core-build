/**
 * Widget → Appearance: "Fill with examples", the topics' options, the home
 * cards and the measured reply time, wired to the page's one draft
 * (docs/visitor-widget/P1.md §3 to §5). Nothing of the examples reaches the
 * server before Save; a list that is not valid stays out of it; the preview
 * gets what visitors would.
 *
 * WidgetPage itself, its data hooks stubbed; every save goes through the
 * page's real draft layer to a recorded PATCH.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { widgetStarterPreset } from '../../../shared/widgetStarterPresets';
import { VISITOR_WIDGET_PLAN } from './visitorWidgetPlan';

const WS = { id: '11111111-1111-4111-8111-111111111111', name: 'Acme', slug: 'acme' };
const state = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  features: {} as Record<string, { value: unknown }>,
  welcome: {} as Record<string, unknown>,
  estimate: { sample: 64, minSample: 20, windowDays: 28, minutes: 10, reason: 'ok' } as Record<string, unknown>,
  estimateAsked: false,
  planUnread: false,
  /** Some plan that can be bought has every switch of the visitor-widget work. */
  onSale: true,
  catalog: undefined as Record<string, unknown> | undefined,
  articles: [] as Array<Record<string, unknown>>,
  patches: [] as Array<Record<string, unknown>>,
  previewProps: null as Record<string, unknown> | null,
}));

vi.mock('@/features/phone-verification/PhoneVerificationGate', () => ({ PhoneVerificationGate: ({ children }: { children: unknown }) => children }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => WS,
  useActiveWorkspace: () => ({ workspace: WS }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/useWidgetSettings', async (orig) => ({
  ...(await orig<object>()),
  useWidgetSettings: () => ({ data: state.row, isLoading: false }),
  useUpdateWidgetSettings: () => {
    const save = async (patch: Record<string, unknown>) => { state.patches.push(patch); return { ...state.row, ...patch }; };
    return { mutateAsync: save, mutate: save };
  },
  useWidgetWelcome: () => ({ data: state.welcome }),
  useUploadWidgetFabImage: () => ({ mutateAsync: vi.fn() }),
  useRemoveWidgetFabImage: () => ({ mutateAsync: vi.fn() }),
  useWidgetAvailabilityNow: () => ({ data: { state: 'online', offline_mode: 'capture_message' } }),
}));
vi.mock('@/hooks/useWidgetFirstImpression', async (orig) => ({
  ...(await orig<object>()),
  useWidgetReplyEstimate: (_ws: string, enabled: boolean) => { state.estimateAsked = enabled; return { data: enabled ? state.estimate : undefined, isError: false }; },
}));
vi.mock('@/hooks/useEntitlements', () => ({
  useWorkspaceEffectiveEntitlements: () => (state.planUnread
    ? { data: null, loading: false, error: 'HTTP 503', reload: vi.fn() }
    : { data: { features: state.features, modules: {}, limits: {} }, loading: false, error: null, reload: vi.fn() }),
}));
vi.mock('@/features/branding/BrandingContext', () => ({ useBrandingContext: () => ({ branding: { primary_color: '#3B82F6' }, platformName: 'Acme' }) }));
vi.mock('@/hooks/usePlans', async (orig) => ({
  ...(await orig<object>()),
  usePlans: () => ({ data: [{ entitlements: Object.fromEntries(Object.keys(VISITOR_WIDGET_PLAN).map((k) => [k, state.onSale])) }] }),
}));
vi.mock('@/hooks/useWidgetPlatformSettings', () => ({ useWidgetPlatformPublicSettings: () => ({ data: null }) }));
vi.mock('@/hooks/useWidgetCatalog', async (orig) => ({
  ...(await orig<object>()),
  useWorkspaceWidgetCatalog: () => ({ data: state.catalog, refetch: vi.fn() }),
}));
vi.mock('@/hooks/useKnowledgeBase', async (orig) => ({
  ...(await orig<object>()),
  useKBArticles: (_ws: string, locale?: string) => ({ data: locale ? state.articles.filter((a) => a.locale === locale) : state.articles, isError: false }),
  useKBCategories: () => ({ data: [] }),
}));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/hooks/useWorkspaceDomains', () => ({ useWorkspaceDomains: () => ({ data: [] }) }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({ data: undefined }) }));
vi.mock('@/hooks/useWidgetIdentity', () => ({ useWidgetPrechatSettings: () => ({ data: undefined }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({
  usePlatformRegion: () => ({ mode: 'single', allowedLocales: ['en'], canSwitchLanguage: false, currency: 'USD' }),
}));
vi.mock('@/hooks/useEdition', () => ({
  useEdition: () => ({ edition: 'international', isInternational: true, ready: true }),
  useKnownEdition: () => 'international',
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/components/app/widget/WidgetLivePreview', () => ({
  WidgetLivePreview: (props: Record<string, unknown>) => { state.previewProps = props; return <div data-stub="preview" />; },
  FAB_ICONS: { chat: '', message: '', help: '', headset: '', phone: '', sparkles: '', smile: '' },
}));
vi.mock('@/components/app/widget/smart/SmartRulesTab', () => ({ SmartRulesTab: () => <div data-stub="smart" /> }));
vi.mock('@/components/app/widget/PrechatSection', () => ({ PrechatSection: () => <div data-stub="prechat" /> }));
vi.mock('@/components/app/widget/LauncherStylePicker', () => ({ LauncherStylePicker: () => <div data-stub="launcher" /> }));

const { default: WidgetPage } = await import('@/pages/app/WidgetPage');

const T = en.widgetCatalog.workspace;
const PRESET = widgetStarterPreset('international', 'en');
const catalog = (extra: object = {}) => ({
  edition: 'international', ready: true, defaultId: 't2-intl',
  templates: [{ id: 'intl', name: null, isDefault: false, options: {} }, { id: 't2-intl', name: null, isDefault: true, options: {} }],
  selectedId: null, selectedOptions: {}, selectedUnavailable: false, effectiveId: 't2-intl', effectiveOptions: {},
  planAllowsChoice: true, canChoose: true, starterExamples: true, ...extra,
});

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});
beforeEach(() => {
  state.row = {
    enabled: true, chat_enabled: true, kb_enabled: true, allowed_domains: [], allow_subdomains: false, locale: 'en', primary_color: null,
    welcome_message: null, brand_name: null, reply_time_text: null, widget_template_id: null, widget_template_options: {},
    home_cards: [], reply_time_estimate_enabled: false,
  };
  state.features = Object.fromEntries(['widget_appearance', 'widget_reply_time_text', 'knowledge_base', ...Object.keys(VISITOR_WIDGET_PLAN)].map((k) => [k, { value: true }]));
  state.welcome = { default_text: 'Hello!', ai_greeting: false, ai_answers: false };
  state.catalog = catalog();
  state.articles = [];
  state.patches = [];
  state.previewProps = null;
  state.estimateAsked = false;
  state.planUnread = false;
  state.onSale = true;
});
afterEach(cleanup);

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en" initialTranslations={en}><WidgetPage /></I18nProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
async function settle(ms = 700) { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); }
/** What a paste does in a browser: the field's own maxLength cuts it (jsdom does not). */
const paste = (field: HTMLElement, text: string) => {
  const max = (field as HTMLInputElement).maxLength;
  fireEvent.change(field, { target: { value: max >= 0 ? text.slice(0, max) : text } });
};
/** A real address, longer than a link may be (300 characters). */
const LONG = `https://example.com/book?token=${'a'.repeat(310)}`;
const shown = () => (state.previewProps!.templateOptions as { topics?: unknown }).topics;
const fillButton = () => document.querySelector<HTMLButtonElement>('[data-fill-examples]');
const topicLabel = (n: number) => screen.getByLabelText(en.widgetCatalog.options.topicLabel.replace('{{n}}', String(n))) as HTMLInputElement;

describe('Fill with examples', () => {
  it('fills the draft and the preview; nothing is saved until Save, not even after an edit', async () => {
    mount();
    fireEvent.click(fillButton()!);
    expect(document.querySelector('[data-examples-pending]')!.textContent).toContain(T.examplesReady);
    expect(shown()).toEqual(PRESET.topics);
    expect(topicLabel(1).value).toBe(PRESET.topics[0].label);
    fireEvent.change(topicLabel(1), { target: { value: 'Prices' } });
    await settle();
    expect(state.patches).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: T.examplesSave }));
    await settle(50);
    expect(state.patches).toEqual([{ widget_template_options: { topics: [{ ...PRESET.topics[0], label: 'Prices' }, ...PRESET.topics.slice(1)], askExamples: PRESET.askExamples } }]);
    expect(document.querySelector('[data-examples-pending]')).toBeNull();
  });

  it('asks before it replaces rows; Undo puts them back, and nothing was sent', async () => {
    const own = { topics: [{ label: 'Orders', icon: 'box' }], csat: false };
    state.row.widget_template_options = own;
    mount();
    fireEvent.click(fillButton()!);
    expect(screen.getByRole('alertdialog').textContent).toContain(T.examplesConfirm);
    fireEvent.click(screen.getByRole('button', { name: T.examplesCancel }));
    expect(topicLabel(1).value).toBe('Orders');
    fireEvent.click(fillButton()!);
    fireEvent.click(screen.getByRole('button', { name: T.examplesReplace }));
    await waitFor(() => expect(shown()).toEqual(PRESET.topics));
    expect((state.previewProps!.templateOptions as { csat: boolean }).csat).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: T.examplesUndo }));
    expect(shown()).toEqual(own.topics);
    await settle();
    expect(state.patches).toEqual([]);
  });

  it('a template without example questions gets topics only', async () => {
    state.row.widget_template_id = 'intl';
    mount();
    fireEvent.click(fillButton()!);
    fireEvent.click(screen.getByRole('button', { name: T.examplesSave }));
    await settle(50);
    expect(state.patches).toEqual([{ widget_template_options: { topics: PRESET.topics } }]);
  });

  it('Template 1 gets the topics on its home too; it had none there before', async () => {
    state.catalog = catalog({ templates: [{ id: 't1-intl', name: null, isDefault: true, options: {} }], defaultId: 't1-intl', effectiveId: 't1-intl' });
    mount();
    expect(state.previewProps!.templateOptions).not.toMatchObject({ homeTopics: true });
    fireEvent.click(fillButton()!);
    fireEvent.click(screen.getByRole('button', { name: T.examplesSave }));
    await settle(50);
    expect(state.patches).toEqual([{ widget_template_options: { topics: PRESET.topics, homeTopics: true } }]);
  });

  it('is offered in the platform\'s own workspace only', () => {
    state.catalog = catalog({ starterExamples: undefined });
    mount();
    expect(document.querySelector('[data-tpl-card]')).not.toBeNull();
    expect(fillButton()).toBeNull();
  });
});

describe('a topic with a page', () => {
  it('an address that is not one yet is never sent; the corrected one is', async () => {
    state.row.widget_template_options = { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link' }] };
    mount();
    const url = () => screen.getByLabelText('Page address of topic 1');
    fireEvent.change(url(), { target: { value: 'https:/' } });
    await settle();
    expect(state.patches).toEqual([]);
    expect(document.querySelector('[data-options-unsaved]')!.textContent).toBe(T.optionsNotSaved);
    // The preview keeps the chip meanwhile, as the way to the team.
    expect(shown()).toEqual([{ label: 'Book a demo', icon: 'clock', kind: 'link' }]);
    fireEvent.change(url(), { target: { value: 'https://example.com/demo' } });
    await settle();
    expect(state.patches).toEqual([{ widget_template_options: { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link', url: 'https://example.com/demo' }] } }]);
    expect(document.querySelector('[data-options-unsaved]')).toBeNull();
  });

  it('a longer address is kept whole and refused, never cut into another one and saved', async () => {
    state.row.widget_template_options = { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link' }] };
    mount();
    const url = screen.getByLabelText('Page address of topic 1') as HTMLInputElement;
    paste(url, LONG);
    await settle();
    expect(url.value).toBe(LONG);
    expect(document.getElementById(url.getAttribute('aria-describedby')!)!.textContent).toContain('300');
    expect(state.patches).toEqual([]);
  });

  it('the preview knows whether the AI answers visitors', () => {
    mount();
    expect(state.previewProps!.aiAnswers).toBe(false);
    cleanup();
    state.welcome = { default_text: 'Hello!', ai_greeting: false, ai_answers: true };
    mount();
    expect(state.previewProps!.aiAnswers).toBe(true);
  });
});

describe('the booking link', () => {
  const B = en.widgetCatalog.booking;
  const booking = (extra: object = {}) => ({ booking: { ready: true, brandUrl: null, departments: [], ...extra } });
  const books = { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link', booking: true }] };
  const field = () => screen.queryByLabelText(B.label) as HTMLInputElement | null;
  const previewUrl = () => (state.previewProps!.settings as { booking_url: unknown }).booking_url;

  it('its field shows while a topic books a time; only a full https address is sent, an emptied one as none', async () => {
    state.row.booking_url = null;
    state.row.widget_template_options = books;
    state.catalog = catalog(booking());
    mount();
    fireEvent.change(field()!, { target: { value: 'http://example.com/book' } });
    await settle();
    expect(state.patches).toEqual([]);
    expect(field()!.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(field()!.getAttribute('aria-describedby')!)!.textContent).toBe(B.errors.invalid_booking_url);
    expect(previewUrl()).toBeNull();
    fireEvent.change(field()!, { target: { value: 'https://example.com/book' } });
    await settle();
    expect(state.patches).toEqual([{ booking_url: 'https://example.com/book' }]);
    expect(previewUrl()).toBe('https://example.com/book');
    fireEvent.change(field()!, { target: { value: '' } });
    await settle();
    expect(state.patches.at(-1)).toEqual({ booking_url: null });
  });

  it('a longer address is kept whole and refused, never cut into another one and saved', async () => {
    state.row.booking_url = null;
    state.row.widget_template_options = books;
    state.catalog = catalog(booking());
    mount();
    paste(field()!, LONG);
    await settle();
    expect(field()!.value).toBe(LONG);
    expect(field()!.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(field()!.getAttribute('aria-describedby')!)!.textContent).toContain('300');
    expect(state.patches).toEqual([]);
  });

  it('no topic that books: no field; a server without the column or without booking: neither', () => {
    state.catalog = catalog(booking());
    mount();
    expect(field()).toBeNull();
    cleanup();
    state.row.widget_template_options = books;
    for (const extra of [booking({ ready: false }), {}]) {
      state.catalog = catalog(extra);
      mount();
      expect(field()).toBeNull();
      expect(previewUrl()).toBeNull();
      cleanup();
    }
  });

  it('the brand\'s link is used in the platform\'s own workspace, after the workspace\'s own', () => {
    state.row.widget_template_options = books;
    state.catalog = catalog(booking({ brandUrl: 'https://brand.example.com/demo' }));
    mount();
    expect(document.querySelector('[data-booking-link]')!.textContent).toContain('The brand’s link is used: brand.example.com.');
    expect(previewUrl()).toBe('https://brand.example.com/demo');
    cleanup();
    state.row.booking_url = 'https://example.com/book';
    mount();
    expect(previewUrl()).toBe('https://example.com/book');
  });
});

describe('home cards', () => {
  const card = { id: 'a', type: 'contact', title: { en: 'Ask us' } };

  it('a valid list is saved on its own; one with an unfinished card is not, and shows in the preview', async () => {
    state.row.home_cards = [card];
    mount();
    const title = () => screen.getByLabelText(en.homeCards.fields.title);
    fireEvent.change(title(), { target: { value: '' } });
    await settle();
    expect(state.patches).toEqual([]);
    expect(document.querySelector('[data-cards-unsaved]')).not.toBeNull();
    fireEvent.change(title(), { target: { value: 'Talk to us' } });
    await settle();
    expect(state.patches).toEqual([{ home_cards: [{ ...card, title: { en: 'Talk to us' } }] }]);
    expect((state.previewProps!.settings as { home_cards: unknown }).home_cards).toEqual([{ ...card, title: { en: 'Talk to us' } }]);
    expect(state.previewProps!.workspaceId).toBe(WS.id);
  });

  it('a plan without them: no editor without cards, a read-only one with them, none in the preview', () => {
    state.features.widget_home_cards = { value: false };
    mount();
    expect(document.querySelector('[data-home-cards-editor]')).toBeNull();
    cleanup();
    state.row.home_cards = [card];
    mount();
    expect(screen.getByText(en.homeCards.notes.locked)).toBeTruthy();
    expect((state.previewProps!.settings as { home_cards: unknown }).home_cards).toEqual([]);
  });

  it('a server without the migration has neither the cards nor the measured time', () => {
    delete state.row.home_cards;
    delete state.row.reply_time_estimate_enabled;
    mount();
    expect(document.querySelector('[data-home-cards-editor]')).toBeNull();
    expect(document.querySelector('[data-reply-estimate]')).toBeNull();
    expect(state.estimateAsked).toBe(false);
  });

  it('the article a card names reaches the preview; locked ones do not count as readable', () => {
    state.articles = [
      { slug: 'install', title: 'Install', excerpt: null, content: 'x', locale: 'en' },
      { slug: 'hidden', title: 'Hidden', excerpt: null, content: 'x', locale: 'en', locked: true },
    ];
    state.row.home_cards = [{ id: 'a', type: 'article', slug: 'install' }];
    mount();
    expect(state.previewProps!.cardArticles).toEqual([{ slug: 'install', title: 'Install', excerpt: null, content: 'x' }]);
    expect(state.previewProps!.kbTotal).toBe(1);
  });
});

describe('the measured reply time', () => {
  it('turned on: saved at once, and the preview says the figure; the owner\'s own text wins', async () => {
    mount();
    expect(document.querySelector('[data-reply-estimate-now]')!.textContent).toContain('about 10 minutes, from 64 conversations');
    expect(state.previewProps!.replyMinutes).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: en.replyEstimate.label }));
    await settle(50);
    expect(state.patches).toEqual([{ reply_time_estimate_enabled: true }]);
    expect(state.previewProps!.replyMinutes).toBe(10);
    cleanup();
    state.row.reply_time_text = 'Back in 5';
    state.row.reply_time_estimate_enabled = true;
    mount();
    expect(state.previewProps!.replyMinutes).toBeNull();
    expect(document.querySelector('[data-reply-estimate-now]')!.textContent).toBe(en.replyEstimate.ownText);
  });

  it('too few conversations: no figure', () => {
    state.row.reply_time_estimate_enabled = true;
    state.estimate = { sample: 3, minSample: 20, windowDays: 28, minutes: null, reason: 'too_few' };
    mount();
    expect(state.previewProps!.replyMinutes).toBeNull();
    state.estimate = { sample: 64, minSample: 20, windowDays: 28, minutes: 10, reason: 'ok' };
  });
});

describe('what the plan does not give', () => {
  const locked = () => document.querySelector('[data-locked-widget-features]')?.getAttribute('data-locked-widget-features')?.split(' ') ?? [];
  const without = (...keys: string[]) => { for (const key of keys) state.features[key] = { value: false }; };

  it('a plan that could not be read is not called one without them: nothing is locked, the server decides', () => {
    state.row.home_cards = [{ id: 'c1', type: 'contact', title: { en: 'Ask us' } }];
    state.planUnread = true;
    mount();
    expect(locked()).toEqual([]);
    expect(screen.queryByText(en.homeCards.notes.locked)).toBeNull();
    expect(document.querySelector('[data-add-card]')).not.toBeNull();
  });

  it('names only what the worn template does not do by itself', () => {
    without('widget_help_search', 'widget_queue_place');
    const names = (id: string) => {
      state.catalog = catalog({ templates: [{ id, name: null, isDefault: true, options: {} }], defaultId: id, effectiveId: id });
      mount();
      const out = locked();
      cleanup();
      return out;
    };
    expect(names('intl')).toEqual(['widget_help_search', 'widget_queue_place']);
    expect(names('t2-intl')).toEqual(['widget_queue_place']);
    expect(names('t1-intl')).toEqual([]);
  });

  it('the tabs of what is stored have a lock while a plan on sale has their keys, and none while no plan does', async () => {
    without('visitor_flows', 'widget_product_cards', 'widget_cart', 'widget_coupons');
    Object.assign(state.row, { shop_cards_enabled: true, shop_cart_enabled: false, shop_coupons_enabled: false });
    const flow = { id: 'f1', name: 'Returns', status: 'live', steps: 3, draft_version: 1, live_revision: 1, changed: false, updated_at: '2026-12-26T10:00:00.000Z' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(
      JSON.stringify(String(url).includes('/api/widget-flows/') ? { available: true, planned: false, limit: 20, flows: [flow] } : { coupons: [], allowed: false, stores: [] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )));
    const lockOf = async (name: string) => (await screen.findByRole('tab', { name: new RegExp(name) })).querySelector('.lucide-lock');
    for (const onSale of [true, false]) {
      state.onSale = onSale;
      mount();
      expect(!!(await lockOf(en.widgetPage.tabs.flows))).toBe(onSale);
      expect(!!(await lockOf(en.widgetPage.tabs.shop))).toBe(onSale);
      cleanup();
    }
    vi.unstubAllGlobals();
  });
});
