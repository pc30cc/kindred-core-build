/**
 * «Personality & behavior» (BehaviorPage) → tone (instructions.tone). The
 * page offers three presets; a tone an owner once wrote in their own words is
 * what the assistant follows, so the page says that text and shows no preset
 * as chosen, and any preset can be picked in its place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { baseSettings, enText, resetStore, store } from './helpers/personaPage';
import { deriveTone } from '@/pages/app/ai-agent/persona/personaForm';

// Its own test: src/test/contentTranslation/translateLink.test.tsx.
vi.mock('@/features/contentTranslation/TranslateLink', () => ({ TranslateLink: () => null }));
vi.mock('@/i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/i18n')>();
  const { enText: t } = await import('./helpers/personaPage');
  return { ...actual, useTranslation: () => ({ locale: 'en' as const, dir: 'ltr' as const, t }) };
});
vi.mock('@/hooks/useWorkspace', async () => {
  const { store: s } = await import('./helpers/personaPage');
  return {
    useActiveWorkspace: () => ({ workspace: s.workspace, notFound: false }),
    useCurrentWorkspace: () => s.workspace,
    useWorkspacePath: () => (path: string) => `/${s.workspace.slug}${path}`,
  };
});
vi.mock('@/hooks/usePlatformRegion', async () => {
  const { store: s } = await import('./helpers/personaPage');
  return { usePlatformRegion: () => ({ mode: 'multi', allowedLocales: s.locales, canSwitchLanguage: s.locales.length > 1, currency: 'USD' }) };
});
vi.mock('@/pages/app/ai-agent/persona/ModelChoiceSection', () => ({ ModelChoiceSection: () => null }));
// So has the card of the answer languages (answerLanguagesCard.test.tsx).
vi.mock('@/pages/app/ai-agent/persona/AnswerLanguagesSection', () => ({ AnswerLanguagesSection: () => null }));
vi.mock('@/hooks/useWorkspaceAlerts', () => ({ useAiCreditUsedUp: () => false }));
vi.mock('@/hooks/useAiAgent', async () => {
  const React = await import('react');
  const h = await import('./helpers/personaPage');
  return {
    useAiAgentSettings: () => ({ data: React.useSyncExternalStore(h.subscribe, () => h.store.data), isLoading: false }),
    useUpdateAiAgentSettings: () => ({ mutateAsync: h.mutate, isPending: false }),
    useAiAgentDiagnostics: () => ({ data: h.store.diag }),
  };
});
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/lib/ai-agent-api', () => ({ aiAgentApi: { listGuidance: vi.fn(async () => ({ items: [] })) } }));

const BehaviorPage = (await import('@/pages/app/ai-agent/BehaviorPage')).default;

async function open(tone?: string) {
  resetStore(baseSettings({ instructions: tone === undefined ? {} : { tone } }));
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><BehaviorPage /></MemoryRouter>);
  await screen.findByRole('button', { name: enText('aiAgent.guidance.addDefaults') });
}
const radio = (preset: string) => document.getElementById(`persona-tone-${preset}`)
  ?? screen.getByRole('radio', { name: enText(`aiAgent.behavior.tone.${preset}`) });
const chosen = () => ['friendly', 'formal', 'professional'].filter((p) => radio(p).getAttribute('data-state') === 'checked');

beforeEach(() => resetStore());
afterEach(cleanup);

describe('the tone', () => {
  it.each([[undefined, 'friendly'], ['', 'friendly'], [' Formal ', 'formal'], ['professional', 'professional'], ['informal', ''], ['witty and warm', '']])(
    'reads %s as the preset "%s"',
    (raw, preset) => expect(deriveTone(raw)).toBe(preset),
  );

  it('an older text shows as itself, with no preset chosen, and any preset replaces it', async () => {
    await open('witty and warm');
    expect(chosen()).toEqual([]);
    expect(screen.getByText(/witty and warm/)).toBeInTheDocument();
    fireEvent.click(radio('friendly'));
    expect(chosen()).toEqual(['friendly']);
    expect(screen.queryByText(/witty and warm/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(store.patches).toEqual([{ instructions: { tone: 'friendly' } }]));
  });

  it('a preset shows as chosen, with no text beside it', async () => {
    await open('formal');
    expect(chosen()).toEqual(['formal']);
    expect(screen.queryByText(/in your own words/)).not.toBeInTheDocument();
  });
});
