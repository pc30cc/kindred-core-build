/**
 * Super Admin → Providers → AI, the panel (src/features/aiModels): customer
 * prices read Toman in the Iranian edition and USD in the International one
 * (never Rial, never Toman there); the routing's fallbacks reorder with the
 * up and down buttons; a new default asks for confirmation with the old and
 * new price per conversation; the copy comes from the locale (Persian shows
 * no English of its own), and a saved key is never shown back.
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
import { moveItem } from '@/features/aiModels/logic';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import AdminAiModelsPanel from '@/features/aiModels/AdminAiModelsPanel';

function modelRow(model: string, irr: number, customer: number, chainPosition: number | null, usd: string): AiModelRow {
  return {
    provider: 'openai', model, displayName: null, kind: 'chat', lifecycle: 'active', storedLifecycle: 'active',
    retiresAt: null, replacement: null, selectable: true, workspaceSelectable: false, capabilities: { json: true, tools: true },
    source: 'catalog', notListedByProvider: false, health: { state: 'ok', until: null }, chainPosition,
    price: { rateCardId: `c-${model}`, version: 1, effectiveFrom: '2026-12-16', input: '0.10', output: '0.50', cachedInput: null, embedding: null },
    priced: true, suggestedPrice: null, perConversation: { usd, irr, customer }, customerPer1M: { input: 693617, output: 3468086 },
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
    profile: { input_tokens: 4000, output_tokens: 500, measured: false },
    providers: [{
      id: 'openai', label: 'OpenAI', requiresBaseUrl: false, embeddings: true, takesOrgId: true, keyOptional: false, json: true, tools: true,
      provider: 'openai', enabled: true, secretSet: true, fingerprint: 'abcd1234abcd1234', keyUnreadable: false, baseUrl: null, orgId: null,
      options: {}, lastTest: null, modelsSyncedAt: null, updatedAt: null, updatedBy: null, usable: true,
    }],
    models: [
      modelRow('gpt-6-luna', 4509, iran ? 4509 : 0.0026, 0, '0.00065'),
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
const requests: Array<{ url: string; method: string; body: unknown }> = [];

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    const body = url.endsWith('/overview') ? current : { success: true, routing: current.routing, legacyMirror: 'updated' };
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

describe('the copy comes from the locale', () => {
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
