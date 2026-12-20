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
 *  - the AI tip after an upgrade; the checklist off the conversation
 *    screens, and closed for good with a word on how to bring it back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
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
}));

vi.mock('@/lib/native', () => ({ isNativePlatform: () => state.native }));
vi.mock('@/lib/authFetch', () => ({
  authFetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/api/onboarding')) throw new Error(`unexpected ${url}`);
    if (init?.method === 'PUT') {
      const update = JSON.parse(String(init.body));
      state.puts.push(update);
      state.view = state.apply!(state.view, update);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    state.gets += 1;
    return new Response(JSON.stringify(state.view), { status: 200 });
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
        channel: () => true,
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
vi.mock('sonner', () => ({ toast: (message: string) => { state.toasts.push(message); } }));

const { applyUpdate } = await import('@/features/onboarding/api');
const { OnboardingHost } = await import('@/features/onboarding/OnboardingHost');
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

function mount(path = '/acme') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/:slug/*"
              element={
                <>
                  <OnboardingHost workspaceId="ws1" />
                  <Where />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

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
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
    expect(screen.queryByText('Your AI assistant is ready')).toBeNull();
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
    expect(await screen.findByText('Your AI assistant is ready')).toBeInTheDocument();
    expect(screen.getByText('New in your plan')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open the AI assistant' }));
    await waitFor(() => expect(puts()).toEqual([{ action: 'tip', tip: 'ai_unlocked' }]));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/acme/ai-agent'));
    expect(screen.queryByText('Your AI assistant is ready')).toBeNull();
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
