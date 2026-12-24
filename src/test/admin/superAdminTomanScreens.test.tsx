/**
 * Super Admin screens that show a stored Rial amount (owner, 2026-12-03:
 * «برچسب‌های ریال هم درست کن در سوپر ادمین»), rendered for real: AI Agent
 * Control's proactive charge tile and the Plans → Effective console's monthly
 * AI credit. The Iranian edition shows Toman (÷10) and takes Toman (×10 on
 * save); the International edition shows and takes US dollars at the published
 * rate, and plain IRR, named so, only without one: never Toman.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { toast } from 'sonner';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';

const AI_KEY = 'included_ai_allowance_irr';
const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  workspaceId: '11111111-1111-4111-8111-111111111111',
  setLimit: vi.fn(),
  stats: {
    workspacesUsing: 1,
    counters: { shown: 0, cta_clicked: 0, conversation_started: 0 },
    aiUsage: { costUsd: 1, chargeIrr: 12_345 } as { costUsd: number; chargeIrr: number; chargeUsd?: number | null },
    last24h: { evaluated: 0, suppressed: 0 },
  },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    getPlatformSettings: async () => ({ settings: { id: 'p', updated_at: '2026-12-01T00:00:00Z' } }),
    getAiProactiveStats: async () => mocks.stats,
    updatePlatformSettings: vi.fn(),
  },
}));
vi.mock('@/hooks/usePlans', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useAdminPlans: () => ({ data: [], isLoading: false }),
    useAdminSubscriptions: () => ({ data: [] }),
    useCreatePlan: mutation,
    useUpdatePlan: mutation,
    useDeletePlan: mutation,
    useAssignPlan: mutation,
    useRevokePlan: mutation,
  };
});
vi.mock('@/hooks/useAdmin', () => ({
  useAdminWorkspaces: () => ({ data: [{ id: mocks.workspaceId, name: 'Shop', slug: 'shop' }] }),
}));
vi.mock('@/hooks/useEntitlements', async () => {
  const { CAPABILITY_REGISTRY: registry } = await import('../../../server/services/billing/capabilityRegistry');
  const idle = () => ({ data: null, loading: false, error: null, reload: () => {} });
  const effective = {
    workspace_id: mocks.workspaceId,
    modules: {},
    channels: {},
    features: {},
    limits: { included_ai_allowance_irr: { value: 5_000_005, source: 'plan' } },
    usage: null,
    raw: { entitlements: {}, limits: {} },
  };
  return {
    useCapabilityCatalog: () => ({ capabilities: registry.filter((c) => c.key === 'included_ai_allowance_irr'), loading: false, error: null }),
    useWorkspaceEffectiveEntitlements: (id: string | null) =>
      id ? { data: effective, loading: false, error: null, reload: () => {} } : idle(),
    useEntitlementDiagnostics: idle,
  };
});
vi.mock('@/lib/entitlements-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/entitlements-api')>()),
  fetchWorkspaceOverrides: async () => ({ modules: [], channels: [], limits: [] }),
  setWorkspaceLimitOverride: mocks.setLimit,
}));
vi.mock('@/lib/platformPublicConfig', () => ({
  usePlatformPublicConfig: () => ({ data: undefined }),
  fetchPlatformPublicConfig: async () => ({
    branding: null,
    localized: [],
    region: { region_mode: 'multi', active_locales: ['en', 'fa'], default_locale: 'en' },
    realtime: null,
  }),
}));
// Native <select>s in place of Radix's, which jsdom cannot open.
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
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import AiAgentControlPage from '@/pages/admin/AiAgentControlPage';
import AdminPlansPage from '@/pages/admin/PlansPage';
import { __resetEditionForTests } from '@/lib/edition';
import { adminSimpleBillingApi, type SimpleBillingSettings } from '@/lib/adminSimpleBillingApi';
import { formatDate } from '@/lib/date';

function wrap(node: ReactNode, locale: 'en' | 'fa' = 'en', path = '/') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? fa : en}>
        <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.setLimit.mockReset().mockResolvedValue({});
  vi.mocked(toast.error).mockClear();
  localStorage.clear();
  __resetEditionForTests();
});

describe('AI Agent Control: the proactive charge tile', () => {
  const tileValue = async (label: string) => (await screen.findByText(label)).previousElementSibling?.textContent;

  it('Iranian edition: the stored Rial sum reads Toman, one decimal for an odd Rial', async () => {
    wrap(<AiAgentControlPage />);
    expect(await tileValue(en.admin.aiAgentControl.proactive.stats.charge)).toBe('1,234.5 Toman');
  });

  it('Iranian edition in Persian: تومان, never ریال', async () => {
    wrap(<AiAgentControlPage />, 'fa');
    expect(await tileValue(fa.admin.aiAgentControl.proactive.stats.charge)).toBe('۱٬۲۳۴٫۵ تومان');
    expect(document.body.textContent).not.toMatch(/ریال/);
  });

  it('International edition: the charge in dollars, as the cost beside it', async () => {
    localStorage.setItem('wy-edition', 'international');
    mocks.stats.aiUsage.chargeUsd = 3.456;
    wrap(<AiAgentControlPage />);
    expect(await tileValue(en.admin.aiAgentControl.proactive.stats.charge)).toBe('$3.46');
  });

  it('International edition without a published rate: the Rial sum stays plain IRR, never Toman', async () => {
    mocks.stats.aiUsage.chargeUsd = null;
    localStorage.setItem('wy-edition', 'international');
    wrap(<AiAgentControlPage />);
    expect(await tileValue(en.admin.aiAgentControl.proactive.stats.charge)).toBe('12,345 IRR');
  });
});

describe('Plans → Effective console: the monthly AI credit (Iranian edition)', () => {
  async function openConsole(locale: 'en' | 'fa' = 'en') {
    wrap(<AdminPlansPage />, locale, '/?tab=effective');
    fireEvent.change(await screen.findByTestId('select'), { target: { value: WORKSPACE_ID } });
    return screen.findByTestId(`console-limit-${AI_KEY}`);
  }

  it('shows the effective Rial value in Toman, with one decimal for an odd Rial', async () => {
    expect((await openConsole()).textContent).toBe('500,000.5 Toman');
  });

  it('starts the override field from Toman and saves what is typed in Toman as Rial', async () => {
    await openConsole('fa');
    const field = screen.getByLabelText(/\(تومان\)$/) as HTMLInputElement;
    expect(field.placeholder).toBe('500000.5');
    fireEvent.change(field, { target: { value: '۵۰۰٬۰۰۰' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(mocks.setLimit).toHaveBeenCalledTimes(1));
    expect(mocks.setLimit.mock.calls[0][0]).toMatchObject({ workspaceId: WORKSPACE_ID, limitKey: AI_KEY, limitValue: 5_000_000 });
  });

  it.each(['-0.1', '-1'])('refuses %s: the credit is 0 or more, never unlimited, and the field says so', async (typed) => {
    await openConsole();
    expect(screen.getByText(en.admin.plans.form.creditNotUnlimited)).toBeInTheDocument();
    const field = screen.getByLabelText(/\(Toman\)$/) as HTMLInputElement;
    fireEvent.change(field, { target: { value: typed } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(en.admin.plans.form.creditNotUnlimited));
    expect(mocks.setLimit).not.toHaveBeenCalled();
  });
});

describe('Plans → Effective console: the monthly AI credit (International edition)', () => {
  const settings = (ai_usd_rate: SimpleBillingSettings['ai_usd_rate']): SimpleBillingSettings => ({
    edition: 'international', seller: {}, vat_percent: {}, receipt_prefix: 'R', vat_currencies: [], ai_currencies: [], ai_packs: {}, ai_usd_rate,
  });
  async function openConsole(rate: SimpleBillingSettings['ai_usd_rate']) {
    localStorage.setItem('wy-edition', 'international');
    vi.spyOn(adminSimpleBillingApi, 'getSettings').mockResolvedValue(settings(rate));
    wrap(<AdminPlansPage />, 'en', '/?tab=effective');
    fireEvent.change(await screen.findByTestId('select'), { target: { value: WORKSPACE_ID } });
    return screen.findByTestId(`console-limit-${AI_KEY}`);
  }

  it('is shown and taken in dollars at the published rate, whose date it names', async () => {
    const shown = await openConsole({ rate: 1_000_001, since: '2026-12-01T00:00:00Z' });
    await waitFor(() => expect(shown.textContent).toBe('$5.00'));
    expect(document.body.textContent).toContain(en.admin.plans.form.creditUsd.replace('{{date}}', formatDate('2026-12-01T00:00:00Z', undefined, 'en')));
    const field = screen.getByLabelText(/\(USD\)$/) as HTMLInputElement;
    expect(field.placeholder).toBe('5');
    fireEvent.change(field, { target: { value: '7.50' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(mocks.setLimit).toHaveBeenCalledTimes(1));
    expect(mocks.setLimit.mock.calls[0][0]).toMatchObject({ limitKey: AI_KEY, limitValue: 7_500_008 });
  });

  it('stays in Rial, and says so, without a published rate', async () => {
    const shown = await openConsole(null);
    expect(await screen.findByText((text) => text.includes(en.admin.plans.form.creditNoRate))).toBeInTheDocument();
    expect(shown.textContent).toBe('5,000,005 IRR');
    const field = screen.getByLabelText(/\(IRR\)$/) as HTMLInputElement;
    fireEvent.change(field, { target: { value: '6000000' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(mocks.setLimit.mock.calls[0]?.[0]).toMatchObject({ limitValue: 6_000_000 }));
  });
});
