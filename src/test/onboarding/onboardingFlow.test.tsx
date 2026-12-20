/**
 * The getting-started guide as a person meets it (OnboardingHost →
 * OnboardingExperience; docs/operations/ONBOARDING_GUIDE.md), against a
 * small in-memory GET/PUT /api/onboarding:
 *  - a new owner: the brand intro, the welcome card and its goals, the tour,
 *    the closing card and the setup checklist, each choice saved;
 *  - the owner on a plan without AI: the AI card after the tour, and its way
 *    to the plans; an admin never sees it;
 *  - a member: no goals, a short tour, no checklist;
 *  - "Later": remembered as skipped, and the checklist follows;
 *  - an account from before the guide: nothing opens; the account menu's
 *    request opens the welcome card without the intro, and putting it off
 *    saves nothing;
 *  - the brand's switch off, and the native shell: nothing at all;
 *  - the AI tip after an upgrade (it waits while the person types or a
 *    call or dialog is up; on the AI section it is spent without a word);
 *    the checklist off the conversation screens, and closed for good with a
 *    word on how to bring it back;
 *  - the keys: a key held down decides nothing, keys aimed at a layer above
 *    the tour (a toast's button, a call's window) are that layer's, the
 *    panel's shortcuts and the browser's Ctrl K wait through the whole run;
 *    the card takes focus only once it shows, and a step never keeps the
 *    light of the one before;
 *  - a call (any `data-call-surface`, dialog or not, and an operator's call
 *    by its own state, drawn or not) comes first, and so does any other
 *    dialog or a layer holding the page: the intro ends, the welcome, the
 *    tour, its closing card and the tip step aside, and come back where they
 *    were when it is over and nobody types (in a frame included; a call, not
 *    any dialog, is said once a run); the menu's request never replaces the
 *    first sign-in's run;
 *  - reads: a workspace where the person has no seat starts nothing, the next
 *    one does; a failed first read is read again when the window comes back;
 *    an open first run on every focus, the window's included; the checklist
 *    only while it is drawn, at once when it reappears; a read on its way is
 *    dropped before a save;
 *  - a replay skipped after the AI counts the AI as seen.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AppSection } from '@/lib/planAccess';
import type { OnboardingUpdate, OnboardingView } from '../../../shared/onboarding';
import en from '@/i18n/locales/en';

type Puts = OnboardingUpdate[];

const state = vi.hoisted(() => ({
  native: false,
  role: 'owner' as string | null,
  sections: [] as string[],
  planHasAi: true,
  aiSurface: true as boolean | null,
  view: null as unknown as OnboardingView,
  puts: [] as unknown[],
  gets: 0,
  toasts: [] as string[],
  apply: null as null | ((v: OnboardingView, u: unknown) => OnboardingView),
  /** The plan's channels (null: every one). */
  channels: null as null | string[],
  /** The next GETs answer 500 (counted down). */
  failGets: 0,
  /** The next PUTs answer 500 (counted down). */
  failPuts: 0,
  /** While set, PUTs wait for it (a save still on its way). */
  hold: null as null | Promise<void>,
  /** While set, GETs wait for it, their answer taken when asked (a read still on its way). */
  getHold: null as null | Promise<void>,
  /** The operator's call, as OperatorCallContext would tell it. */
  operatorPhase: 'idle' as string,
  operatorListeners: new Set<() => void>(),
  /** Workspaces where the person has no seat (read as the server answers them: no role, no checklist). */
  seatless: [] as string[],
}));

vi.mock('@/lib/native', () => ({ isNativePlatform: () => state.native }));
vi.mock('@/lib/authFetch', () => ({
  authFetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/api/onboarding')) throw new Error(`unexpected ${url}`);
    if (init?.method === 'PUT') {
      const update = JSON.parse(String(init.body));
      state.puts.push(update);
      if (state.hold) await state.hold;
      if (state.failPuts > 0) {
        state.failPuts -= 1;
        return new Response(JSON.stringify({ error: 'onboarding_save_failed' }), { status: 500 });
      }
      state.view = state.apply!(state.view, update);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    state.gets += 1;
    if (state.failGets > 0) {
      state.failGets -= 1;
      return new Response(JSON.stringify({ error: 'onboarding_unavailable' }), { status: 500 });
    }
    const workspaceId = new URL(url, 'http://localhost').searchParams.get('workspaceId');
    if (workspaceId && state.seatless.includes(workspaceId)) {
      return new Response(JSON.stringify({ ...state.view, role: null, checklist: null }), { status: 200 });
    }
    // As the server: the checklist's ticks (the workspace's data, kept in
    // state.view) are read only where it can show, else null.
    const v = state.view;
    const readable = !!v.checklist && !v.checklist.hidden && (v.tour.outcome === 'completed' || v.tour.outcome === 'skipped');
    const body = v.checklist ? { ...v, checklist: { ...v.checklist, steps: readable ? v.checklist.steps : null } } : v;
    const answer = JSON.stringify(body);
    if (state.getHold) await state.getHold;
    return new Response(answer, { status: 200 });
  },
}));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => {
    const isAdmin = state.role === 'owner' || state.role === 'admin';
    return {
      workspaceId: 'ws1',
      ready: true,
      roleKnown: true,
      isAdmin,
      inboxAllowed: state.sections.includes('inbox'),
      aiSurface: state.aiSurface,
      aiAutoAnswer: false,
      callCenterEnabled: false,
      plan: {
        status: 'ready',
        module: (key: string) => (key === 'ai_assistant' ? state.planHasAi : false),
        channel: (key: string) => (state.channels ? state.channels.includes(key) : true),
        feature: (key: string) => key === 'inbox_team_chat',
        limit: () => null,
      },
      visible: (s: string) => state.sections.includes(s),
    };
  },
}));
vi.mock('@/hooks/useWorkspaceRole', () => ({
  useWorkspaceRole: () => ({ data: state.role, isSuccess: true }),
  isWorkspaceAdmin: (role: string | null | undefined) => role === 'owner' || role === 'admin',
}));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: { full_name: 'Sam Tester' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useWorkspacePath: () => (path: string) => `/acme${path}`,
  useActiveWorkspace: () => ({ workspace: { id: 'ws1', slug: 'acme' } }),
}));
vi.mock('@/hooks/useEdition', async (orig) => ({
  ...(await orig<typeof import('@/hooks/useEdition')>()),
  useKnownEdition: () => 'international',
}));
vi.mock('@/lib/brandAssets', async (orig) => ({
  ...(await orig<typeof import('@/lib/brandAssets')>()),
  useBrandAssets: () => ({ source: 'none', lockup: null, symbol: null }),
}));
vi.mock('@/components/brand/BrandLogo', () => ({
  BrandLogo: ({ alt }: { alt?: string }) => <span data-brand-logo>{alt}</span>,
  BrandImage: ({ alt }: { alt?: string }) => <span data-brand-image>{alt}</span>,
}));
vi.mock('@/features/calls/OperatorCallContext', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => {
    state.operatorListeners.add(listener);
    return () => state.operatorListeners.delete(listener);
  };
  return {
    useOperatorCallOptional: () => {
      const phase = useSyncExternalStore(subscribe, () => state.operatorPhase);
      return { surface: { phase } };
    },
  };
});
vi.mock('sonner', () => ({
  toast: Object.assign((message: string) => { state.toasts.push(message); }, {
    error: (message: string) => { state.toasts.push(`error: ${message}`); },
  }),
}));

