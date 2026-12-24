/**
 * AiAgentLayout renders the AI section's menu (aiAgentMenu.ts): the sections
 * a member may see, the open section's pages as tabs, and the agent's
 * on / suggestions-only / off chip. Mounted with the real router and the
 * English catalogue; the data hooks are stubbed.
 *
 * 2026-11-01: no knowledge section (knowledge is the Knowledge Base's), and
 * the settings are one page, «شخصیت و رفتار» (`behavior`), which the chip
 * opens. 2026-11-03: the Advanced tools section shows to the Super Admin, or
 * to an owner or admin whose plan has `ai_advanced_tools`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const state = vi.hoisted(() => ({
  caps: {} as Record<string, unknown> | undefined,
  /** The last read of the switches failed (react-query keeps `data` then). */
  capsFailed: false,
  settings: null as null | { enabled: boolean; mode: string },
  isAdmin: false,
  /** The plan's ai_advanced_tools (owner, 2026-11-03); null: the snapshot is still loading. */
  planAdvanced: false as boolean | null,
  role: 'owner' as string | null,
  creditUsedUp: false,
}));

vi.mock('@/hooks/useWorkspace', () => ({
  useWorkspacePath: () => (p: string) => `/shop${p}`,
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }),
}));
vi.mock('@/hooks/useAiAgentCapabilities', () => ({
  useAiAgentCapabilities: () => ({ data: state.caps, isLoading: false, isError: state.capsFailed }),
}));
vi.mock('@/hooks/useAiAgent', () => ({
  useAiAgentSettings: () => ({ data: state.settings ? { settings: state.settings } : undefined }),
}));
vi.mock('@/hooks/useWorkspaceAlerts', () => ({ useAiCreditUsedUp: () => state.creditUsedUp }));
vi.mock('@/hooks/useAdmin', () => ({
  useIsGlobalAdmin: () => ({ data: state.isAdmin }),
}));
vi.mock('@/hooks/useEntitlements', () => ({
  usePlanAccess: () => ({
    status: state.planAdvanced === null ? 'loading' : 'ready',
    feature: (key: string) => key === 'ai_advanced_tools' && state.planAdvanced === true,
    module: () => true,
    channel: () => true,
    limit: () => null,
  }),
}));
vi.mock('@/hooks/useWorkspaceRole', () => ({
  useWorkspaceRole: () => ({ data: state.role, isLoading: false, isError: false }),
}));
vi.mock('@/components/plan/PlanAccessGate', () => ({
  PlanAccessGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/i18n', async () => {
  const en = (await import('@/i18n/locales/en')).default as unknown as Record<string, unknown>;
  const get = (k: string) => k.split('.').reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], en);
  return {
    useTranslation: () => ({
      t: (k: string) => {
        const v = get(k);
        return typeof v === 'string' ? v : k;
      },
      dir: 'ltr',
      locale: 'en',
    }),
  };
});

import { AiAgentLayout } from '@/components/layout/AiAgentLayout';

