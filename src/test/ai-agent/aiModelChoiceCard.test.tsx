/**
 * The AI section's Behavior page: the "AI model" card
 * (src/pages/app/ai-agent/persona/ModelChoiceSection.tsx; plan key
 * ai_model_choice).
 *
 * Proven: with the key, "Platform default (recommended)" first, then the
 * offered models in the server's order (cheapest first), each with its cost
 * per conversation (Toman in Iran, never Rial; dollars elsewhere) and the
 * conversations of the monthly credit, model names in Latin digits, and the
 * automatic fallback note; an owner's pick saves at once; a member sees it
 * read-only; without the key a locked card with the plan line and an upgrade
 * link and no model name; a saved model no longer offered is said so. Every
 * text is a translation key present in en, fa and tr. The playground has no
 * hard-coded model list any more.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import type { ModelChoiceView } from '@/lib/aiModelChoiceApi';

const h = vi.hoisted(() => ({
  view: null as unknown as ModelChoiceView,
  saved: [] as unknown[],
  edition: 'iran' as 'iran' | 'international',
  usedKeys: new Set<string>(),
}));

vi.mock('@/i18n', async () => {
  const { enText } = await import('./helpers/personaPage');
  return {
    useTranslation: () => ({
      locale: 'en',
      dir: 'ltr',
      t: (key: string, params?: Record<string, string | number>) => { h.usedKeys.add(key); return enText(key, params); },
    }),
  };
});
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => `/acme${p}` }));
vi.mock('@/lib/edition', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/edition')>()),
  currentEdition: () => h.edition,
}));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/aiModelChoiceApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/aiModelChoiceApi')>();
  return {
    ...actual,
    aiModelChoiceApi: {
      get: async () => structuredClone(h.view),
      save: async (_ws: string, choice: unknown) => {
        h.saved.push(choice);
        const opt = h.view.options.find((o) => choice && o.model === (choice as { model: string }).model);
        h.view = { ...h.view, choice: opt ? { provider: opt.provider, model: opt.model, displayName: opt.displayName, inUse: true } : null };
        return structuredClone(h.view);
      },
    },
  };
});

const { ModelChoiceSection } = await import('@/pages/app/ai-agent/persona/ModelChoiceSection');

const VIEW: ModelChoiceView = {
  access: 'edit',
  currency: 'IRR',
  options: [
    { provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna', costPerConversation: 2600, conversationsWithCredit: 500 },
    { provider: 'gemini', model: 'gemini-pro', displayName: 'Gemini Pro', costPerConversation: 26000, conversationsWithCredit: 50 },
  ],
  choice: null,
  monthlyCreditIrr: 1_300_000,
  estimateAssumed: true,
  available: true,
};

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ModelChoiceSection workspaceId="ws-1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.view = structuredClone(VIEW);
  h.saved = [];
  h.edition = 'iran';
  document.body.innerHTML = '';
});

describe('the AI model card', () => {
  it('with the key: platform default first, then the models with their cost in Toman and the credit line', async () => {
    renderCard();
    const radios = await screen.findAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios[0]).toHaveAccessibleName('Platform default (recommended)');
    expect(radios[0]).toBeChecked();
    expect(radios[1]).toHaveAccessibleName('GPT-6 Luna');
    expect(radios[2]).toHaveAccessibleName('Gemini Pro');
    const text = document.body.textContent ?? '';
    // 2600 Rial = 260 Toman; never Rial.
    expect(text).toContain('≈ 260 Toman per conversation');
    expect(text).toContain('≈ 500 conversations with your monthly credit');
    expect(text).not.toMatch(/Rial|IRR/);
    expect(text).toContain(en.aiAgent.persona.model.fallbackNote);
    expect(screen.getByText('GPT-6 Luna')).toHaveAttribute('data-latin-digits');
  });

  it('in the international edition the cost is in dollars', async () => {
    h.edition = 'international';
    h.view = { ...h.view, currency: 'USD', options: [{ ...VIEW.options[0], costPerConversation: 0.0026 }] };
    renderCard();
    await screen.findAllByRole('radio');
    expect(document.body.textContent).toContain('≈ $0.0026 per conversation');
    expect(document.body.textContent).not.toMatch(/Toman|Rial/);
  });

  it('an owner\'s pick saves at once', async () => {
    renderCard();
    const radios = await screen.findAllByRole('radio');
    fireEvent.click(radios[2]);
    await waitFor(() => expect(h.saved).toEqual([{ provider: 'gemini', model: 'gemini-pro' }]));
    await waitFor(() => expect(screen.getAllByRole('radio')[2]).toBeChecked());
    fireEvent.click(screen.getAllByRole('radio')[0]);
    await waitFor(() => expect(h.saved).toEqual([{ provider: 'gemini', model: 'gemini-pro' }, null]));
  });

  it('a member sees it read-only', async () => {
    h.view = { ...h.view, access: 'view' };
    renderCard();
    const radios = await screen.findAllByRole('radio');
    for (const r of radios) expect(r).toBeDisabled();
    expect(document.body.textContent).toContain(en.aiAgent.persona.model.viewOnly);
  });

  it('without the key: a locked card with the plan line and an upgrade link, and no model name', async () => {
    h.view = { ...h.view, access: 'locked', options: [], choice: null, monthlyCreditIrr: null };
    renderCard();
    await screen.findByText(en.billing.plans.feat.ai_model_choice);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.getByRole('link', { name: en.aiAgent.persona.model.upgrade })).toHaveAttribute('href', '/acme/billing');
    expect(document.body.textContent).not.toMatch(/GPT|Gemini|Luna/);
  });

  it('a saved model that is no longer offered is said so, and the platform default is checked', async () => {
    h.view = { ...h.view, choice: { provider: 'openai', model: 'gpt-old', displayName: 'GPT Old', inUse: false } };
    renderCard();
    const radios = await screen.findAllByRole('radio');
    expect(radios[0]).toBeChecked();
    // The name is the saved model's, never put after "answers now".
    expect(screen.getByRole('status').textContent).toMatch(/^Your saved model, .GPT Old., is no longer offered\. The platform default answers now\./);
  });

  it('a stale choice is cleared from its notice: the stored row goes (save null)', async () => {
    h.view = { ...h.view, choice: { provider: 'openai', model: 'gpt-old', displayName: 'GPT Old', inUse: false } };
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: en.aiAgent.persona.model.useDefault }));
    await waitFor(() => expect(h.saved).toEqual([null]));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('a stale choice is cleared by clicking the (already shown) platform default too', async () => {
    h.view = { ...h.view, choice: { provider: 'openai', model: 'gpt-old', displayName: 'GPT Old', inUse: false } };
    renderCard();
    const radios = await screen.findAllByRole('radio');
    expect(radios[0]).toBeChecked();
    fireEvent.click(radios[0]);
    await waitFor(() => expect(h.saved).toEqual([null]));
  });

  it('with no stored choice, clicking the platform default sends nothing', async () => {
    renderCard();
    const radios = await screen.findAllByRole('radio');
    fireEvent.click(radios[0]);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.saved).toEqual([]);
  });

  it('while the catalog cannot be read: a neutral line, no stale notice, no clear button, nothing clickable', async () => {
    h.view = { ...h.view, options: [], catalogOk: false, choice: { provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna', inUse: null } };
    renderCard();
    const radios = await screen.findAllByRole('radio');
    expect(screen.getByRole('status').textContent).toBe(en.aiAgent.persona.model.catalogUnavailable);
    expect(screen.queryByRole('button', { name: en.aiAgent.persona.model.useDefault })).toBeNull();
    expect(document.body.textContent).not.toContain('is no longer offered');
    expect(document.body.textContent).not.toContain(en.aiAgent.persona.model.noOptions);
    for (const r of radios) expect(r).toBeDisabled();
    fireEvent.click(radios[0]);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.saved).toEqual([]);
  });

  it('a member does not get the clear button', async () => {
    h.view = { ...h.view, access: 'view', choice: { provider: 'openai', model: 'gpt-old', displayName: 'GPT Old', inUse: false } };
    renderCard();
    await screen.findAllByRole('radio');
    expect(screen.queryByRole('button', { name: en.aiAgent.persona.model.useDefault })).toBeNull();
  });

  it('every text it uses exists in en, fa and tr', async () => {
    h.usedKeys.clear();
    // Every variant of the card, each rendered to the end.
    const variants: ModelChoiceView[] = [
      { ...VIEW, options: [{ ...VIEW.options[0], costPerConversation: null }], choice: { provider: 'openai', model: 'gpt-old', displayName: 'GPT Old', inUse: false } },
      { ...VIEW, access: 'view', options: [] },
      { ...VIEW, access: 'locked', options: [], choice: null },
      { ...VIEW, options: [], catalogOk: false, choice: null },
    ];
    for (const v of variants) {
      document.body.innerHTML = '';
      h.view = structuredClone(v);
      renderCard();
      if (v.access === 'locked') await screen.findByText(en.billing.plans.feat.ai_model_choice);
      else await screen.findAllByRole('radio');
    }
    for (const key of [
      'aiAgent.persona.model.locked', 'aiAgent.persona.model.upgrade', 'billing.plans.feat.ai_model_choice',
      'aiAgent.persona.model.viewOnly', 'aiAgent.persona.model.notInUse', 'aiAgent.persona.model.useDefault',
      'aiAgent.persona.model.noOptions', 'aiAgent.persona.model.priceIncomplete', 'aiAgent.persona.model.instant',
      'aiAgent.persona.model.catalogUnavailable',
    ]) expect(h.usedKeys, key).toContain(key);
    // Toasts are not rendered here: listed by hand.
    const keys = [
      ...h.usedKeys,
      'aiAgent.persona.model.saved',
      ...Object.keys(en.aiAgent.persona.model.error).map((k) => `aiAgent.persona.model.error.${k}`),
    ];
    const read = (obj: unknown, key: string) => key.split('.').reduce<unknown>((a, p) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[p] : undefined), obj);
    for (const [code, locale] of [['en', en], ['fa', fa], ['tr', tr]] as const) {
      for (const key of keys) expect(typeof read(locale, key), `${code}: ${key}`).toBe('string');
    }
    expect(fa.aiAgent.persona.model.title).toMatch(/[؀-ۿ]/);
    for (const [, locale] of [['fa', fa], ['tr', tr]] as const) {
      expect(JSON.stringify(locale.aiAgent.persona.model)).not.toMatch(/WebYar|RESPOK|ریال|Rial/i);
    }
  });
});

describe('the playground', () => {
  it('has no hard-coded model list and sends the provider with the model', () => {
    const src = readFileSync('src/pages/app/ai-agent/PlaygroundPage.tsx', 'utf8');
    expect(src).not.toContain('CURRENT_OPENAI_MODEL_IDS');
    expect(src).toContain('aiModelChoiceApi.get');
    expect(src).toContain('modelProvider: ref.provider');
  });
});

describe('Settings → Providers', () => {
  it('has no AI card and never reads a workspace provider row', () => {
    const src = readFileSync('src/pages/app/settings/ProvidersPage.tsx', 'utf8');
    expect(src).not.toMatch(/AIProviderCard|provider_type: 'ai'/);
    expect(src).not.toMatch(/\.secrets\b/);
    expect(src).not.toContain('useWorkspaceProviders');
  });
});
