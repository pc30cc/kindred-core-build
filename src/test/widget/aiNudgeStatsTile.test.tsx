/**
 * Widget → Smart engagement → AI nudges, the "AI cost" tile: what the
 * workspace was charged, in its account's currency (Toman in Iran), or a dash
 * when it cannot be told.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@/i18n';

const state = vi.hoisted(() => ({
  edition: 'iran' as 'iran' | 'international',
  aiUsage: { charge: 20000 as number | null, currency: 'IRR' as string | null, runs: 2 },
}));

vi.mock('@/lib/edition', async (orig) => ({
  ...(await orig<typeof import('@/lib/edition')>()),
  currentEdition: () => state.edition,
}));
vi.mock('@/hooks/useAiNudgeSettings', () => {
  const settings = {
    enabled: true, mode: 'balanced', include_paths: [], exclude_paths: [], guidance: null, use_kb: true, use_journey: true,
    use_returning_visitor: true, max_per_session: 2, cooldown_seconds: 120, stop_after_dismiss: true, stop_after_widget_open: true,
    stop_after_conversation: true, mobile_enabled: true,
  };
  return {
    useAiNudgeSettings: () => ({ data: { settings, effective: { available: true, unavailableReason: null, mode: 'balanced', maxPerSession: 2, cooldownSeconds: 120 } }, isLoading: false }),
    useSaveAiNudgeSettings: () => ({ mutate: () => undefined }),
    useAiNudgePreview: () => ({ mutate: () => undefined, isPending: false, data: undefined }),
    useAiNudgeStats: () => ({
      data: {
        counters: { shown: 3, dismissed: 1, cta_clicked: 1, widget_opened: 1, conversation_started: 1 },
        nudgesGenerated: 3, topTopics: [], topPages: [], aiUsage: state.aiUsage,
      },
    }),
  };
});

const { AiProactiveNudgeCard } = await import('@/components/app/widget/smart/AiProactiveNudgeCard');

afterEach(cleanup);

async function costTile(): Promise<string> {
  render(<I18nProvider><AiProactiveNudgeCard workspaceId="ws-1" smartEngagementEnabled /></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Analytics' }));
  const label = await screen.findByText('AI cost');
  return label.parentElement!.firstElementChild!.textContent!;
}

describe('the "AI cost" tile', () => {
  it('Toman for a Rial account in the Iranian edition', async () => {
    expect(await costTile()).toBe('2,000 Toman');
  });

  it('the account\'s currency elsewhere, a small sum with its decimals', async () => {
    state.edition = 'international';
    state.aiUsage = { charge: 0.0132, currency: 'USD', runs: 2 };
    expect(await costTile()).toBe('$0.0132');
    cleanup();
    state.aiUsage = { charge: 12.5, currency: 'USD', runs: 2 };
    expect(await costTile()).toBe('$12.50');
  });

  it('a dash when it cannot be told', async () => {
    state.aiUsage = { charge: null, currency: 'USD', runs: 2 };
    expect(await costTile()).toBe('—');
  });
});
