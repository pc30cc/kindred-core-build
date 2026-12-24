/**
 * Super Admin → Providers → AI, the panel (src/features/aiModels): customer
 * prices read Toman in the Iranian edition and USD in the International one
 * (never Rial, never Toman there); the routing's fallbacks reorder with the
 * up and down buttons; a new default asks for confirmation with the old and
 * new price per conversation; the copy comes from the locale (Persian shows
 * no English of its own), and a saved key is never shown back.
 *
 * PR 4 and the interim basis (owner, 2026-12-17): the token profile card
 * says which profile is in use (the assumed 5,500 input / 900 output tokens
 * until a measured one is saved and switched on) and what is saved; it
 * measures (POST /profile/measure) and offers "Save this profile" only for a
 * sample that meets the minimum (300 conversations from 10 workspaces, none
 * over a quarter), sending the window and the figures shown ({ confirm, to,
 * expect }); a refused save (409 measurement_changed, 422 with the sample's
 * problem) shows the server's measurement; the switch needs a saved
 * measurement that qualifies and can always be turned off. The website and
 * the billing page follow the default model whatever the switch, so the line
 * under it names the profile in use, or the fixed amount when a price, the
 * rate or the multiplier is missing; amounts read Toman in Iran and USD
 * elsewhere. The default-change confirmation counts each Human + AI plan with
 * the pricing pages' own function and says the website and the billing page
 * show the "After" numbers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import type { AiModelsOverview, AiModelRow, AiProfileMeasurement } from '@/lib/aiModelsApi';
import { errorText, moveItem, routableModels } from '@/features/aiModels/logic';
import { AiModelsApiError } from '@/lib/aiModelsApi';
import { toast } from '@/hooks/use-toast';
import {
  conversationCostIrr,
  conversationCostUsd,
  perMillionIrr,
  profileSampleProblem,
  type ConversationProfile,
} from '../../../shared/ai/conversationCost';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import AdminAiModelsPanel from '@/features/aiModels/AdminAiModelsPanel';

const FX = '1734042.872597';
const WALLET_RATE = 1734042.872597;
const MULTIPLIER = '4';
/** The assumed profile (owner, 2026-12-17) and the minimum a measurement needs, as the overview sends them. */
const ASSUMED: ConversationProfile = { input_tokens: 5500, output_tokens: 900 };
const MINIMUM = { conversations: 300, workspaces: 10, maxWorkspaceShare: 0.25 };
const LUNA = { provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna' };
/** USD per 1M tokens (input, output) of the three chain models, as their rate cards read. */
const PRICES = { 'gpt-6-luna': ['0.10', '0.50'], 'gpt-5.4-nano': ['0.20', '1.25'], 'gpt-5.4-mini': ['0.75', '4.50'] } as const;

/** An IRR amount in the edition's terms, as the server's inCurrency gives it (elsewhere: ÷ the wallet's USD rate, 6 decimals). */
function customerOf(irr: number, iran: boolean): number {
  return iran ? irr : Math.round((irr / WALLET_RATE) * 1e6) / 1e6;
}

/** A catalog row priced as the server prices it (shared/ai/conversationCost.ts) at the profile in use. */
function modelRow(model: keyof typeof PRICES, chainPosition: number | null, iran: boolean, profile: ConversationProfile): AiModelRow {
  const [input, output] = PRICES[model];
  const irr = conversationCostIrr({ price: { input, output }, fxUsdToIrr: FX, multiplier: MULTIPLIER, profile })!;
  return {
    provider: 'openai', model, displayName: null, kind: 'chat', lifecycle: 'active', storedLifecycle: 'active',
    retiresAt: null, replacement: null, selectable: true, workspaceSelectable: false, capabilities: { json: true, tools: true },
    source: 'catalog', notListedByProvider: false, health: { state: 'ok', until: null }, chainPosition,
    price: { rateCardId: `c-${model}`, version: 1, effectiveFrom: '2026-12-16', input, output, cachedInput: null, embedding: null },
    priced: true, suggestedPrice: null,
    perConversation: { usd: conversationCostUsd({ input, output }, profile), irr, customer: customerOf(irr, iran) },
    customerPer1M: {
      input: customerOf(perMillionIrr(input, FX, MULTIPLIER)!, iran),
      output: customerOf(perMillionIrr(output, FX, MULTIPLIER)!, iran),
    },
  };
}

type SavedProfile = NonNullable<AiModelsOverview['profile']['saved']>;
/** A saved measurement that meets the minimum: 420 conversations from 14 workspaces. */
const SAVED_QUALIFIES: SavedProfile = {
  input_tokens: 5800, output_tokens: 950, sampleSize: 420, workspaces: 14, windowDays: 30, measuredAt: '2026-12-16T00:00:00.000Z', qualifies: true,
};
/** A saved measurement below the minimum: the 29 conversations of one workspace. */
const SAVED_BELOW: SavedProfile = {
  input_tokens: 5335, output_tokens: 921, sampleSize: 29, workspaces: 1, windowDays: 30, measuredAt: '2026-12-16T00:00:00.000Z', qualifies: false,
};

/**
 * The overview as the server sends it: the profile in use is the saved
 * measurement only when the switch is on and it qualifies (shared
 * profileInUse), else the assumed one; every price per conversation and the
 * website's basis (the effective default, gpt-6-luna, whatever the switch)
 * are counted at that profile.
 */
function overview(edition: 'iran' | 'international', saved: SavedProfile | null = null, switchOn = false): AiModelsOverview {
  const iran = edition === 'iran';
  const measured = switchOn && !!saved?.qualifies;
  const inUse: ConversationProfile = measured && saved ? { input_tokens: saved.input_tokens, output_tokens: saved.output_tokens } : ASSUMED;
  // International: customer amounts in USD (USD per 1M × 4), never the IRR figures.
  const models = [
    modelRow('gpt-6-luna', 0, iran, inUse),
    modelRow('gpt-5.4-nano', 1, iran, inUse),
    modelRow('gpt-5.4-mini', 2, iran, inUse),
  ];
  return {
    edition,
    currency: iran ? 'IRR' : 'USD',
    fxUsdToIrr: FX,
    walletRate: iran ? null : WALLET_RATE,
    multiplier: MULTIPLIER,
    priceComplete: true,
    aiBillingMode: 'ENFORCED',
    encryptionAvailable: true,
    runtimeConfigured: true,
    profile: {
      ...inUse,
      measured,
      assumed: { ...ASSUMED },
      saved,
      windowDays: saved?.windowDays ?? null,
      measuredAt: saved?.measuredAt ?? null,
      sampleSize: saved?.sampleSize ?? null,
      usedForPublicPrices: switchOn,
      minimum: { ...MINIMUM },
    },
    publicBasis: {
      costIrr: models[0].perConversation.irr!, customer: models[0].perConversation.customer, followsModel: true, model: LUNA,
    },
    providers: [{
      id: 'openai', label: 'OpenAI', requiresBaseUrl: false, embeddings: true, takesOrgId: true, keyOptional: false, json: true, tools: true,
      provider: 'openai', enabled: true, secretSet: true, fingerprint: 'abcd1234abcd1234', keyUnreadable: false, baseUrl: null, orgId: null,
      options: {}, lastTest: null, modelsSyncedAt: null, updatedAt: null, updatedBy: null, usable: true,
    }],
    models,
    routing: {
      version: 2,
      chain: [{ provider: 'openai', model: 'gpt-6-luna' }, { provider: 'openai', model: 'gpt-5.4-nano' }, { provider: 'openai', model: 'gpt-5.4-mini' }],
      embedding: { provider: 'openai', model: 'text-embedding-3-small' },
      failover: { max_attempts: 3, interactive_deadline_ms: 40000, background_deadline_ms: 90000 },
    },
    health: [],
    legacy: null,
    humanAiPlans: [{ slug: 'business-ai', name: 'Business + AI', localizedNames: { fa: 'تجاری + هوش مصنوعی' }, aiCreditIrr: 50_000_000 }],
  };
}

/** The website on the fixed amount (no priced default, FX or multiplier): AI_CONVERSATION_COST_IRR, 7,000 Rial, no model followed. */
function onFixedAmount(o: AiModelsOverview): AiModelsOverview {
  return { ...o, publicBasis: { costIrr: 7000, customer: customerOf(7000, o.edition === 'iran'), followsModel: false, model: LUNA } };
}

let current: AiModelsOverview;
const WINDOW = { window_days: 30, from: '2026-11-16T00:00:00.000Z', to: '2026-12-16T00:00:00.000Z', truncated: false };
/** 12 conversations of one workspace: below the minimum (sample_too_small). */
const SMALL: AiProfileMeasurement = {
  input_tokens: 6500, output_tokens: 600, cached_input_tokens: 500, sample_size: 12, turns: 40,
  workspaces: 1, largest_workspace_conversations: 12, ...WINDOW,
};
/** 420 conversations from 14 workspaces, the largest 60 (a seventh): meets the minimum. */
const ENOUGH: AiProfileMeasurement = {
  input_tokens: 5800, output_tokens: 950, cached_input_tokens: 1200, sample_size: 420, turns: 1260,
  workspaces: 14, largest_workspace_conversations: 60, ...WINDOW,
};
/** What the fake server's 30-day window reads now (POST /profile/measure). */
let usage: AiProfileMeasurement;
const requests: Array<{ url: string; method: string; body: unknown }> = [];

/**
 * POST /profile/measure as the route answers it: a preview reports the
 * measurement and its problem; a save needs `to` and `expect`, answers 409
 * measurement_changed when the window reads differently, 422 with the
 * problem when the sample falls short, else saves.
 */
function measureAnswer(sent: Record<string, unknown>): [number, unknown] {
  const problem = profileSampleProblem(usage);
  if (sent.confirm !== true) return [200, { measurement: usage, problem, saved: false }];
  const seen = sent.expect as { input_tokens: number; output_tokens: number; sample_size: number } | undefined;
  if (typeof sent.to !== 'string' || !seen) return [400, { error: 'measurement_required' }];
  if (seen.input_tokens !== usage.input_tokens || seen.output_tokens !== usage.output_tokens || seen.sample_size !== usage.sample_size) {
    return [409, { error: 'measurement_changed', measurement: usage, problem }];
  }
  if (problem) return [422, { error: problem, measurement: usage, problem }];
  return [200, { measurement: usage, problem: null, saved: true, profile: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens } }];
}

