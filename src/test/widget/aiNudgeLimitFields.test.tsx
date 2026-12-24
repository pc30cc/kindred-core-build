/**
 * Widget → Smart engagement → AI nudges, the two number fields: they offer
 * what the platform allows (not the limit on AI evaluations), save once when
 * the number is typed, and say so when a save fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';

const settings = {
  enabled: true, mode: 'balanced', include_paths: [], exclude_paths: [], guidance: null, use_kb: true, use_journey: true,
  use_returning_visitor: true, max_per_session: 2, cooldown_seconds: 120, stop_after_dismiss: true, stop_after_widget_open: true,
  stop_after_conversation: true, mobile_enabled: true,
};
const effective = {
  available: true, unavailableReason: null, mode: 'balanced', maxPerSession: 2, cooldownSeconds: 120,
  maxPerSessionCeiling: 3, minCooldownSeconds: 60, maxEvaluationsPerSession: 20,
};
const save = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/use-toast', () => ({ toast }));
vi.mock('@/hooks/useAiNudgeSettings', () => ({
  useAiNudgeSettings: () => ({ data: { settings, effective }, isLoading: false }),
  useSaveAiNudgeSettings: () => ({ mutate: save, mutateAsync: save }),
  useAiNudgePreview: () => ({ mutate: () => undefined, isPending: false, data: undefined }),
  useAiNudgeStats: () => ({ data: undefined }),
}));

const { AiProactiveNudgeCard } = await import('@/components/app/widget/smart/AiProactiveNudgeCard');

beforeEach(() => {
  save.mockReset().mockResolvedValue({});
  toast.mockReset();
});
afterEach(cleanup);

async function fields(): Promise<{ perSession: HTMLInputElement; cooldown: HTMLInputElement }> {
  render(<I18nProvider><AiProactiveNudgeCard workspaceId="ws-1" smartEngagementEnabled /></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Frequency & limits' }));
  const [perSession, cooldown] = await screen.findAllByRole('spinbutton') as HTMLInputElement[];
  return { perSession, cooldown };
}
const type = (field: HTMLInputElement, ...values: string[]) => act(async () => {
  values.forEach((value) => fireEvent.change(field, { target: { value } }));
  fireEvent.blur(field);
});

describe('messages per session and cooldown', () => {
  it('offer the platform\'s limits', async () => {
    const { perSession, cooldown } = await fields();
    expect([perSession.min, perSession.max, perSession.value]).toEqual(['0', '3', '2']);
    expect([cooldown.min, cooldown.max, cooldown.value]).toEqual(['60', '3600', '120']);
    expect(perSession).toHaveAccessibleDescription('From 0 to 3');
    expect(cooldown).toHaveAccessibleDescription('From 60 to 3600');
  });

  it('save once, the number typed, within the limits', async () => {
    const { perSession, cooldown } = await fields();
    await type(perSession, '1', '15');
    expect(save.mock.calls).toEqual([[{ max_per_session: 3 }]]);
    await type(cooldown, '3', '30', '300');
    expect(save.mock.calls.slice(1)).toEqual([[{ cooldown_seconds: 300 }]]);
    await type(cooldown, '');
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('a failed save is told and the field shows the saved number again', async () => {
    save.mockRejectedValue(new Error('invalid_max_per_session'));
    const { perSession } = await fields();
    await type(perSession, '3');
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', title: 'Change not saved' })));
    await waitFor(() => expect(perSession.value).toBe('2'));
  });
});