const { applyUpdate, onboardingApi, onboardingQueryKey } = await import('@/features/onboarding/api');
const { OnboardingHost } = await import('@/features/onboarding/OnboardingHost');
// The guide's lazy part, loaded once before the tests: it then draws at once,
// so a wait of a few hundred milliseconds (the AI tip's) means what it says.
await import('@/features/onboarding/OnboardingExperience');
const { requestOnboardingGuide } = await import('@/features/onboarding/bus');
const { I18nProvider } = await import('@/i18n');
state.apply = (v, u) => applyUpdate(v, u as OnboardingUpdate, 'ws1');

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const ALL: AppSection[] = ['inbox', 'aiAgent', 'widget', 'plugins', 'billing'];

function freshView(over: Partial<OnboardingView> = {}): OnboardingView {
  return {
    available: true,
    enabled: true,
    impersonated: false,
    tour: { outcome: null, version: 1, finishedAt: null },
    goals: [],
    tipsSeen: [],
    role: 'owner',
    checklist: { hidden: false, steps: { widget: false, channel: false, kb: false, ai: false, team: false } },
    ...over,
  };
}

function Where() {
  const { pathname } = useLocation();
  return <output data-testid="where">{pathname}</output>;
}

/** A link on the page: the person moves elsewhere in the panel. */
function GoTo({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      Go to {to}
    </button>
  );
}

/** The operator's call moves on (OperatorCallContext's surface phase). */
function operatorCall(phase: string) {
  act(() => {
    state.operatorPhase = phase;
    for (const listener of state.operatorListeners) listener();
  });
}

function mount(path = '/acme', page?: ReactNode, workspaceId = 'ws1') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (ws: string) => (
    <QueryClientProvider client={qc}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/:slug/*"
              element={
                <>
                  <OnboardingHost workspaceId={ws} />
                  <Where />
                  {page}
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(tree(workspaceId));
  /** The person moves to another workspace (the panel's switcher). */
  const moveTo = (ws: string) => view.rerender(tree(ws));
  return Object.assign(view, { qc, moveTo });
}

const pageNodes: HTMLElement[] = [];

/** A node drawn outside the panel's tree (a call's window, a menu item); removed after each test. */
function pageNode<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  document.body.appendChild(el);
  pageNodes.push(el);
  return el;
}

/** Lays an element out on screen (jsdom draws nothing): a rectangle, and fully opaque. */
function onScreenAt(el: HTMLElement, x: number, y: number, w: number, h: number) {
  el.style.opacity = '1';
  el.getBoundingClientRect = () =>
    ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect;
}

const pause = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

const puts = () => state.puts as Puts;
const tourDialog = () => screen.getByRole('dialog', { name: /./ });

async function passIntro() {
  // The guide's first lazy load can take a while on a busy machine.
  fireEvent.click(await screen.findByRole('button', { name: 'Skip' }, { timeout: 4000 }));
}

/** The step's count, shown above its title (and read out once for screen readers). */
async function onStep(current: number, total: number) {
  const shown = await screen.findAllByText(`Step ${current} of ${total}`);
  expect(shown.some((el) => !el.classList.contains('sr-only'))).toBe(true);
}