beforeEach(() => {
  requests.length = 0;
  usage = SMALL;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    const sent = init?.body ? JSON.parse(String(init.body)) : {};
    const [status, body] = url.endsWith('/overview')
      ? [200, current]
      : url.endsWith('/profile/measure')
        ? measureAnswer(sent)
        : [200, { success: true, routing: current.routing, legacyMirror: 'updated' }];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

function renderPanel(locale: 'en' | 'fa' | 'tr' = 'en') {
  const translations = { en, fa, tr }[locale];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <I18nProvider initialLocale={locale} initialTranslations={translations}>
          <AdminAiModelsPanel />
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openTab(name: string) {
  const tab = await screen.findByRole('tab', { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

/** A locale string with its {{placeholders}} filled in. */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '');
}

const measureRequests = () => requests.filter((r) => r.url === '/api/admin/ai/profile/measure');

describe('customer prices follow the edition', () => {
  it('Iran: Toman, never Rial', async () => {
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.models);
    const cells = await screen.findAllByTestId('per-conversation');
    // gpt-6-luna at the assumed 5,500 / 900: USD 0.001 × 4 × FX = 6,936 IRR, ÷ 10.
    expect(cells[0].textContent).toBe('694 Toman');
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/Rial|IRR|ریال/);
  });

  it('International: USD, never Toman or Rial', async () => {
    current = overview('international');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.models);
    const cells = await screen.findAllByTestId('per-conversation');
    // gpt-5.4-nano at the assumed 5,500 / 900: USD 0.002225 × 4.
    expect(cells[1].textContent).toBe('$0.0089');
    const luna = document.querySelector('[data-model="openai/gpt-6-luna"]')!;
    expect(luna.querySelectorAll('td')[4].textContent).toBe('$0.40 · $2.00');
    expect(document.body.textContent ?? '').not.toMatch(/Toman|تومان|Rial|IRR|ریال/);
  });

  it('a saved key is never shown back, only its fingerprint', async () => {
    current = overview('iran');
    renderPanel('en');
    const input = await screen.findByLabelText(en.adminAiModels.providers.apiKey);
    expect((input as HTMLInputElement).value).toBe('');
    expect(input.getAttribute('type')).toBe('password');
    expect(screen.getByText(/abcd1234abcd1234/)).toBeTruthy();
  });
});

describe('routing', () => {
  it('moveItem swaps neighbours and ignores the ends', () => {
    expect(moveItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
  });

  it('reorders the fallbacks with the arrows and saves the new order', async () => {
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    const list = await screen.findByTestId('fallbacks');
    expect([...list.querySelectorAll('li')].map((li) => li.getAttribute('data-ref'))).toEqual(['openai/gpt-5.4-nano', 'openai/gpt-5.4-mini']);
    fireEvent.click(within(list.querySelectorAll('li')[1] as HTMLElement).getByRole('button', { name: en.adminAiModels.routing.moveUp }));
    expect([...list.querySelectorAll('li')].map((li) => li.getAttribute('data-ref'))).toEqual(['openai/gpt-5.4-mini', 'openai/gpt-5.4-nano']);
    fireEvent.click(screen.getByRole('button', { name: en.adminAiModels.routing.save }));
    await waitFor(() => expect(requests.some((r) => r.method === 'PUT')).toBe(true));
    const put = requests.find((r) => r.method === 'PUT')!;
    expect(put.url).toBe('/api/admin/ai/routing');
    expect((put.body as { chain: unknown[] }).chain).toEqual([
      { provider: 'openai', model: 'gpt-6-luna' }, { provider: 'openai', model: 'gpt-5.4-mini' }, { provider: 'openai', model: 'gpt-5.4-nano' },
    ]);
  });
});

/** Text a Persian reader sees outside Latin islands (model ids, prices, URLs), with the words that are Latin by nature. */
function latinOutsideIslands(root: HTMLElement): string[] {
  // Latin by nature, and the shared dialog's screen-reader "Close" (src/components/ui/dialog.tsx, not this panel's copy).
  const ALLOWED = /\b(API|JSON|USD|https|Close)\b/g;
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest('[data-latin-digits], [dir="ltr"], script, style')) continue;
    const text = (n.textContent ?? '').replace(ALLOWED, '');
    if (/[A-Za-z]{2,}/.test(text)) out.push(text.trim());
  }
  return out;
}