const ALL_ON = { overview: true, knowledge: true, behavior: true, operatorAssist: true, activity: true, settings: true };

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/shop/ai-agent" element={<AiAgentLayout />}>
          <Route path="*" element={<div data-testid="page">page</div>} />
        </Route>
        <Route path="/shop/inbox" element={<div data-testid="inbox">inbox</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const sectionIds = () =>
  Array.from(document.querySelectorAll('[data-ai-section]')).map((el) => el.getAttribute('data-ai-section'));
const tabPaths = () =>
  Array.from(document.querySelectorAll('[data-ai-tab]')).map((el) => el.getAttribute('data-ai-tab'));

beforeEach(() => {
  cleanup();
  state.caps = {
    ai_agent_enabled: true,
    customer_ai_agent_visible: true,
    customer_nav: { ...ALL_ON },
    max_customer_visible_nav_items: 6,
  };
  state.capsFailed = false;
  state.settings = { enabled: true, mode: 'auto_reply_until_human_joins' };
  state.isAdmin = false;
  state.planAdvanced = false;
  state.role = 'owner';
  state.creditUsedUp = false;
});

describe('AiAgentLayout', () => {
  it('shows the five customer sections and no advanced one to an owner', () => {
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).toEqual(['overview', 'behavior', 'automation', 'operatorAssist', 'activity']);
    expect(screen.getByTestId('page')).toBeTruthy();
  });

  it('offers no knowledge entry: neither a section nor a tab', () => {
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).not.toContain('knowledge');
    const hrefs = Array.from(document.querySelectorAll('[data-section-layout="ai-agent"] a')).map((a) => a.getAttribute('href'));
    for (const old of ['knowledge', 'web-pages', 'learning-candidates', 'train', 'qna', 'files']) {
      expect(hrefs).not.toContain(`/shop/ai-agent/${old}`);
    }
  });

  it('marks the open page’s section and shows its pages as tabs', () => {
    renderAt('/shop/ai-agent/triggers');
    const active = document.querySelector('[data-ai-section][data-active="true"]');
    expect(active?.getAttribute('data-ai-section')).toBe('automation');
    expect(tabPaths()).toEqual(['routing', 'topics', 'triggers', 'workflow', 'integrations']);
    expect(document.querySelector('[data-ai-tab="triggers"]')?.getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('[data-ai-tab="routing"]')?.getAttribute('aria-current')).toBeNull();
    expect(document.querySelector('[data-ai-tab="triggers"]')?.getAttribute('href')).toBe('/shop/ai-agent/triggers');
  });

  it('opens «شخصیت و رفتار» as one page, with no tab rail', () => {
    renderAt('/shop/ai-agent/behavior');
    const active = document.querySelector('[data-ai-section][data-active="true"]');
    expect(active?.getAttribute('data-ai-section')).toBe('behavior');
    expect(active?.getAttribute('href')).toBe('/shop/ai-agent/behavior');
    expect(active?.textContent).toContain('Personality & behavior');
    expect(document.querySelector('[data-section-tabs]')).toBeNull();
    expect(screen.getByTestId('page')).toBeTruthy();
  });

  it('a section link opens its first page', () => {
    renderAt('/shop/ai-agent/overview');
    expect(document.querySelector('[data-ai-section="automation"]')?.getAttribute('href')).toBe('/shop/ai-agent/routing');
    expect(document.querySelector('[data-ai-section="behavior"]')?.getAttribute('href')).toBe('/shop/ai-agent/behavior');
  });

  it("hides a tab the Super Admin switched off", () => {
    state.caps.customer_nav = { ...ALL_ON, overview: false };
    renderAt('/shop/ai-agent/playground');
    // The section keeps its other page, which its link now opens; one page
    // left needs no tab rail.
    expect(document.querySelector('[data-ai-section="overview"]')?.getAttribute('href')).toBe('/shop/ai-agent/playground');
    expect(document.querySelector('[data-ai-tab="overview"]')).toBeNull();
  });

  it('shows «شخصیت و رفتار» while either of its two switches is on', () => {
    state.caps.customer_nav = { ...ALL_ON, behavior: false };
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).toContain('behavior');
    cleanup();
    state.caps.customer_nav = { ...ALL_ON, settings: false };
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).toContain('behavior');
    cleanup();
    state.caps.customer_nav = { ...ALL_ON, behavior: false, settings: false };
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).not.toContain('behavior');
  });

  it('keeps the open section’s tabs even when the cap leaves it out of the list', () => {
    state.caps.max_customer_visible_nav_items = 2;
    renderAt('/shop/ai-agent/activity');
    expect(sectionIds()).toEqual(['overview', 'behavior']);
    expect(tabPaths()).toEqual(['activity', 'analytics']);
  });

  it('shows the advanced section to a platform admin, uncapped', () => {
    state.isAdmin = true;
    state.caps.max_customer_visible_nav_items = 2;
    renderAt('/shop/ai-agent/runs/abc');
    expect(sectionIds()).toContain('advanced');
    expect(sectionIds()).toContain('activity');
    const active = document.querySelector('[data-ai-section][data-active="true"]');
    expect(active?.getAttribute('data-ai-section')).toBe('advanced');
  });

  it('shows the advanced section to an owner or admin whose plan has ai_advanced_tools, uncapped', () => {
    state.planAdvanced = true;
    state.caps.max_customer_visible_nav_items = 2;
    renderAt('/shop/ai-agent/test-cases');
    expect(sectionIds()).toEqual(['overview', 'behavior', 'advanced']);
    expect(tabPaths()).toEqual(['test-cases', 'suggested-tests', 'regression-runs', 'source-health', 'debug/retrieval']);
    expect(document.querySelector('[data-ai-section="advanced"]')?.textContent).toContain('Testing and troubleshooting the assistant');
    cleanup();
    state.role = 'admin';
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).toContain('advanced');
  });

  it('never to an agent, even when the plan has it, nor while the plan is loading', () => {
    state.planAdvanced = true;
    state.role = 'agent';
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).not.toContain('advanced');
    cleanup();
    state.role = 'owner';
    state.planAdvanced = null;
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).not.toContain('advanced');
  });

  it.each([
    [{ enabled: true, mode: 'auto_reply_always' }, 'on', 'On, answering visitors'],
    [{ enabled: true, mode: 'suggest_only' }, 'suggest', 'Suggestions to operators only'],
    [{ enabled: true, mode: 'off' }, 'off', 'Off'],
    [{ enabled: false, mode: 'auto_reply_always' }, 'off', 'Off'],
  ])('the chip reads the agent’s state (%o)', (settings, key, text) => {
    state.settings = settings;
    renderAt('/shop/ai-agent/overview');
    const chip = document.querySelector('[data-ai-agent-state]');
    expect(chip?.getAttribute('data-ai-agent-state')).toBe(key);
    expect(chip?.textContent).toBe(text);
    expect(chip?.getAttribute('href')).toBe('/shop/ai-agent/behavior');
  });

  it('without AI credit the chip says that it does not answer; an agent that is off stays off', () => {
    state.creditUsedUp = true;
    renderAt('/shop/ai-agent/overview');
    expect(document.querySelector('[data-ai-agent-state]')?.textContent).toBe('Out of credit, not answering');
    cleanup();
    state.settings = { enabled: false, mode: 'auto_reply_always' };
    renderAt('/shop/ai-agent/overview');
    expect(document.querySelector('[data-ai-agent-state]')?.getAttribute('data-ai-agent-state')).toBe('off');
  });

  it('the chip still opens the page that turns the agent on when both of its menu switches are off', () => {
    state.caps.customer_nav = { ...ALL_ON, behavior: false, settings: false };
    renderAt('/shop/ai-agent/overview');
    expect(sectionIds()).not.toContain('behavior');
    expect(document.querySelector('[data-ai-agent-state]')?.getAttribute('href')).toBe('/shop/ai-agent/behavior');
  });

  it('keeps the open page when a refresh of the platform switches fails', () => {
    state.capsFailed = true;
    renderAt('/shop/ai-agent/behavior');
    expect(screen.getByTestId('page')).toBeTruthy();
    expect(screen.queryByTestId('inbox')).toBeNull();
  });

  it('sends the member to the inbox when the platform switches were never read', () => {
    state.caps = undefined;
    state.capsFailed = true;
    renderAt('/shop/ai-agent/behavior');
    expect(screen.getByTestId('inbox')).toBeTruthy();
  });

  it("shows the Super Admin's message in place of the page while the platform switch is off", () => {
    state.caps.ai_agent_enabled = false;
    state.caps.disabled_message = 'Back on Saturday.';
    renderAt('/shop/ai-agent/overview');
    expect(screen.getByTestId('ai-platform-off')).toHaveTextContent('Back on Saturday.');
    expect(screen.queryByTestId('page')).toBeNull();
    expect(sectionIds()).toEqual([]);
    cleanup();
    state.caps.disabled_message = null;
    renderAt('/shop/ai-agent/overview');
    expect(screen.getByTestId('ai-platform-off')).toHaveTextContent('It is turned off for now.');
  });

  it('sends the member to the inbox when the AI is on but hidden from customers', () => {
    state.caps.customer_ai_agent_visible = false;
    renderAt('/shop/ai-agent/overview');
    expect(screen.getByTestId('inbox')).toBeTruthy();
  });
});
