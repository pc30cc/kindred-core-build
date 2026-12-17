/**
 * Super Admin → Providers → AI, the panel (src/features/aiModels): customer
 * prices read Toman in the Iranian edition and USD in the International one
 * (never Rial, never Toman there); the routing's fallbacks reorder with the
 * up and down buttons; a new default asks for confirmation with the old and
 * new price per conversation; the copy comes from the locale (Persian shows
 * no English of its own), and a saved key is never shown back.
 *
 * PR 4: the token profile card measures (POST /profile/measure), shows the
 * sample size, saves only on "Save this profile" (confirm: true) and flips
 * the public-prices switch; what customers count a conversation at reads
 * Toman in Iran and USD elsewhere; the default-change confirmation counts
 * each Human + AI plan with the pricing pages' own function and says
 * whether the website follows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import type { AiModelsOverview, AiModelRow } from '@/lib/aiModelsApi';
import { errorText, moveItem, routableModels } from '@/features/aiModels/logic';
import { AiModelsApiError } from '@/lib/aiModelsApi';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import AdminAiModelsPanel from '@/features/aiModels/AdminAiModelsPanel';

function modelRow(model: string, irr: number, customer: number, chainPosition: number | null, usd: string,
  per1M: { input: number; output: number } = { input: 693617, output: 3468086 }): AiModelRow {
  return {
    provider: 'openai', model, displayName: null, kind: 'chat', lifecycle: 'active', storedLifecycle: 'active',
    retiresAt: null, replacement: null, selectable: true, workspaceSelectable: false, capabilities: { json: true, tools: true },
    source: 'catalog', notListedByProvider: false, health: { state: 'ok', until: null }, chainPosition,
    price: { rateCardId: `c-${model}`, version: 1, effectiveFrom: '2026-12-16', input: '0.10', output: '0.50', cachedInput: null, embedding: null },
    priced: true, suggestedPrice: null, perConversation: { usd, irr, customer }, customerPer1M: per1M,
  };
}

function overview(edition: 'iran' | 'international'): AiModelsOverview {
  const iran = edition === 'iran';
  return {
    edition,
    currency: iran ? 'IRR' : 'USD',
    fxUsdToIrr: '1734042.872597',
    walletRate: iran ? null : 1734042.872597,
    multiplier: '4',
    priceComplete: true,
    aiBillingMode: 'ENFORCED',
    encryptionAvailable: true,
    runtimeConfigured: true,
    profile: { input_tokens: 4000, output_tokens: 500, measured: false, usedForPublicPrices: false },
    publicBasis: {
      costIrr: 5000, customer: iran ? 5000 : 0.0029, followsModel: false,
      model: { provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna' },
    },
    providers: [{
      id: 'openai', label: 'OpenAI', requiresBaseUrl: false, embeddings: true, takesOrgId: true, keyOptional: false, json: true, tools: true,
      provider: 'openai', enabled: true, secretSet: true, fingerprint: 'abcd1234abcd1234', keyUnreadable: false, baseUrl: null, orgId: null,
      options: {}, lastTest: null, modelsSyncedAt: null, updatedAt: null, updatedBy: null, usable: true,
    }],
    models: [
      // International: customer amounts in USD (0.10 / 0.50 USD per 1M × 4), never the IRR figures.
      modelRow('gpt-6-luna', 4509, iran ? 4509 : 0.0026, 0, '0.00065', iran ? undefined : { input: 0.4, output: 2 }),
      modelRow('gpt-5.4-nano', 9884, iran ? 9884 : 0.0057, 1, '0.001425'),
      modelRow('gpt-5.4-mini', 37000, iran ? 37000 : 0.0213, 2, '0.0053'),
    ],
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

let current: AiModelsOverview;
const MEASUREMENT = {
  input_tokens: 6500, output_tokens: 600, cached_input_tokens: 500, sample_size: 12, turns: 40,
  window_days: 30, from: '2026-11-16T00:00:00.000Z', to: '2026-12-16T00:00:00.000Z', truncated: false,
};
const requests: Array<{ url: string; method: string; body: unknown }> = [];

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    const sent = init?.body ? JSON.parse(String(init.body)) : {};
    const body = url.endsWith('/overview')
      ? current
      : url.endsWith('/profile/measure')
        ? { measurement: MEASUREMENT, saved: sent.confirm === true }
        : { success: true, routing: current.routing, legacyMirror: 'updated' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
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

describe('customer prices follow the edition', () => {
  it('Iran: Toman, never Rial', async () => {
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.models);
    const cells = await screen.findAllByTestId('per-conversation');
    expect(cells[0].textContent).toBe('451 Toman'); // 4509 IRR ÷ 10
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/Rial|IRR|ریال/);
  });

  it('International: USD, never Toman or Rial', async () => {
    current = overview('international');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.models);
    const cells = await screen.findAllByTestId('per-conversation');
    expect(cells[1].textContent).toBe('$0.0057');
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

describe('the copy comes from the locale', () => {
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

describe('the token profile (PR 4)', () => {
  it('measures, shows the sample size, and saves only on an explicit confirm', async () => {
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    fireEvent.click(await screen.findByTestId('ai-profile-measure'));
    const result = await screen.findByTestId('ai-profile-result');
    expect(result.textContent).toContain('12 conversations');
    expect(result.textContent).toContain(en.adminAiModels.profile.smallSample);
    const measures = requests.filter((r) => r.url === '/api/admin/ai/profile/measure');
    expect(measures).toHaveLength(1);
    expect(measures[0].body).toEqual({});
    fireEvent.click(screen.getByTestId('ai-profile-save'));
    await waitFor(() => expect(requests.filter((r) => r.url === '/api/admin/ai/profile/measure')).toHaveLength(2));
    expect(requests.filter((r) => r.url === '/api/admin/ai/profile/measure')[1].body).toEqual({ confirm: true });
  });

  it('the public-prices switch needs a measured profile, then sends PUT', async () => {
    current = overview('iran');
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    const off = await screen.findByTestId('ai-public-prices');
    expect(off.hasAttribute('disabled')).toBe(true);
    cleanupAndMeasured();
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    fireEvent.click(await screen.findByTestId('ai-public-prices'));
    await waitFor(() => expect(requests.some((r) => r.url === '/api/admin/ai/profile/public-prices')).toBe(true));
    expect(requests.find((r) => r.url === '/api/admin/ai/profile/public-prices')).toMatchObject({ method: 'PUT', body: { enabled: true } });
  });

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
    expect(line.textContent).toContain('$0.0029');
    expect(document.body.textContent ?? '').not.toMatch(/Toman|تومان|Rial|IRR|ریال/);
  });

  it('the default-change confirmation counts each plan like the pricing pages and says the website keeps the fixed basis', async () => {
    // Radix Select needs these in jsdom.
    Element.prototype.scrollIntoView ??= vi.fn();
    Element.prototype.hasPointerCapture ??= vi.fn(() => false);
    Element.prototype.releasePointerCapture ??= vi.fn();
    current = overview('iran');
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
    // 50,000,000 / 4509 = 11089 → 11,100; / 9884 = 5059 → 5,100 (the pricing pages' rounding).
    expect(row.textContent).toContain('≈ 11,100');
    expect(row.textContent).toContain('≈ 5,100');
    expect(screen.getByTestId('confirm-public-note').textContent).toBe(en.adminAiModels.routing.confirmPublicOff);
  });
});

function cleanupAndMeasured() {
  document.body.innerHTML = '';
  current = overview('iran');
  current.profile = {
    input_tokens: 6500, output_tokens: 600, measured: true, windowDays: 30, measuredAt: '2026-12-16T00:00:00.000Z',
    sampleSize: 420, usedForPublicPrices: false,
  };
}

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
      const { toast } = await import('@/hooks/use-toast');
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
  it('Persian: the provider refusals, the skip reasons and the routing refusals have no English word outside a placeholder', () => {
    const ALLOWED = /\b(API|JSON|USD|https)\b/g;
    const strings = [
      ...Object.values(fa.adminAiModels.providers.errors),
      ...Object.values(fa.adminAiModels.legacy.reasons),
      ...Object.values(fa.adminAiModels.legacy.headReasons),
      ...Object.values(fa.adminAiModels.routing.errors),
      fa.adminAiModels.errors.model_missing,
    ] as string[];
    for (const text of strings) expect(text.replace(/\{\{\w+\}\}/g, '').replace(ALLOWED, ''), text).not.toMatch(/[A-Za-z]{2,}/);
  });

  it('a move refused by the stored chain says why in the routing words, never a raw code', async () => {
    const { toast } = await import('@/hooks/use-toast');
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
        const { toast } = await import('@/hooks/use-toast');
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
    current = overview('iran');
    current.profile = { ...current.profile, measured: true, sampleSize: 420, windowDays: 30, usedForPublicPrices: true };
    current.publicBasis = { costIrr: 4509, customer: 4509, followsModel: true, model: { provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna' } };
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

describe('the public-prices line says what the server counts with (review round 2)', () => {
  const measured = (followsModel: boolean, on: boolean) => {
    current = overview('iran');
    current.profile = { ...current.profile, measured: true, sampleSize: 420, windowDays: 30, usedForPublicPrices: on };
    current.publicBasis = { costIrr: followsModel ? 4509 : 5000, customer: followsModel ? 4509 : 5000, followsModel, model: { provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna' } };
  };

  it('on and following the model', async () => {
    measured(true, true);
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    expect((await screen.findByTestId('ai-public-basis')).textContent).toContain(en.adminAiModels.profile.publicOn);
  });

  it('on but on the fixed amount (a price, the rate or the multiplier missing)', async () => {
    measured(false, true);
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    const line = await screen.findByTestId('ai-public-basis');
    expect(line.textContent).toContain(en.adminAiModels.profile.publicOnFallback);
    expect(line.textContent).not.toContain(en.adminAiModels.profile.publicOn);
  });

  it('off', async () => {
    measured(true, false);
    renderPanel('en');
    await openTab(en.adminAiModels.tabs.routing);
    expect((await screen.findByTestId('ai-public-basis')).textContent).toContain(en.adminAiModels.profile.publicOff);
  });
});