it('a price typed on a Persian keyboard is previewed and published as the figure it is', async () => {
  current = overview('iran');
  renderPanel('fa');
  await openTab(fa.adminAiModels.tabs.models);
  fireEvent.click((await screen.findAllByRole('button', { name: fa.adminAiModels.models.editPrice }))[0]);
  const dialog = await screen.findByRole('dialog');
  const type = (label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
  type(fa.adminAiModels.price.input, '۰٫۱۰');
  type(fa.adminAiModels.price.output, '۰٫۵');
  type(fa.adminAiModels.price.cachedInput, '۰٫۰۱');
  expect(within(dialog).getByTestId('price-preview')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: fa.adminAiModels.price.publish }));
  await waitFor(() => expect(requests.find((r) => r.method !== 'GET')?.body).toMatchObject({ input: '0.10', output: '0.5', cachedInput: '0.01' }));
});

describe('the copy comes from the locale', () => {
  it('a provider whose last test failed does not read as ready', async () => {
    const base = overview('iran');
    current = { ...base, providers: [{ ...base.providers[0], lastTest: { at: '2026-12-16T00:00:00.000Z', ok: false, error: 'refused', latencyMs: 90 } }] };
    renderPanel('fa');
    await screen.findByRole('tab', { name: fa.adminAiModels.tabs.models });
    await openTab(fa.adminAiModels.tabs.providers);
    expect(await screen.findByText(fa.adminAiModels.providers.lastTestFailed)).toBeInTheDocument();
    expect(screen.queryByText(fa.adminAiModels.providers.ready)).toBeNull();
  });

  it('Persian: no English word outside the Latin islands, on every tab and in the price dialog', async () => {
    current = { ...overview('iran'), legacy: { provider: 'openai', model: 'gpt-5.4-nano', imported: true },
      health: [{ provider: 'openai', model: 'gpt-5-nano', state: 'dead', failureClass: 'model_unavailable', cooldownUntil: new Date(Date.now() + 3600_000).toISOString(), consecutiveFailures: 1, lastError: 'The model does not exist', lastFailureAt: null, lastSuccessAt: null, updatedAt: null }] };
    renderPanel('fa');
    await screen.findByRole('tab', { name: fa.adminAiModels.tabs.models });
    for (const tab of ['providers', 'models', 'routing', 'health'] as const) {
      await openTab(fa.adminAiModels.tabs[tab]);
      await waitFor(() => expect(document.body.textContent).toContain(fa.adminAiModels.tabs[tab]));
      expect(latinOutsideIslands(document.body), tab).toEqual([]);
    }
    await openTab(fa.adminAiModels.tabs.models);
    fireEvent.click((await screen.findAllByRole('button', { name: fa.adminAiModels.models.editPrice }))[0]);
    const dialog = await screen.findByRole('dialog');
    expect(latinOutsideIslands(dialog)).toEqual([]);
  });

  it('Persian: the profile card with a saved measurement below the minimum and a result below it has no English word', async () => {
    current = overview('iran', SAVED_BELOW, false);
    renderPanel('fa');
    await openTab(fa.adminAiModels.tabs.routing);
    fireEvent.click(await screen.findByTestId('ai-profile-measure'));
    await screen.findByTestId('ai-profile-below-minimum');
    const card = screen.getByTestId('ai-profile-card');
    expect(screen.getByTestId('ai-profile-stored').textContent).toContain(fa.adminAiModels.profile.savedBelowMinimum);
    expect(latinOutsideIslands(card)).toEqual([]);
  });

  it('Persian shows the Persian tabs and none of the English panel copy', async () => {
    current = overview('iran');
    renderPanel('fa');
    await screen.findByRole('tab', { name: fa.adminAiModels.tabs.models });
    const text = document.body.textContent ?? '';
    for (const english of [en.adminAiModels.tabs.providers, en.adminAiModels.tabs.routing, en.adminAiModels.description, en.adminAiModels.providers.save]) {
      expect(text).not.toContain(english);
    }
    expect(text).toContain(fa.adminAiModels.description);
    expect(text).toContain(fa.adminAiModels.tabs.health);
  });

  it('every locale has the same keys', () => {
    const keys = (o: unknown, p = ''): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
      v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]);
    expect(keys(fa.adminAiModels).sort()).toEqual(keys(en.adminAiModels).sort());
    expect(keys(tr.adminAiModels).sort()).toEqual(keys(en.adminAiModels).sort());
  });
});

