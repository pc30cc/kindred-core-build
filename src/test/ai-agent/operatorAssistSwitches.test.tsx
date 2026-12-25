/**
 * The Operator Assist page shows only switches it saves, and each reads back
 * as it was saved. Off, the Inbox has no draft button; with "show source" off
 * a draft does not say that no source was used.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  capabilities: {} as Record<string, unknown>,
  draft: {} as Record<string, unknown>,
  refusal: null as string | null,
  saved: [] as Record<string, unknown>[],
}));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }),
  useWorkspacePath: () => (p: string) => p,
}));
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    getSettings: async () => ({ settings: h.settings }),
    updateSettings: async (_ws: string, patch: Record<string, unknown>) => {
      h.saved.push(patch);
      h.settings = { ...h.settings, ...patch };
      return { settings: h.settings };
    },
    getAssistAnalytics: async () => ({ summary: null }),
    getCapabilities: async () => ({ capabilities: h.capabilities }),
    suggestReply: async () => {
      if (h.refusal) throw new Error(h.refusal);
      return h.draft;
    },
    submitAssistFeedback: async () => ({}),
  },
}));

import OperatorAssistPage from '@/pages/app/ai-agent/OperatorAssistPage';
import { OperatorAssistPanel } from '@/components/inbox/OperatorAssistPanel';

function show(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}
const panel = <OperatorAssistPanel workspaceId="ws-1" conversationId="c-1" composerHasText={false} onInsert={() => undefined} />;
const TRIGGER = { name: /inbox\.aiAssist\.trigger/ };

beforeEach(() => {
  h.settings = { mode: 'suggest_only', allow_suggestions_after_takeover: true, show_sources_to_operator: true };
  h.capabilities = { ai_agent_enabled: true, operator_assist_enabled: true, operator_assist_on: true };
  h.draft = { assist_run_id: 'r', suggestion: 'Hello', confidence: 0.8, selected_sources: [], safety_notes: [] };
  h.refusal = null;
  h.saved.length = 0;
});
afterEach(cleanup);

describe('the Operator Assist page', () => {
  it('turned off and saved, it stays off', async () => {
    show(<OperatorAssistPage />);
    const switches = await screen.findAllByRole('switch');
    expect(switches).toHaveLength(2);
    await waitFor(() => expect(switches[0]).toBeChecked());
    fireEvent.click(switches[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.saved).toEqual([{ allow_suggestions_after_takeover: false, show_sources_to_operator: true }]));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.getAllByRole('switch')[0]).not.toBeChecked();
    expect(screen.getAllByRole('switch')[1]).toBeChecked();
  });
});

describe('the draft button in the Inbox', () => {
  it.each(['operator_assist_on', 'operator_assist_enabled'])('is not there while %s is off', async (key) => {
    show(panel);
    expect(await screen.findByRole('button', TRIGGER)).toBeInTheDocument();
    cleanup();
    h.capabilities[key] = false;
    show(panel);
    await waitFor(() => expect(screen.queryByRole('button', TRIGGER)).toBeNull());
  });

  it.each([[true, false], [undefined, true]])('sources hidden %s: "no knowledge" is shown %s', async (hidden, badge) => {
    h.draft = { ...h.draft, sources_hidden: hidden };
    show(panel);
    fireEvent.click(await screen.findByRole('button', TRIGGER));
    fireEvent.click(screen.getByRole('button', { name: /inbox\.aiAssist\.generate/ }));
    await screen.findByText('Hello');
    expect(screen.queryByText('inbox.aiAssist.noKnowledge') !== null).toBe(badge);
  });

  it('a workspace out of AI credit is told so, not that something went wrong', async () => {
    h.refusal = 'ai_allowance_exhausted';
    show(panel);
    fireEvent.click(await screen.findByRole('button', TRIGGER));
    fireEvent.click(screen.getByRole('button', { name: /inbox\.aiAssist\.generate/ }));
    expect(await screen.findByText('inbox.aiAssist.errNoCredit')).toBeInTheDocument();
  });
});