async function walkTour(expectedSteps: number) {
  await onStep(1, expectedSteps);
  for (let i = 1; i < expectedSteps; i += 1) {
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await onStep(i + 1, expectedSteps);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver);
  state.native = false;
  state.role = 'owner';
  state.sections = [...ALL];
  state.planHasAi = true;
  state.aiSurface = true;
  state.view = freshView();
  state.puts = [];
  state.gets = 0;
  state.toasts = [];
  state.channels = null;
  state.failGets = 0;
  state.failPuts = 0;
  state.hold = null;
  state.getHold = null;
  state.operatorPhase = 'idle';
  state.seatless = [];
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  for (const el of pageNodes.splice(0)) el.remove();
  document.body.style.pointerEvents = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the first sign-in', () => {
  it('a new owner: intro, welcome, tour, closing card and checklist, each choice saved', async () => {
    mount();
    await passIntro();

    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Chat with website visitors/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Answer with AI/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Messengers in one place/ })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: /Start the tour/ }));
    await waitFor(() => expect(puts()).toContainEqual({ action: 'goals', goals: ['chat', 'ai'] }));

    // inbox, widget, AI, knowledge base, team, search, account.
    expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
    await walkTour(7);
    await waitFor(() =>
      expect(puts()).toContainEqual({ action: 'tour', outcome: 'completed', goals: ['chat', 'ai'], tips: ['ai_unlocked'] }),
    );

    // A plan with AI: no AI card, straight to the closing card.
    expect(await screen.findByText('You’ve seen it all')).toBeInTheDocument();
    expect(screen.queryByText('See the plans')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the checklist' }));

    expect(await screen.findByText('Set up your workspace')).toBeInTheDocument();
    // The widget, a messenger, an article, the AI and a colleague.
    expect(screen.getByText('0 of 5 done')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-checklist-item]')).toHaveLength(5);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('starting the tour while the intro still fades: the tour stays', async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
    // Longer than the intro's fade (0.45 s): its end brings nothing back.
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
    expect(screen.queryByText(/Welcome to/)).toBeNull();
  });

  it('the owner on a plan without AI: the AI card after the tour leads to the plans', async () => {
    state.planHasAi = false;
    state.sections = ['inbox', 'widget', 'plugins', 'billing'];
    mount();
    await passIntro();
    expect(screen.queryByRole('button', { name: /Answer with AI/ })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await walkTour(6);
    await waitFor(() => expect(puts()).toContainEqual({ action: 'tour', outcome: 'completed', goals: ['chat'] }));

    expect(await screen.findByText('On higher plans')).toBeInTheDocument();
    expect(screen.getByText('Only the workspace owner sees this.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See the plans' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/acme/billing'));
    expect(screen.queryByText('You’ve seen it all')).toBeNull();
  });

  it('an admin on the same plan gets no AI card', async () => {
    state.role = 'admin';
    state.planHasAi = false;
    state.sections = ['inbox', 'widget', 'plugins', 'billing'];
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await walkTour(6);
    expect(await screen.findByText('You’ve seen it all')).toBeInTheDocument();
    expect(screen.queryByText('On higher plans')).toBeNull();
  });

  it('a member: no goals asked, a three-step tour, no checklist', async () => {
    state.role = 'agent';
    state.sections = ['inbox'];
    state.view = freshView({ role: 'agent', checklist: null });
    mount();
    await passIntro();
    expect(await screen.findByText(/In one minute we’ll show you where your conversations arrive/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Chat with website visitors/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Start the tour/ }));
    expect(await screen.findByRole('heading', { name: 'Your inbox' })).toBeInTheDocument();
    await walkTour(3);
    await waitFor(() => expect(puts()).toEqual([{ action: 'tour', outcome: 'completed' }]));
    fireEvent.click(await screen.findByRole('button', { name: 'Let’s go' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('Set up your workspace')).toBeNull();
  });

  it('"Later": remembered as skipped with the AI counted as seen, and the checklist follows', async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    await waitFor(() =>
      expect(puts()).toEqual([{ action: 'tour', outcome: 'skipped', goals: ['chat', 'ai'], tips: ['ai_unlocked'] }]),
    );
    expect(await screen.findByText('Set up your workspace')).toBeInTheDocument();
    // No AI tip right after: the person has just said "later".
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
  });

  it('after "Later" the checklist waits for its ticks: never every item drawn as not done first', async () => {
    state.view = freshView({ checklist: { hidden: false, steps: { widget: true, channel: false, kb: true, ai: true, team: false } } });
    let release = () => {};
    state.hold = new Promise<void>((resolve) => { release = resolve; });
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText('Set up your workspace')).toBeNull();
    expect(screen.queryByText(/of 5 done/)).toBeNull();
    release();
    expect(await screen.findByText('3 of 5 done')).toBeInTheDocument();
  });

  it('a second Esc while the intro fades never decides for the person; the welcome then takes focus', async () => {
    mount();
    await passIntro();
    // The welcome is drawn under the fading intro: an Esc meant for the intro.
    await screen.findByText(/Welcome to .*Sam$/);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(screen.getByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    expect(puts()).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /Start the tour/ })));
  });

  it("the tour's keys work from its first step, wherever focus is", async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' })));
    // Focus lost to the page: the keys still drive the tour.
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await onStep(2, 7);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(puts()).toContainEqual({ action: 'tour', outcome: 'skipped', goals: ['chat', 'ai'], tips: ['ai_unlocked'] }));
  });

  it("the panel's own shortcuts (the search's Ctrl K) wait until the tour is over", async () => {
    const shortcut = vi.fn();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'k' && e.ctrlKey) shortcut();
    };
    document.addEventListener('keydown', onKey);
    try {
      mount();
      await passIntro();
      fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
      await onStep(1, 7);
      // Not the panel's search, nor the browser's own search bar (false: its default was prevented).
      expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(false);
      expect(fireEvent.keyDown(document.body, { key: 'k', metaKey: true })).toBe(false);
      // The browser's other shortcuts (copy) still work.
      expect(fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true })).toBe(true);
      expect(shortcut).not.toHaveBeenCalled();
      await onStep(1, 7);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(true);
      expect(shortcut).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', onKey);
    }
  });

  it('a key held down decides nothing: the welcome and the tour wait for a fresh press', async () => {
    mount();
    await passIntro();
    const start = await screen.findByRole('button', { name: /Start the tour/ });
    await waitFor(() => expect(document.activeElement).toBe(start));
    // A held Enter does not press the focused button (false: its default was prevented); a held Esc closes nothing.
    expect(fireEvent.keyDown(start, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(start, { key: ' ', repeat: true })).toBe(false);
    fireEvent.keyDown(start, { key: 'Escape', repeat: true });
    await pause(50);
    expect(screen.getByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    expect(puts()).toEqual([]);

    fireEvent.click(start);
    await onStep(1, 7);
    for (const key of ['ArrowRight', 'Enter', 'Escape']) fireEvent.keyDown(document.body, { key, repeat: true });
    await pause(50);
    await onStep(1, 7);
    expect(puts()).toEqual([{ action: 'goals', goals: ['chat', 'ai'] }]);
    // A fresh press decides.
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await onStep(2, 7);
  });

  it("keys aimed at a layer drawn above the tour (a toast's button) are that layer's", async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    // Not a dialog (the tour stays on screen), drawn above it.
    const toaster = pageNode('section', { 'aria-label': 'Notifications' });
    const undo = document.createElement('button');
    undo.textContent = 'Undo';
    toaster.appendChild(undo);
    undo.focus();
    // Not prevented (true): the layer's own buttons and keys work as ever.
    for (const key of ['Enter', 'ArrowRight', 'Tab', 'Escape']) expect(fireEvent.keyDown(undo, { key })).toBe(true);
    await pause(600);
    await onStep(1, 7);
    expect(document.activeElement).toBe(undo);
    expect(puts()).toEqual([{ action: 'goals', goals: ['chat', 'ai'] }]);
    // Aimed at the page itself, the keys are the tour's again.
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await onStep(2, 7);
  });

  it('the card takes focus only once it shows in its place', async () => {
    const realFocus = HTMLElement.prototype.focus;
    const shown: string[] = [];
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      const card = this.closest<HTMLElement>('[data-onboarding-step]');
      if (card) shown.push(card.style.visibility);
      realFocus.call(this, options);
    });
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' })));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await onStep(2, 7);
    await waitFor(() => expect(shown.length).toBeGreaterThanOrEqual(2));
    expect(shown.every((visibility) => visibility === 'visible')).toBe(true);
  });

  it('a step whose element is not on screen never keeps the light of the step before', async () => {
    // Only the inbox's menu item is on screen (the search's is not: that step is left out).
    onScreenAt(pageNode('a', { 'data-tour': 'nav-inbox' }), 16, 120, 200, 40);
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 6);
    await waitFor(() => expect(document.querySelectorAll('.ob-hole')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await onStep(2, 6);
    await waitFor(() => expect(document.querySelector('.ob-hole')).toBeNull());
    // Back on the inbox, its light comes back.
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    await onStep(1, 6);
    await waitFor(() => expect(document.querySelectorAll('.ob-hole')).toHaveLength(2));
  });

  it('a call that rings during the tour: the tour steps aside, the page takes keys again, and it comes back at its step', async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await onStep(2, 7);
    const ringing = pageNode('div', { role: 'alertdialog', 'aria-label': 'Incoming call', 'data-call-surface': '' });
    const answer = ringing.appendChild(document.createElement('button'));
    await waitFor(() => expect(document.querySelector('[data-onboarding="spotlight"]')).toBeNull());
    expect(state.toasts).toEqual(['The guide steps aside for the call and comes back when it ends.']);
    answer.focus();
    // No key is the tour's while it is aside (true: nothing prevented).
    for (const key of ['ArrowRight', 'Enter', 'Escape']) expect(fireEvent.keyDown(answer, { key })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(true);
    expect(document.activeElement).toBe(answer);
    ringing.remove();
    await onStep(2, 7);
    expect(puts()).toEqual([{ action: 'goals', goals: ['chat', 'ai'] }]);
    // Said once a run: the next call steps aside without a word.
    const again = pageNode('div', { role: 'dialog', 'aria-label': 'Call', 'data-call-surface': '' });
    await waitFor(() => expect(document.querySelector('[data-onboarding="spotlight"]')).toBeNull());
    again.remove();
    await onStep(2, 7);
    expect(state.toasts).toHaveLength(1);
  });

  it('a call that rings over the welcome card: it steps aside and comes back with the goals as picked', async () => {
    const { container } = mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Messengers in one place/ }));
    // The call's card is drawn inside the panel, which the welcome (a modal) hides from screen readers.
    await waitFor(() => expect(container).toHaveAttribute('aria-hidden', 'true'));
    const ringing = document.createElement('div');
    ringing.setAttribute('role', 'alertdialog');
    ringing.setAttribute('data-call-surface', '');
    container.appendChild(ringing);
    await waitFor(() => expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull());
    expect(container).not.toHaveAttribute('aria-hidden');
    expect(state.toasts).toEqual(['The guide steps aside for the call and comes back when it ends.']);
    ringing.remove();
    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Messengers in one place/ })).toHaveAttribute('aria-pressed', 'true');
    expect(puts()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Start the tour/ }));
    await waitFor(() => expect(puts()).toEqual([{ action: 'goals', goals: ['chat', 'ai', 'channels'] }]));
  });

  it('a call during the intro ends it; the welcome waits for the call, then takes focus', async () => {
    mount();
    await screen.findByRole('button', { name: 'Skip' }, { timeout: 4000 });
    const ringing = pageNode('div', { role: 'alertdialog', 'data-call-surface': '' });
    await waitFor(() => expect(document.querySelector('[data-onboarding="intro"]')).toBeNull());
    await pause(50);
    expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull();
    ringing.remove();
    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /Start the tour/ })));
    expect(puts()).toEqual([]);
  });

  it("the tour's closing card steps aside for a call too", async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await walkTour(7);
    expect(await screen.findByText('You’ve seen it all')).toBeInTheDocument();
    const ringing = pageNode('div', { role: 'alertdialog', 'data-call-surface': '' });
    await waitFor(() => expect(screen.queryByText('You’ve seen it all')).toBeNull());
    ringing.remove();
    expect(await screen.findByText('You’ve seen it all')).toBeInTheDocument();
  });

  it("a call's card with no dialog role (docked in the Inbox, the Live Desk's console) puts the tour aside too; any other dialog without a word", async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    // A picture shown large: aside, but it is no call.
    const picture = pageNode('div', { role: 'dialog', 'aria-label': 'Picture' });
    await waitFor(() => expect(document.querySelector('[data-onboarding="spotlight"]')).toBeNull());
    await pause(50);
    expect(state.toasts).toEqual([]);
    picture.remove();
    await onStep(1, 7);
    // The call's card in the conversation's side panel: a region, marked as a call.
    const docked = pageNode('div', { role: 'region', 'aria-label': 'Audio call', 'data-call-surface': '' });
    await waitFor(() => expect(document.querySelector('[data-onboarding="spotlight"]')).toBeNull());
    expect(state.toasts).toEqual(['The guide steps aside for the call and comes back when it ends.']);
    docked.remove();
    await onStep(1, 7);
    expect(puts()).toEqual([{ action: 'goals', goals: ['chat', 'ai'] }]);
  });

  it('after a call the welcome waits while the person types (a reply keeps its focus), then comes back', async () => {
    mount('/acme', <textarea data-testid="reply" />);
    await passIntro();
    await screen.findByText(/Welcome to .*Sam$/);
    const call = pageNode('div', { 'aria-label': 'Live call', 'data-call-surface': '' });
    await waitFor(() => expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull());
    const reply = screen.getByTestId('reply');
    reply.focus();
    call.remove();
    await pause(700);
    expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull();
    expect(document.activeElement).toBe(reply);
    reply.blur();
    expect(await screen.findByText(/Welcome to .*Sam$/, undefined, { timeout: 2000 })).toBeInTheDocument();
  });

  it("the menu's request while the first run waits for a call never replaces it: its \"Later\" is still saved", async () => {
    mount();
    await passIntro();
    await screen.findByText(/Welcome to .*Sam$/);
    const call = pageNode('div', { role: 'region', 'aria-label': 'Audio call', 'data-call-surface': '' });
    await waitFor(() => expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull());
    act(() => requestOnboardingGuide());
    call.remove();
    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    await waitFor(() =>
      expect(puts()).toEqual([{ action: 'tour', outcome: 'skipped', goals: ['chat', 'ai'], tips: ['ai_unlocked'] }]),
    );
  });

  it("the panel's shortcuts wait through the whole run: the intro, the welcome and the closing card", async () => {
    const shortcut = vi.fn();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.ctrlKey || e.metaKey)) shortcut();
    };
    document.addEventListener('keydown', onKey);
    try {
      mount();
      await screen.findByRole('button', { name: 'Skip' }, { timeout: 4000 });
      expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(false);
      await passIntro();
      const start = await screen.findByRole('button', { name: /Start the tour/ });
      await waitFor(() => expect(document.activeElement).toBe(start));
      expect(fireEvent.keyDown(start, { key: 'k', metaKey: true })).toBe(false);
      // The browser's other shortcuts (copy) still work.
      expect(fireEvent.keyDown(start, { key: 'c', ctrlKey: true })).toBe(true);
      fireEvent.click(start);
      await walkTour(7);
      expect(await screen.findByText('You’ve seen it all')).toBeInTheDocument();
      expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(false);
      expect(shortcut).not.toHaveBeenCalled();
      expect(state.toasts).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Show the checklist' }));
      await waitFor(() => expect(screen.queryByText('You’ve seen it all')).toBeNull());
      expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(true);
      expect(shortcut).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', onKey);
    }
  });

  it("an operator's call docked in the Inbox (nothing drawn) or still ringing at the visitor's puts the guide aside too", async () => {
    state.view = freshView({ tour: { outcome: 'preexisting', version: 1, finishedAt: null } });
    operatorCall('connected');
    mount();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await pause(50);
    act(() => requestOnboardingGuide());
    await waitFor(() => expect(state.toasts).toEqual(['The guide steps aside for the call and comes back when it ends.']));
    await pause(600);
    expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull();
    operatorCall('idle');
    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    // An invitation ringing at the visitor's: the tour steps aside too.
    operatorCall('waiting');
    await waitFor(() => expect(document.querySelector('[data-onboarding="spotlight"]')).toBeNull());
    operatorCall('terminal');
    await onStep(1, 7);
    expect(state.toasts).toHaveLength(1);
  });

  it('after a call the welcome waits while the person types inside a frame (the widget preview)', async () => {
    mount('/acme/widget', <iframe title="Widget preview" />);
    await passIntro();
    await screen.findByText(/Welcome to .*Sam$/);
    const call = pageNode('div', { role: 'dialog', 'aria-modal': 'false', 'data-call-surface': '' });
    await waitFor(() => expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull());
    const frame = screen.getByTitle('Widget preview');
    frame.focus();
    expect(document.activeElement).toBe(frame);
    call.remove();
    await pause(700);
    expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull();
    frame.blur();
    expect(await screen.findByText(/Welcome to .*Sam$/, undefined, { timeout: 2000 })).toBeInTheDocument();
  });

  it('a layer still closing with focus inside keeps the tour aside until it is gone', async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    const picker = pageNode('div', { role: 'dialog', 'data-state': 'open' });
    const pick = picker.appendChild(document.createElement('button'));
    await waitFor(() => expect(document.querySelector('[data-onboarding="spotlight"]')).toBeNull());
    pick.focus();
    // Closing: its exit runs while it still holds focus.
    picker.setAttribute('data-state', 'closed');
    await pause(700);
    expect(document.querySelector('[data-onboarding="spotlight"]')).toBeNull();
    picker.remove();
    await onStep(1, 7);
  });

  it('a first run waiting at its welcome reads again when the window gets focus (another window beside it)', async () => {
    mount();
    await passIntro();
    await screen.findByText(/Welcome to .*Sam$/);
    const before = state.gets;
    state.view = { ...state.view, tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] };
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull());
    expect(state.gets).toBe(before + 1);
    expect(puts()).toEqual([]);
  });

  it('a key held down decides nothing on the closing cards either', async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await walkTour(7);
    const cta = await screen.findByRole('button', { name: 'Show the checklist' });
    await waitFor(() => expect(document.activeElement).toBe(cta));
    expect(fireEvent.keyDown(cta, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(cta, { key: ' ', repeat: true })).toBe(false);
    fireEvent.keyDown(cta, { key: 'Escape', repeat: true });
    await pause(50);
    expect(screen.getByText('You’ve seen it all')).toBeInTheDocument();
  });

  it('a key held down decides nothing on the AI card (plan without AI)', async () => {
    state.planHasAi = false;
    state.sections = ['inbox', 'widget', 'plugins', 'billing'];
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await walkTour(6);
    expect(await screen.findByText('On higher plans')).toBeInTheDocument();
    const focused = await waitFor(() => {
      const el = document.activeElement as HTMLElement | null;
      expect(el?.closest('[role="dialog"]')).not.toBeNull();
      return el as HTMLElement;
    });
    expect(fireEvent.keyDown(focused, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(focused, { key: ' ', repeat: true })).toBe(false);
    fireEvent.keyDown(focused, { key: 'Escape', repeat: true });
    await pause(50);
    expect(screen.getByText('On higher plans')).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/acme');
    expect(screen.getByTestId('where')).not.toHaveTextContent('/acme/billing');
  });

  it('a first run still open reads again on every focus: one finished in another tab ends it at once', async () => {
    mount();
    await passIntro();
    await screen.findByText(/Welcome to .*Sam$/);
    const before = state.gets;
    state.view = { ...state.view, tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] };
    // Well within the read's 30 seconds of freshness.
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull());
    expect(state.gets).toBe(before + 1);
    expect(puts()).toEqual([]);
  });

  it("the welcome's goals are saved without a word: a failure there is carried by the tour's end", async () => {
    state.failPuts = 1;
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await waitFor(() => expect(puts()).toEqual([{ action: 'goals', goals: ['chat', 'ai'] }]));
    await pause(50);
    expect(state.toasts).toEqual([]);
    await walkTour(7);
    await waitFor(() =>
      expect(puts()).toContainEqual({ action: 'tour', outcome: 'completed', goals: ['chat', 'ai'], tips: ['ai_unlocked'] }),
    );
  });

  it('a workspace where the person has no seat starts nothing; the next one, where they have, starts the first run', async () => {
    state.seatless = ['ws0'];
    const { qc, moveTo } = mount('/acme', undefined, 'ws0');
    await waitFor(() => expect(state.gets).toBe(1));
    await pause(50);
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    // The next workspace's state is already read when the person moves there.
    await act(() => qc.prefetchQuery({ queryKey: onboardingQueryKey('ws1'), queryFn: () => onboardingApi.get('ws1') }));
    moveTo('ws1');
    await passIntro();
    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
  });

  it('a plan without messengers: not offered, no checklist item that could never be ticked', async () => {
    state.channels = ['chat_widget', 'email'];
    mount();
    await passIntro();
    expect(await screen.findByRole('button', { name: /Chat with website visitors/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Messengers in one place/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Start the tour/ }));
    await walkTour(7);
    fireEvent.click(await screen.findByRole('button', { name: 'Show the checklist' }));
    expect(await screen.findByText('0 of 4 done')).toBeInTheDocument();
    expect(document.querySelector('[data-checklist-item="channel"]')).toBeNull();
  });

  it('a first read that fails opens nothing on this page, even when a later read works', async () => {
    state.failGets = 1;
    const { qc } = mount();
    // The failed read has landed (and the page has drawn it) before the next one.
    await waitFor(() => expect(qc.getQueryCache().findAll({ queryKey: ['onboarding'] })[0]?.state.status).toBe('error'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await act(() => qc.invalidateQueries({ queryKey: ['onboarding'] }));
    await waitFor(() => expect(state.gets).toBe(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a run still at its welcome ends when the tour was finished in another tab', async () => {
    const { qc } = mount();
    await passIntro();
    await screen.findByText(/Welcome to .*Sam$/);
    state.view = { ...state.view, tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] };
    await act(() => qc.invalidateQueries({ queryKey: ['onboarding'] }));
    await waitFor(() => expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull());
    expect(puts()).toEqual([]);
    expect(await screen.findByText('Set up your workspace')).toBeInTheDocument();
  });

  it('a Super Admin signed in as the person ("Login as user"): nothing opens by itself', async () => {
    state.view = freshView({ impersonated: true });
    mount();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('skipping the tour half-way saves it as skipped and ends quietly', async () => {
    mount();
    await passIntro();
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await onStep(2, 7);
    fireEvent.keyDown(tourDialog(), { key: 'Escape' });
    await waitFor(() =>
      expect(puts()).toContainEqual({ action: 'tour', outcome: 'skipped', goals: ['chat', 'ai'], tips: ['ai_unlocked'] }),
    );
    expect(screen.queryByText('You’ve seen it all')).toBeNull();
  });
});

describe('afterwards', () => {
  it('an account from before the guide: nothing opens; the menu opens the welcome without the intro', async () => {
    state.view = freshView({ tour: { outcome: 'preexisting', version: 1, finishedAt: null } });
    mount();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Set up your workspace')).toBeNull();

    act(() => requestOnboardingGuide());
    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    expect(document.querySelector('[data-onboarding="intro"]')).toBeNull();
    // Putting a replay off changes nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(puts()).toEqual([]);
  });

  it("the brand's switch off: nothing opens, and requests are ignored", async () => {
    state.view = freshView({ enabled: false, checklist: null });
    mount();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    act(() => requestOnboardingGuide());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Skip')).toBeNull();
  });

  it('the native shell: no read, nothing drawn', async () => {
    state.native = true;
    mount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(state.gets).toBe(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the AI tip after an upgrade opens the AI section once', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    mount();
    expect(await screen.findByText('The AI Agent is ready')).toBeInTheDocument();
    expect(screen.getByText('New for you')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open the AI Agent' }));
    await waitFor(() => expect(puts()).toEqual([{ action: 'tip', tip: 'ai_unlocked' }]));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/acme/ai-agent'));
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
  });

  it('the AI tip waits while the person types in a field', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    mount('/acme', <input data-testid="field" />);
    const field = screen.getByTestId('field');
    field.focus();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
    field.blur();
    expect(await screen.findByText('The AI Agent is ready', undefined, { timeout: 2000 })).toBeInTheDocument();
  });

  it('the AI tip waits while a call rings or a dialog is open, never for one closed or hidden', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    // A Radix dialog kept closed, and a drawer kept in the page while hidden: no reason to wait.
    pageNode('div', { role: 'dialog', 'data-state': 'closed' });
    pageNode('div', { hidden: '' }).appendChild(document.createElement('div')).setAttribute('role', 'dialog');
    // A call ringing (its card has no data-state).
    const ringing = pageNode('div', { role: 'alertdialog', 'aria-label': 'Incoming call' });
    mount();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await pause(700);
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
    ringing.remove();
    expect(await screen.findByText('The AI Agent is ready', undefined, { timeout: 2000 })).toBeInTheDocument();
  });

  it('on the AI section itself the tip is spent without a word, even when that save fails', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    state.failPuts = 1;
    mount('/acme/ai-agent');
    await waitFor(() => expect(puts()).toEqual([{ action: 'tip', tip: 'ai_unlocked' }]));
    await pause(600);
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
    expect(state.toasts).toEqual([]);
    expect(puts()).toHaveLength(1);
  });

  it('after a failed first read, coming back to the window reads again (and the checklist shows)', async () => {
    state.view = freshView({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] });
    state.failGets = 1;
    const { qc } = mount();
    await waitFor(() => expect(qc.getQueryCache().findAll({ queryKey: ['onboarding'] })[0]?.state.status).toBe('error'));
    await pause(20);
    expect(screen.queryByText('Set up your workspace')).toBeNull();
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText('Set up your workspace')).toBeInTheDocument();
    expect(state.gets).toBe(2);
  });

  it('a tip on screen steps aside for a call and comes back after it, without a word', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    mount('/acme', <button type="button">On the page</button>);
    screen.getByRole('button', { name: 'On the page' }).focus();
    expect(await screen.findByText('The AI Agent is ready')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open the AI Agent' })));
    const ringing = pageNode('div', { role: 'alertdialog', 'data-call-surface': '' });
    const answer = ringing.appendChild(document.createElement('button'));
    // Focus already in the call when the tip steps aside: it stays there.
    answer.focus();
    await waitFor(() => expect(screen.queryByText('The AI Agent is ready')).toBeNull());
    expect(document.activeElement).toBe(answer);
    ringing.remove();
    expect(await screen.findByText('The AI Agent is ready')).toBeInTheDocument();
    expect(state.toasts).toEqual([]);
    expect(puts()).toEqual([]);
  });

  it('the guide asked for from the menu during a call opens after it, and says so', async () => {
    state.view = freshView({ tour: { outcome: 'preexisting', version: 1, finishedAt: null } });
    const ringing = pageNode('div', { role: 'dialog', 'aria-label': 'Call', 'data-call-surface': '' });
    mount();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await pause(50);
    act(() => requestOnboardingGuide());
    await waitFor(() => expect(state.toasts).toEqual(['The guide steps aside for the call and comes back when it ends.']));
    expect(screen.queryByText(/Welcome to .*Sam$/)).toBeNull();
    ringing.remove();
    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
  });

  it("the AI tip waits for a call's surface that is no dialog (the Live Desk's console)", async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    const liveDesk = pageNode('div', { 'data-call-surface': '' });
    mount();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await pause(700);
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
    liveDesk.remove();
    expect(await screen.findByText('The AI Agent is ready', undefined, { timeout: 2000 })).toBeInTheDocument();
  });

  it('a replay skipped after the AI counts it as seen: its tip does not follow', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    mount();
    expect(await screen.findByText('The AI Agent is ready')).toBeInTheDocument();
    act(() => requestOnboardingGuide());
    fireEvent.click(await screen.findByRole('button', { name: /Start the tour/ }));
    await onStep(1, 7);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() =>
      expect(puts()).toContainEqual({ action: 'tour', outcome: 'skipped', goals: ['chat', 'ai'], tips: ['ai_unlocked'] }),
    );
    await pause(700);
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
    // The tour stays finished.
    expect(state.view.tour.outcome).toBe('completed');
  });

  it('the checklist reads its ticks again on focus while it is drawn, never behind a conversation screen', async () => {
    state.view = freshView({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] });
    const inbox = mount('/acme/inbox');
    await waitFor(() => expect(state.gets).toBe(1));
    await pause(50);
    await act(() => inbox.qc.invalidateQueries({ queryKey: onboardingQueryKey('ws1'), refetchType: 'none' }));
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    });
    await pause(50);
    expect(state.gets).toBe(1);
    cleanup();

    const home = mount('/acme');
    expect(await screen.findByText('0 of 5 done')).toBeInTheDocument();
    expect(state.gets).toBe(2);
    // The widget goes on the site meanwhile (another tab, a colleague).
    state.view = { ...state.view, checklist: { hidden: false, steps: { widget: true, channel: false, kb: false, ai: false, team: false } } };
    await act(() => home.qc.invalidateQueries({ queryKey: onboardingQueryKey('ws1'), refetchType: 'none' }));
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText('1 of 5 done')).toBeInTheDocument();
    expect(state.gets).toBe(3);
  });

  it('the AI tip waits while a menu or another modal layer holds the page', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    // A menu open in modal mode: no dialog role, but the page is held.
    const menu = pageNode('div', { role: 'menu', 'data-state': 'open' });
    document.body.style.pointerEvents = 'none';
    mount();
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await pause(1200);
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
    menu.remove();
    document.body.style.pointerEvents = '';
    expect(await screen.findByText('The AI Agent is ready', undefined, { timeout: 2000 })).toBeInTheDocument();
  });

  it('the checklist reads at once when it comes back after a while away (a conversation screen)', async () => {
    state.view = freshView({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] });
    const { qc } = mount('/acme/inbox', <GoTo to="/acme" />);
    await waitFor(() => expect(state.gets).toBe(1));
    await pause(50);
    // The widget goes live meanwhile, and the last read grows old.
    state.view = { ...state.view, checklist: { hidden: false, steps: { widget: true, channel: false, kb: false, ai: false, team: false } } };
    await act(() => qc.invalidateQueries({ queryKey: onboardingQueryKey('ws1'), refetchType: 'none' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to /acme' }));
    expect(await screen.findByText('1 of 5 done')).toBeInTheDocument();
    expect(state.gets).toBe(2);
    // A window's focus reads again too, once the last read is old.
    state.view = { ...state.view, checklist: { hidden: false, steps: { widget: true, channel: false, kb: true, ai: false, team: false } } };
    await act(() => qc.invalidateQueries({ queryKey: onboardingQueryKey('ws1'), refetchType: 'none' }));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await screen.findByText('2 of 5 done')).toBeInTheDocument();
    expect(state.gets).toBe(3);
  });

  it('a read on its way when the checklist is closed never brings it back', async () => {
    state.view = freshView({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] });
    const { qc } = mount();
    expect(await screen.findByText('0 of 5 done')).toBeInTheDocument();
    let releaseGet = () => {};
    state.getHold = new Promise<void>((resolve) => { releaseGet = resolve; });
    let releasePut = () => {};
    state.hold = new Promise<void>((resolve) => { releasePut = resolve; });
    // A read is on its way (its answer, the checklist open, already taken)...
    void qc.refetchQueries({ queryKey: onboardingQueryKey('ws1') });
    await waitFor(() => expect(state.gets).toBe(2));
    // ...when the person closes the checklist.
    fireEvent.click(screen.getByRole('button', { name: 'Close the checklist' }));
    await waitFor(() => expect(puts()).toEqual([{ action: 'checklist', workspaceId: 'ws1', hidden: true }]));
    state.getHold = null;
    releaseGet();
    await pause(100);
    expect(screen.queryByText('Set up your workspace')).toBeNull();
    releasePut();
    await pause(50);
    expect(screen.queryByText('Set up your workspace')).toBeNull();
  });

  it('a tip whose save fails says so and does not come back on this page', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: '2026-12-01T00:00:00Z' },
      checklist: { hidden: true, steps: { widget: true, channel: false, kb: false, ai: false, team: false } },
    });
    state.failPuts = 1;
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(state.toasts).toContain('error: That was not saved. Check your connection and try again.'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(screen.queryByText('The AI Agent is ready')).toBeNull();
    expect(puts()).toEqual([{ action: 'tip', tip: 'ai_unlocked' }]);
  });

  it('the checklist stays off the conversation screens', async () => {
    state.view = freshView({ tour: { outcome: 'completed', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] });
    mount('/acme/inbox');
    await waitFor(() => expect(state.gets).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByText('Set up your workspace')).toBeNull();
    cleanup();
    mount('/acme/knowledge-base');
    expect(await screen.findByText('Set up your workspace')).toBeInTheDocument();
  });

  it('closing the checklist keeps it closed in this workspace and says how to bring it back', async () => {
    state.view = freshView({
      tour: { outcome: 'completed', version: 1, finishedAt: 'x' },
      tipsSeen: ['ai_unlocked'],
      checklist: { hidden: false, steps: { widget: true, channel: false, kb: true, ai: false, team: false } },
    });
    mount();
    expect(await screen.findByText('2 of 5 done')).toBeInTheDocument();
    // The first item left is open, with its way there.
    expect(screen.getByRole('button', { name: 'Open plugins' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close the checklist' }));
    await waitFor(() => expect(puts()).toEqual([{ action: 'checklist', workspaceId: 'ws1', hidden: true }]));
    await waitFor(() => expect(screen.queryByText('Set up your workspace')).toBeNull());
    expect(state.toasts).toEqual(['You can open this guide again any time from your account menu.']);
  });

  it("the checklist's replay opens the welcome card", async () => {
    state.view = freshView({ tour: { outcome: 'skipped', version: 1, finishedAt: 'x' }, tipsSeen: ['ai_unlocked'] });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'See the tour again' }));
    expect(await screen.findByText(/Welcome to .*Sam$/)).toBeInTheDocument();
    // The checklist steps aside while the guide runs.
    expect(screen.queryByText('Set up your workspace')).toBeNull();
  });
});