describe('the token profile (PR 4, interim basis 2026-12-17)', () => {
  it('nothing saved: the assumed 5,500 / 900 is in use, no measurement is saved, and there is nothing to save yet', async () => {
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    expect((await screen.findByTestId('ai-profile-in-use')).textContent)
      .toBe(fill(en.adminAiModels.profile.inUseAssumed, { input: '5,500', output: '900' }));
    expect(screen.getByTestId('ai-profile-stored').textContent).toBe(en.adminAiModels.profile.notMeasured);
    expect(screen.queryByTestId('ai-profile-save')).toBeNull();
    expect(screen.queryByTestId('ai-profile-result')).toBeNull();
  });

  it('a saved measurement below the minimum is shown and said not to be used; the assumed profile stays in use', async () => {
    current = overview('iran', SAVED_BELOW, false);
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    expect((await screen.findByTestId('ai-profile-in-use')).textContent)
      .toBe(fill(en.adminAiModels.profile.inUseAssumed, { input: '5,500', output: '900' }));
    const stored = screen.getByTestId('ai-profile-stored').textContent ?? '';
    expect(stored).toContain(fill(en.adminAiModels.profile.measuredLine, {
      input: '5,335', output: '921', sample: '29', workspaces: '1', days: '30',
      date: new Date(SAVED_BELOW.measuredAt!).toLocaleDateString('en'),
    }));
    expect(stored).toContain(en.adminAiModels.profile.savedBelowMinimum);
  });

  it('a qualifying saved measurement with the switch on is the profile in use', async () => {
    current = overview('iran', SAVED_QUALIFIES, true);
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    expect((await screen.findByTestId('ai-profile-in-use')).textContent)
      .toBe(fill(en.adminAiModels.profile.inUseMeasured, { input: '5,800', output: '950' }));
    const stored = screen.getByTestId('ai-profile-stored').textContent ?? '';
    expect(stored).toContain('5,800 input · 950 output tokens, from 420 conversations in 14 workspaces over 30 days');
    expect(stored).not.toContain(en.adminAiModels.profile.savedBelowMinimum);
  });

  const below: Array<[string, AiProfileMeasurement]> = [
    ['sample_too_small', SMALL],
    ['too_few_workspaces', { ...ENOUGH, workspaces: 4, largest_workspace_conversations: 105 }],
    ['workspace_dominates', { ...ENOUGH, largest_workspace_conversations: 200 }],
  ];
  for (const [problem, measurement] of below) {
    it(`a measurement below the minimum (${problem}) says why and offers no save`, async () => {
      expect(profileSampleProblem(measurement)).toBe(problem);
      usage = measurement;
      current = overview('iran');
      renderPanel('en');
      await openTab(en.adminAiModels.tabs.routing);
      fireEvent.click(await screen.findByTestId('ai-profile-measure'));
      const result = await screen.findByTestId('ai-profile-result');
      expect(result.textContent).toContain(`from ${measurement.sample_size} conversations in ${measurement.workspaces} workspaces`);
      // The specific reason first, then the rule it fails.
      expect(screen.getByTestId('ai-profile-below-minimum').textContent).toBe(`${en.adminAiModels.errors[problem as keyof typeof en.adminAiModels.errors]} ${fill(en.adminAiModels.profile.belowMinimum, {
        conversations: '300', workspaces: '10', share: '25',
      })}`);
      expect(screen.queryByTestId('ai-profile-save')).toBeNull();
      expect(measureRequests()).toHaveLength(1);
      expect(measureRequests()[0].body).toEqual({});
    });
  }

  it('no AI conversation in the window: says so, with nothing to save', async () => {
    usage = { ...ENOUGH, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, sample_size: 0, turns: 0, workspaces: 0, largest_workspace_conversations: 0 };
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    fireEvent.click(await screen.findByTestId('ai-profile-measure'));
    expect((await screen.findByTestId('ai-profile-result')).textContent).toBe(en.adminAiModels.profile.noSample);
    expect(screen.queryByTestId('ai-profile-below-minimum')).toBeNull();
    expect(screen.queryByTestId('ai-profile-save')).toBeNull();
  });

  it('a measurement that meets the minimum offers "Save this profile", which sends the window and the figures shown', async () => {
    vi.mocked(toast).mockClear();
    usage = ENOUGH;
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    fireEvent.click(await screen.findByTestId('ai-profile-measure'));
    const result = await screen.findByTestId('ai-profile-result');
    expect(result.textContent).toContain('5,800 input (of which 1,200 cached) · 950 output tokens per conversation, from 420 conversations in 14 workspaces and 1,260 AI turns');
    expect(screen.queryByTestId('ai-profile-below-minimum')).toBeNull();
    const overviewReads = requests.filter((r) => r.url.endsWith('/overview')).length;
    fireEvent.click(screen.getByTestId('ai-profile-save'));
    await waitFor(() => expect(measureRequests()).toHaveLength(2));
    expect(measureRequests()[0].body).toEqual({});
    expect(measureRequests()[1]).toMatchObject({
      method: 'POST',
      body: { confirm: true, to: '2026-12-16T00:00:00.000Z', expect: { input_tokens: 5800, output_tokens: 950, sample_size: 420 } },
    });
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledWith({ title: en.adminAiModels.profile.saved }));
    // The overview is read again, so the card shows what is saved now.
    await waitFor(() => expect(requests.filter((r) => r.url.endsWith('/overview')).length).toBeGreaterThan(overviewReads));
  });

  it('a save refused because the usage read differently (409) shows the new figures, says why, and the next save sends those', async () => {
    vi.mocked(toast).mockClear();
    usage = ENOUGH;
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    fireEvent.click(await screen.findByTestId('ai-profile-measure'));
    await screen.findByTestId('ai-profile-save');
    // More usage arrived in the same window before the save.
    const changed: AiProfileMeasurement = { ...ENOUGH, input_tokens: 5810, output_tokens: 948, sample_size: 433, turns: 1299, largest_workspace_conversations: 62 };
    usage = changed;
    fireEvent.click(screen.getByTestId('ai-profile-save'));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledWith({ title: en.adminAiModels.errors.measurement_changed, variant: 'destructive' }));
    const result = await screen.findByTestId('ai-profile-result');
    await waitFor(() => expect(result.textContent).toContain('from 433 conversations in 14 workspaces'));
    expect(result.textContent).toContain('5,810 input');
    expect(result.textContent).not.toContain('420 conversations');
    // Still a sample that meets the minimum: the save names the new figures.
    fireEvent.click(screen.getByTestId('ai-profile-save'));
    await waitFor(() => expect(measureRequests()).toHaveLength(3));
    expect(measureRequests()[2].body).toEqual({
      confirm: true, to: '2026-12-16T00:00:00.000Z', expect: { input_tokens: 5810, output_tokens: 948, sample_size: 433 },
    });
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledWith({ title: en.adminAiModels.profile.saved }));
  });

  it('a save refused because the sample falls short (422) shows that measurement and takes the save away', async () => {
    vi.mocked(toast).mockClear();
    usage = ENOUGH;
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    fireEvent.click(await screen.findByTestId('ai-profile-measure'));
    await screen.findByTestId('ai-profile-save');
    // The same figures, but the server counts the workspaces again and finds 4.
    usage = { ...ENOUGH, workspaces: 4, largest_workspace_conversations: 105 };
    fireEvent.click(screen.getByTestId('ai-profile-save'));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledWith({ title: en.adminAiModels.errors.too_few_workspaces, variant: 'destructive' }));
    await screen.findByTestId('ai-profile-below-minimum');
    expect(screen.getByTestId('ai-profile-result').textContent).toContain('from 420 conversations in 4 workspaces');
    expect(screen.queryByTestId('ai-profile-save')).toBeNull();
  });

  it('the switch cannot be turned on without a saved measurement, nor with one below the minimum', async () => {
    current = overview('iran');
    const { unmount } = renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    const none = await screen.findByTestId('ai-public-prices');
    expect(none.getAttribute('aria-checked')).toBe('false');
    expect(none.hasAttribute('disabled')).toBe(true);
    unmount();

    current = overview('iran', SAVED_BELOW, false);
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    const below = await screen.findByTestId('ai-public-prices');
    expect(below.hasAttribute('disabled')).toBe(true);
    fireEvent.click(below);
    // Give a mutation the chance to send before saying none did.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests.some((r) => r.url === '/api/admin/ai/profile/public-prices')).toBe(false);
    expect(below.getAttribute('aria-checked')).toBe('false');
  });

  it('with a qualifying saved measurement the switch turns on (PUT enabled: true)', async () => {
    current = overview('iran', SAVED_QUALIFIES, false);
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    const sw = await screen.findByTestId('ai-public-prices');
    expect(sw.hasAttribute('disabled')).toBe(false);
    fireEvent.click(sw);
    await waitFor(() => expect(requests.some((r) => r.url === '/api/admin/ai/profile/public-prices')).toBe(true));
    expect(requests.find((r) => r.url === '/api/admin/ai/profile/public-prices')).toMatchObject({ method: 'PUT', body: { enabled: true } });
  });

  for (const saved of [SAVED_QUALIFIES, SAVED_BELOW]) {
    it(`while on it can always be turned off (saved measurement ${saved.qualifies ? 'qualifies' : 'below the minimum'})`, async () => {
      current = overview('iran', saved, true);
      renderPanel('en');
      await openTab(en.adminAiModels.tabs.routing);
      const sw = await screen.findByTestId('ai-public-prices');
      expect(sw.getAttribute('aria-checked')).toBe('true');
      expect(sw.hasAttribute('disabled')).toBe(false);
      fireEvent.click(sw);
      await waitFor(() => expect(requests.some((r) => r.url === '/api/admin/ai/profile/public-prices')).toBe(true));
      expect(requests.find((r) => r.url === '/api/admin/ai/profile/public-prices')).toMatchObject({ method: 'PUT', body: { enabled: false } });
    });
  }

  it('Iran: customers count a conversation in Toman, never Rial', async () => {
    current = overview('iran');
    renderPanel('fa');
    await openTab(fa.adminAiModels.tabs.routing);
    const line = await screen.findByTestId('ai-public-basis');
    expect(line.textContent).toMatch(/تومان/);
    expect(document.body.textContent ?? '').not.toMatch(/Rial|IRR|ریال/);
  });

  it('International: in USD, never Toman or Rial', async () => {
    current = overview('international');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    const line = await screen.findByTestId('ai-public-basis');
    // gpt-6-luna at the assumed profile: 6,936 IRR ÷ the wallet's USD rate = $0.004.
    expect(line.textContent).toContain('$0.004 (gpt-6-luna)');
    expect(document.body.textContent ?? '').not.toMatch(/Toman|تومان|Rial|IRR|ریال/);
  });

  // [switch on, plan counts now and after, price per conversation now and after]
  const confirmCases: Array<[boolean, string, string, string, string]> = [
    // The assumed 5,500 / 900: luna 6,936 IRR, nano 15,433; 50,000,000 / 6,936 = 7,209 → 7,200; / 15,433 = 3,240 → 3,200.
    [false, '≈ 7,200', '≈ 3,200', '694 Toman', '1,543 Toman'],
    // The measured 5,800 / 950 in use: luna 7,318 IRR, nano 16,283; / 7,318 = 6,832 → 6,800; / 16,283 = 3,071 → 3,100.
    [true, '≈ 6,800', '≈ 3,100', '732 Toman', '1,628 Toman'],
  ];
  for (const [on, plansNow, plansAfter, perNow, perAfter] of confirmCases) {
    it(`the default-change confirmation counts each plan like the pricing pages at the profile in use and says the website and the billing page follow (switch ${on ? 'on' : 'off'})`, async () => {
      // Radix Select needs these in jsdom.
      Element.prototype.scrollIntoView ??= vi.fn();
      Element.prototype.hasPointerCapture ??= vi.fn(() => false);
      Element.prototype.releasePointerCapture ??= vi.fn();
      current = overview('iran', SAVED_QUALIFIES, on);
      renderPanel('en');
      await openTab(en.adminAiModels.tabs.routing);
      await screen.findByTestId('fallbacks');
      // Move gpt-5.4-nano to the head: remove the current head's row by choosing a new default.
      const trigger = screen.getByTestId('default-model');
      fireEvent.keyDown(trigger, { key: 'Enter' });
      fireEvent.click(await screen.findByRole('option', { name: /gpt-5\.4-nano/ }));
      fireEvent.click(screen.getByRole('button', { name: en.adminAiModels.routing.save }));
      const table = await screen.findByTestId('confirm-default');
      const row = table.querySelector('tr[data-plan="business-ai"]')!;
      const [, now, after] = [...row.querySelectorAll('td')].map((td) => td.textContent);
      expect(now).toBe(plansNow);
      expect(after).toBe(plansAfter);
      expect(screen.getByTestId('confirm-old-conversation').textContent).toBe(perNow);
      expect(screen.getByTestId('confirm-new-conversation').textContent).toBe(perAfter);
      // One note whatever the switch: the website follows the model too.
      expect(screen.getByTestId('confirm-public-note').textContent).toBe(en.adminAiModels.routing.confirmPublic);
    });
  }
});

