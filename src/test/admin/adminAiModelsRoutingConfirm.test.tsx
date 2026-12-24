/**
 * Super Admin → Providers → AI → Routing: changing the default model asks
 * first, showing the old and the new model's price per 1M tokens and per
 * conversation, and the conversations each Human + AI plan's monthly credit
 * pays for, before and after (design §2.10). Cancel saves nothing; Save
 * sends the new chain. Keeping the default saves without asking. A save that
 * left the legacy row behind says so and can be repeated. Also the dashboard
 * banner (owner decision 8).
 *
 * Radix's Select cannot open in jsdom, so it is replaced by native selects
 * (the same stand-in as brandingDefaultLanguage.test.tsx).
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import type { AiModelRow, AiModelsOverview } from '@/lib/aiModelsApi';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select data-testid="select" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value }: { value: string }) => <option value={value}>{value}</option>,
}));

const { toast } = await import('@/hooks/use-toast');
const { RoutingTab } = await import('@/features/aiModels/RoutingTab');
const { AiHealthBanner } = await import('@/features/aiModels/AiHealthBanner');

function row(model: string, input: string, output: string, irr: number, chainPosition: number | null): AiModelRow {
  return {
    provider: 'openai', model, displayName: null, kind: 'chat', lifecycle: 'active', storedLifecycle: 'active', retiresAt: null,
    replacement: null, selectable: true, workspaceSelectable: false, capabilities: {}, source: 'catalog', notListedByProvider: false,
    health: { state: 'ok', until: null }, chainPosition,
    price: { rateCardId: `c-${model}`, version: 1, effectiveFrom: null, input, output, cachedInput: null, embedding: null },
    priced: true, suggestedPrice: null, perConversation: { usd: null, irr, customer: irr }, customerPer1M: { input: null, output: null },
  };
}

const overview: AiModelsOverview = {
  edition: 'iran', currency: 'IRR', fxUsdToIrr: '1734042.872597', walletRate: null, multiplier: '4', priceComplete: true,
  aiBillingMode: 'ENFORCED', encryptionAvailable: true, runtimeConfigured: true,
  profile: { input_tokens: 4000, output_tokens: 500, measured: false },
  providers: [{
    id: 'openai', label: 'OpenAI', requiresBaseUrl: false, embeddings: true, takesOrgId: true, keyOptional: false, json: true, tools: true,
    provider: 'openai', enabled: true, secretSet: true, fingerprint: 'f', keyUnreadable: false, baseUrl: null, orgId: null, options: {},
    lastTest: null, modelsSyncedAt: null, updatedAt: null, updatedBy: null, usable: true,
  }],
  models: [row('gpt-5.4-nano', '0.20', '1.25', 9884, 0), row('gpt-6-luna', '0.10', '0.50', 4509, null)],
  routing: {
    version: 1, chain: [{ provider: 'openai', model: 'gpt-5.4-nano' }], embedding: null,
    failover: { max_attempts: 3, interactive_deadline_ms: 40000, background_deadline_ms: 90000 },
  },
  health: [], legacy: null,
  humanAiPlans: [{ slug: 'business-ai', name: 'Business + AI', localizedNames: { fa: 'تجاری + هوش مصنوعی' }, aiCreditIrr: 50_000_000 }],
};

const requests: Array<{ url: string; method: string; body: unknown }> = [];
let alerts: unknown[] = [];
let legacyMirror = 'updated';

beforeEach(() => {
  requests.length = 0;
  alerts = [];
  legacyMirror = 'updated';
  vi.mocked(toast).mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    const body = url.endsWith('/alerts') ? { alerts } : { success: true, routing: overview.routing, legacyMirror };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

function wrap(node: ReactNode, locale: 'en' | 'fa' = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? fa : en}>{node}</I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const defaultSelect = () => screen.getAllByTestId('select')[0] as HTMLSelectElement;
const R = en.adminAiModels.routing;

describe('changing the default model', () => {
  it('shows old against new: price per 1M, per conversation and conversations per plan; Cancel saves nothing', async () => {
    wrap(<RoutingTab overview={overview} />);
    expect(defaultSelect().value).toBe('openai/gpt-5.4-nano');
    fireEvent.change(defaultSelect(), { target: { value: 'openai/gpt-6-luna' } });
    fireEvent.click(screen.getByRole('button', { name: R.save }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(R.confirmTitle)).toBeTruthy();
    const table = within(dialog).getByTestId('confirm-default');
    expect(table.textContent).toContain('gpt-5.4-nano');
    expect(table.textContent).toContain('gpt-6-luna');
    expect(table.textContent).toContain('$0.20 · $1.25');
    expect(table.textContent).toContain('$0.10 · $0.50');
    expect(within(dialog).getByTestId('confirm-old-conversation').textContent).toBe('988 Toman'); // 9884 IRR
    expect(within(dialog).getByTestId('confirm-new-conversation').textContent).toBe('451 Toman'); // 4509 IRR
    const plan = table.querySelector('[data-plan="business-ai"]')!;
    expect(plan.textContent).toContain('Business + AI');
    // Counted like the pricing pages (aiConversationsEstimate, PR 4): 50,000,000 ÷ 9,884 = 5,058.7 → 5,100;
    // ÷ 4,509 = 11,088.9 → 11,100.
    expect(plan.textContent).toContain('≈ 5,100');
    expect(plan.textContent).toContain('≈ 11,100');
    expect(table.textContent).not.toMatch(/Rial|IRR/);

    fireEvent.click(within(dialog).getByRole('button', { name: R.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(requests.filter((r) => r.method === 'PUT')).toEqual([]);
  });

  it('Save in the dialog sends the new chain', async () => {
    wrap(<RoutingTab overview={overview} />);
    fireEvent.change(defaultSelect(), { target: { value: 'openai/gpt-6-luna' } });
    fireEvent.click(screen.getByRole('button', { name: R.save }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: R.confirm }));
    await waitFor(() => expect(requests.some((r) => r.method === 'PUT')).toBe(true));
    const put = requests.find((r) => r.method === 'PUT')!;
    expect(put.url).toBe('/api/admin/ai/routing');
    expect((put.body as { chain: unknown }).chain).toEqual([{ provider: 'openai', model: 'gpt-6-luna' }]);
  });

  it('keeping the default saves without asking', async () => {
    wrap(<RoutingTab overview={overview} />);
    fireEvent.change(screen.getByLabelText(R.maxAttempts), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: R.save }));
    await waitFor(() => expect(requests.some((r) => r.method === 'PUT')).toBe(true));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a save that left the legacy row behind says so, and Save stays open until it went through', async () => {
    const wide: AiModelsOverview = { ...overview, routing: { ...overview.routing!, failover: { ...overview.routing!.failover, max_attempts: 2 } } };
    const save = () => screen.getByRole('button', { name: R.save }) as HTMLButtonElement;
    const puts = () => requests.filter((r) => r.method === 'PUT').length;
    const { rerender } = wrap(<RoutingTab overview={overview} />);
    const stored = (value: AiModelsOverview) => rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><I18nProvider initialLocale="en" initialTranslations={en}><RoutingTab overview={value} /></I18nProvider></MemoryRouter>
      </QueryClientProvider>,
    );
    legacyMirror = 'failed';
    fireEvent.change(screen.getByLabelText(R.maxAttempts), { target: { value: '2' } });
    fireEvent.click(save());
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: R.savedNotMirrored, variant: 'destructive' }));
    stored(wide); // what the panel reads after the save: nothing is unsaved
    expect(screen.queryByText(R.unsaved)).toBeNull();
    expect(save().disabled).toBe(false);

    legacyMirror = 'updated';
    fireEvent.click(save());
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith({ title: R.saved }));
    expect(puts()).toBe(2);
    await waitFor(() => expect(save().disabled).toBe(true));
  });

  it('in Persian the plan reads its Persian name and the price Toman', async () => {
    wrap(<RoutingTab overview={overview} />, 'fa');
    fireEvent.change(defaultSelect(), { target: { value: 'openai/gpt-6-luna' } });
    fireEvent.click(screen.getByRole('button', { name: fa.adminAiModels.routing.save }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('تجاری + هوش مصنوعی');
    expect(within(dialog).getByTestId('confirm-new-conversation').textContent).toContain('تومان');
    expect(dialog.textContent).not.toContain('ریال');
  });
});

describe('the dashboard banner', () => {
  it('is empty when all is well, and names the provider and model with a link otherwise', async () => {
    const { unmount } = wrap(<AiHealthBanner />);
    await waitFor(() => expect(requests.some((r) => r.url.endsWith('/alerts'))).toBe(true));
    expect(screen.queryByTestId('ai-health-banner')).toBeNull();
    unmount();

    alerts = [
      { kind: 'model_dead', provider: 'openai', model: 'gpt-5-nano', until: null, since: null, inChain: true },
      { kind: 'auth', provider: 'anthropic', model: '*', until: null, since: null, inChain: false },
    ];
    wrap(<AiHealthBanner />);
    const banner = await screen.findByTestId('ai-health-banner');
    expect(banner.textContent).toContain('openai/gpt-5-nano');
    expect(banner.textContent).toContain(en.adminAiModels.alerts.auth);
    expect(banner.textContent).toContain('anthropic');
    expect(within(banner).getByRole('link', { name: en.adminAiModels.alerts.open }).getAttribute('href')).toBe('/admin/providers?type=ai');
  });
});