describe('the provider card follows the server', () => {
  it('after a change made elsewhere it shows the new state, and Save sends only what was changed here', async () => {
    current = overview('iran');
    current.providers[0] = { ...current.providers[0], enabled: false, usable: false, updatedAt: '2026-12-16T10:00:00Z' };
    renderPanel('en');
    const card = async () => (await screen.findByText('OpenAI')).closest('[data-provider="openai"]') as HTMLElement;
    expect(within(await card()).getByRole('switch').getAttribute('aria-checked')).toBe('false');

    // "Move the current key here" turned it on (the overview is read again).
    current = overview('iran');
    current.providers[0] = { ...current.providers[0], enabled: true, usable: true, baseUrl: 'https://gateway.example.test/v1', updatedAt: '2026-12-16T10:05:00Z' };
    fireEvent.click(within(await card()).getByRole('button', { name: en.adminAiModels.providers.test }));
    await waitFor(async () => expect(within(await card()).getByRole('switch').getAttribute('aria-checked')).toBe('true'));
    expect((within(await card()).getByLabelText(en.adminAiModels.providers.baseUrl) as HTMLInputElement).value).toBe('https://gateway.example.test/v1');

    fireEvent.change(within(await card()).getByLabelText(en.adminAiModels.providers.orgId), { target: { value: 'org-1' } });
    fireEvent.click(within(await card()).getByRole('button', { name: en.adminAiModels.providers.save }));
    await waitFor(() => expect(requests.some((r) => r.method === 'PUT')).toBe(true));
    expect(requests.find((r) => r.method === 'PUT')!.body).toEqual({ orgId: 'org-1' });
  });
});

describe('health rows', () => {
  it('a mark whose end has passed reads expired and needs no Clear', async () => {
    current = { ...overview('iran'), health: [
      { provider: 'openai', model: 'gpt-5-nano', state: 'dead', failureClass: 'model_unavailable', cooldownUntil: new Date(Date.now() - 1000).toISOString(), consecutiveFailures: 1, lastError: null, lastFailureAt: null, lastSuccessAt: null, updatedAt: null },
      { provider: 'openai', model: 'gpt-4o-mini', state: 'cooling', failureClass: 'rate_limited', cooldownUntil: new Date(Date.now() + 60_000).toISOString(), consecutiveFailures: 1, lastError: null, lastFailureAt: null, lastSuccessAt: null, updatedAt: null },
    ] };
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.health);
    const expired = await waitFor(() => document.querySelector('[data-health="openai/gpt-5-nano"]') as HTMLElement);
    expect(expired.querySelector('[data-state]')!.getAttribute('data-state')).toBe('expired');
    expect(within(expired).queryByRole('button', { name: en.adminAiModels.health.clear })).toBeNull();
    const cooling = document.querySelector('[data-health="openai/gpt-4o-mini"]') as HTMLElement;
    expect(within(cooling).getByRole('button', { name: en.adminAiModels.health.clear })).toBeTruthy();
    // The live mark is listed first.
    const rows = [...document.querySelectorAll('[data-health]')].map((r) => r.getAttribute('data-health'));
    expect(rows).toEqual(['openai/gpt-4o-mini', 'openai/gpt-5-nano']);
  });
});

describe('the earlier plaintext key', () => {
  it('has its own card and a confirmed removal', async () => {
    current = { ...overview('iran'), legacy: { provider: 'openai', model: 'gpt-5.4-nano', imported: true } };
    renderPanel('en');
    const card = await screen.findByTestId('legacy-key-card');
    fireEvent.click(within(card).getByRole('button', { name: en.adminAiModels.legacy.remove }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(en.adminAiModels.legacy.removeBody);
    fireEvent.click(within(dialog).getByRole('button', { name: en.adminAiModels.legacy.remove }));
    await waitFor(() => expect(requests.some((r) => r.url === '/api/admin/ai/legacy/remove-key' && r.method === 'POST')).toBe(true));
  });
});

describe('refusals and an incomplete price', () => {
  const t = ((key: string) => {
    const path = key.split('.');
    let v: unknown = en;
    for (const p of path) v = (v as Record<string, unknown>)?.[p];
    return typeof v === 'string' ? v : key;
  }) as never;

  it('a refusal about the embedding provider says so, not "a chain model"', () => {
    expect(errorText(t, new AiModelsApiError('price_required', 422, 'embedding'), 'routing')).toBe(en.adminAiModels.routing.errors.price_required_embedding);
    expect(errorText(t, new AiModelsApiError('price_required', 422, 'chain.1'), 'routing')).toBe(en.adminAiModels.routing.errors.price_required);
    expect(errorText(t, new AiModelsApiError('price_incomplete', 422), 'models')).toBe(en.adminAiModels.models.errors.price_incomplete);
  });

  it('a refused price names its field, and a refused model list shows what the provider said', async () => {
    const refuse = (body: unknown, status: number) => vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify(body), { status }));
    current = overview('international');
    renderPanel();
    await openTab(en.adminAiModels.tabs.providers);
    await screen.findAllByRole('button', { name: en.adminAiModels.providers.sync });
    refuse({ error: 'provider_error', message: 'Incorrect API key provided' }, 424);
    fireEvent.click(screen.getAllByRole('button', { name: en.adminAiModels.providers.sync })[0]);
    expect(await screen.findByText('Incorrect API key provided')).toBeInTheDocument();
    expect(document.body.textContent).toContain(fill(en.adminAiModels.providers.syncFailed, { error: 'Incorrect API key provided' }));

    await openTab(en.adminAiModels.tabs.models);
    fireEvent.click((await screen.findAllByRole('button', { name: en.adminAiModels.models.editPrice }))[0]);
    refuse({ error: 'invalid_field', field: 'output' }, 400);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.adminAiModels.price.publish }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'Output: enter a number, for example 0.50.', variant: 'destructive' }));
  });

  it('a profile refusal (the sample, a changed or a missing measurement) reads in words, never a raw code', () => {
    for (const code of ['no_sample', 'profile_required', 'sample_too_small', 'too_few_workspaces', 'workspace_dominates', 'measurement_changed', 'measurement_required'] as const) {
      const text = errorText(t, new AiModelsApiError(code, 422));
      expect(text, code).toBe(en.adminAiModels.errors[code]);
      expect(text, code).not.toContain(code);
    }
  });

  it('without a customer price nothing is routable and the switches are locked; turning Enabled off sends both switches off', async () => {
    expect(routableModels({ ...overview('iran'), priceComplete: false })).toEqual([]);
    current = overview('iran');
    current.models = current.models.map((m) => ({ ...m, selectable: false }));
    current.priceComplete = false;
    const { unmount } = renderPanel('en');
    await openTab(en.adminAiModels.tabs.models);
    const row = await waitFor(() => document.querySelector('[data-model="openai/gpt-6-luna"]') as HTMLElement);
    const [enabled, offered] = within(row).getAllByRole('switch');
    expect(enabled.hasAttribute('disabled')).toBe(true);
    expect(offered.hasAttribute('disabled')).toBe(true);
    unmount();

    current = overview('iran');
    current.models = current.models.map((m) => ({ ...m, workspaceSelectable: true }));
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.models);
    const row2 = await waitFor(() => document.querySelector('[data-model="openai/gpt-5.4-mini"]') as HTMLElement);
    fireEvent.click(within(row2).getAllByRole('switch')[0]);
    await waitFor(() => expect(requests.some((r) => r.method === 'PUT')).toBe(true));
    expect(requests.find((r) => r.method === 'PUT')!.body).toEqual({ selectable: false, workspaceSelectable: false });
  });
});

describe('moving the earlier key: each skipped fallback says why', () => {
  for (const locale of ['en', 'fa', 'tr'] as const) {
    it(`${locale}: the toast names the real reason of every skip, with the model ids Latin`, async () => {
      vi.mocked(toast).mockClear();
      current = { ...overview('iran'), legacy: { provider: 'openai', model: 'gpt-5.4-nano', imported: false } };
      const skipped = [
        { model: 'gpt-5-nano', reason: 'model_retired' },
        { model: 'gpt-5.5', reason: 'price_required' },
        { model: 'gpt-5.4', reason: 'chain_too_long' },
      ];
      vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(
        JSON.stringify(url.endsWith('/overview') ? current : { success: true, provider: 'openai', model: 'gpt-5.4-nano', chained: true, fallbacks: [], skipped }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )));
      const words = { en, fa, tr }[locale].adminAiModels;
      renderPanel(locale);
      fireEvent.click(await screen.findByRole('button', { name: words.banners.legacyImport }));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
      const { description } = vi.mocked(toast).mock.calls[0][0] as { description: React.ReactElement };
      const { container } = render(<I18nProvider initialLocale={locale} initialTranslations={{ en, fa, tr }[locale]}>{description}</I18nProvider>);
      const text = container.textContent ?? '';
      expect(text).toContain(words.legacy.skipped);
      for (const s of skipped) {
        expect(text).toContain(`${s.model}: ${(words.legacy.reasons as Record<string, string>)[s.reason]}`);
      }
      // One blanket "(no price)" is gone: a retired model is not called unpriced.
      expect(text.match(new RegExp(words.legacy.reasons.price_required, 'g'))?.length).toBe(1);
    });
  }

  it('a save that moves the endpoint without the key asks for the key, not "a required field is empty"', () => {
    const t = ((key: string) => {
      let v: unknown = en;
      for (const p of key.split('.')) v = (v as Record<string, unknown>)?.[p];
      return typeof v === 'string' ? v : key;
    }) as never;
    expect(errorText(t, new AiModelsApiError('missing_field', 400, 'apiKey'), 'providers')).toBe(en.adminAiModels.providers.errors.missing_field_apiKey);
    expect(errorText(t, new AiModelsApiError('missing_field', 400, 'baseUrl'), 'providers')).toBe(en.adminAiModels.providers.errors.missing_field_baseUrl);
    expect(fa.adminAiModels.providers.errors.missing_field_apiKey).toBeTruthy();
    expect(tr.adminAiModels.providers.errors.missing_field_apiKey).toBeTruthy();
  });
});

describe('toast sentences', () => {
  it('Persian: the provider refusals, the skip reasons, the routing refusals and the profile refusals have no English word outside a placeholder', () => {
    const ALLOWED = /\b(API|JSON|USD|https)\b/g;
    const strings = [
      ...Object.values(fa.adminAiModels.providers.errors),
      ...Object.values(fa.adminAiModels.legacy.reasons),
      ...Object.values(fa.adminAiModels.legacy.headReasons),
      ...Object.values(fa.adminAiModels.routing.errors),
      fa.adminAiModels.errors.model_missing,
      fa.adminAiModels.errors.no_sample,
      fa.adminAiModels.errors.profile_required,
      fa.adminAiModels.errors.sample_too_small,
      fa.adminAiModels.errors.too_few_workspaces,
      fa.adminAiModels.errors.workspace_dominates,
      fa.adminAiModels.errors.measurement_changed,
      fa.adminAiModels.errors.measurement_required,
    ] as string[];
    for (const text of strings) expect(text.replace(/\{\{\w+\}\}/g, '').replace(ALLOWED, ''), text).not.toMatch(/[A-Za-z]{2,}/);
  });

  it('a move refused by the stored chain says why in the routing words, never a raw code', async () => {
    vi.mocked(toast).mockClear();
    current = { ...overview('iran'), legacy: { provider: 'openai', model: 'gpt-5.4-nano', imported: false } };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(
      JSON.stringify(url.endsWith('/overview') ? current
        : { success: true, provider: 'openai', model: 'gpt-5.4-nano', chained: false, reason: 'provider_not_enabled', field: 'chain.2', fallbacks: [], skipped: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )));
    renderPanel('en');
    fireEvent.click(await screen.findByRole('button', { name: en.adminAiModels.banners.legacyImport }));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    const { title } = vi.mocked(toast).mock.calls[0][0] as { title: string };
    expect(title).toContain(en.adminAiModels.routing.errors.provider_not_enabled);
    expect(title).not.toContain('provider_not_enabled');
  });
});

describe('a move refused because of the moved model itself', () => {
  for (const reason of ['price_required', 'model_retired'] as const) {
    for (const locale of ['en', 'fa'] as const) {
      it(`${locale}: ${reason} with no field speaks of this model, not of "a model in the chain"`, async () => {
        vi.mocked(toast).mockClear();
        current = { ...overview('iran'), legacy: { provider: 'openai', model: 'gpt-5.4-nano', imported: false } };
        vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(
          JSON.stringify(url.endsWith('/overview') ? current
            : { success: true, provider: 'openai', model: 'gpt-5.4-nano', chained: false, reason, fallbacks: [], skipped: [] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )));
        const words = { en, fa }[locale].adminAiModels;
        renderPanel(locale);
        fireEvent.click(await screen.findByRole('button', { name: words.banners.legacyImport }));
        await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
        const { title } = vi.mocked(toast).mock.calls[0][0] as { title: string };
        expect(title).toContain(words.legacy.headReasons[reason]);
        expect(title).not.toContain(words.routing.errors[reason]);
      });
    }
  }
});

describe('model ids stay Latin in Persian sentences (review, PR 4)', () => {
  it('the public basis line keeps "gpt-6-luna" with Latin digits under the Persian-digit pass', async () => {
    const { installPersianDigits } = await import('@/lib/persian-digits');
    installPersianDigits();
    current = overview('iran', SAVED_QUALIFIES, true);
    renderPanel('fa');
    await openTab(fa.adminAiModels.tabs.routing);
    const line = await screen.findByTestId('ai-public-basis');
    await waitFor(() => expect(line.textContent).toMatch(/[۰-۹]/)); // the amount is in Persian digits
    expect(line.textContent).toContain('gpt-6-luna');
    expect(line.textContent).not.toMatch(/gpt-[۰-۹]/);
    const island = [...line.querySelectorAll('[data-latin-digits]')].find((el) => el.textContent === 'gpt-6-luna');
    expect(island?.getAttribute('dir')).toBe('ltr');
  });
});

describe('the line under the switch says what every customer figure is counted with (interim basis, 2026-12-17)', () => {
  const words = en.adminAiModels.profile;
  const basisLine = async () => {
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    return (await screen.findByTestId('ai-public-basis')).textContent ?? '';
  };

  it('switch off: the website still follows the model, at the assumed profile', async () => {
    current = overview('iran', SAVED_QUALIFIES, false);
    const line = await basisLine();
    // gpt-6-luna at 5,500 / 900: 6,936 IRR = 694 Toman.
    expect(line).toBe(`${words.publicOff} ${fill(words.publicNow, { amount: '694 Toman', model: ' (gpt-6-luna)' })}`);
    expect(line).not.toContain(words.publicOn);
    expect(line).not.toContain(words.publicFallback);
  });

  it('nothing saved: the same, the model at the assumed profile', async () => {
    current = overview('iran');
    const line = await basisLine();
    expect(line).toBe(`${words.publicOff} ${fill(words.publicNow, { amount: '694 Toman', model: ' (gpt-6-luna)' })}`);
  });

  it('the measured profile in use: says so, at the measured profile', async () => {
    current = overview('iran', SAVED_QUALIFIES, true);
    const line = await basisLine();
    // gpt-6-luna at 5,800 / 950: USD 0.001055 × 4 × FX = 7,318 IRR = 732 Toman.
    expect(line).toBe(`${words.publicOn} ${fill(words.publicNow, { amount: '732 Toman', model: ' (gpt-6-luna)' })}`);
    expect(line).not.toContain(words.publicOff);
  });

  it('switch on but the saved measurement below the minimum: the assumed profile is in use', async () => {
    current = overview('iran', SAVED_BELOW, true);
    const line = await basisLine();
    expect(line).toBe(`${words.publicOff} ${fill(words.publicNow, { amount: '694 Toman', model: ' (gpt-6-luna)' })}`);
  });

  for (const on of [false, true]) {
    it(`a price, the rate or the multiplier missing: the fixed 7,000 Rial with no model, whatever the switch (${on ? 'on' : 'off'})`, async () => {
      current = onFixedAmount(overview('iran', SAVED_QUALIFIES, on));
      const line = await basisLine();
      expect(line).toBe(`${words.publicFallback} ${fill(words.publicNow, { amount: '700 Toman', model: '' })}`);
      expect(line).not.toContain(words.publicOn);
      expect(line).not.toContain(words.publicOff);
      expect(line).not.toContain('gpt-6-luna');
    });
  }
});
