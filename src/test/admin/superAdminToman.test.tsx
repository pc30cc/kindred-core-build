/**
 * Super Admin shows money in Toman, never Rial (owner, 2026-12-03: «برچسب‌های
 * ریال هم درست کن در سوپر ادمین»). Storage stays Rial: the AI wallet, the
 * USD→IRR rate and the `included_ai_allowance_irr` limit. What Super Admin
 * shows is ÷10 with the Toman label, and what it asks the admin to type is
 * Toman, saved ×10 without losing an amount that is not a multiple of 10 Rial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { currencyCodeLabel, tomanLabel } from '@/lib/money';
import { PROVIDER_SCHEMAS } from '@/features/providers/schemas';
import { rialFromTomanText, tomanTextFromRial } from '@/lib/planPrice';
import { AI_ALLOWANCE_LIMIT_KEY, isTomanLimit, limitFieldText, limitOverrideValue, limitValueText } from '@/lib/aiCreditLimit';
import { capabilityDescription } from '@/lib/capability-i18n';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ isIran: edition.current === 'iran', edition: edition.current }) }));
const edition = vi.hoisted(() => ({ current: 'iran' }));

import AiBillingPage from '@/pages/admin/AiBillingPage';

describe('Toman fields round-trip Rial', () => {
  it('shows a Rial amount as Toman text and reads it back exactly', () => {
    for (const rial of [0, 10, 15, 123, 1_000_000, 42_112.5, 5_000_001]) {
      const text = tomanTextFromRial(rial);
      expect(rialFromTomanText(text), `${rial} → ${text}`).toBe(rial);
    }
    expect(tomanTextFromRial(15)).toBe('1.5');
    expect(tomanTextFromRial(1_000_000)).toBe('100000');
    expect(tomanTextFromRial(42_112.5)).toBe('4211.25');
  });

  it('never writes a Toman text that reads back as a different amount', () => {
    // A live FX quote is a float with several decimals: the text is rounded to a
    // tenth of a Rial, never a third decimal of Toman (which reads as thousands).
    expect(tomanTextFromRial(42_094.776)).toBe('4209.48');
    expect(rialFromTomanText(tomanTextFromRial(42_094.776))).toBe(42_094.8);
    expect(tomanTextFromRial(42_104.548432)).toBe('4210.45');
    expect(rialFromTomanText(tomanTextFromRial(42_104.548432))).toBe(42_104.5);
    expect(rialFromTomanText(tomanTextFromRial(1_234_567.89))).toBe(1_234_567.9);
    for (const rial of [42_112.55, 15.25, 1_050_000.123]) {
      const back = rialFromTomanText(tomanTextFromRial(rial));
      expect(back, `${rial}`).not.toBeNull();
      expect(Math.abs((back as number) - rial), `${rial}`).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });

  it('reads what an admin types in Toman (Persian digits, separators, decimals) as Rial', () => {
    expect(rialFromTomanText('100000')).toBe(1_000_000);
    expect(rialFromTomanText('۱۰۰٬۰۰۰')).toBe(1_000_000);
    expect(rialFromTomanText('4211.25')).toBe(42_112.5);
    expect(rialFromTomanText('1.5')).toBe(15);
    expect(rialFromTomanText('4211.25', { wholeRial: true })).toBe(42_113);
    expect(rialFromTomanText('abc')).toBeNull();
    // A single '.' or '٫' with three or more decimals is refused, never read as thousands (×1000).
    expect(rialFromTomanText('4211.255')).toBeNull();
    expect(rialFromTomanText('4209.4776')).toBeNull();
    expect(rialFromTomanText('۴۲۱۱٫۲۵۵')).toBeNull();
    // Several dots, or a comma, stay thousands separators.
    expect(rialFromTomanText('1.500.000')).toBe(15_000_000);
    expect(rialFromTomanText('1,500')).toBe(15_000);
  });
});

describe('the monthly AI credit limit (Rial) in the Iranian edition', () => {
  it('is shown in Toman, with one decimal for an odd Rial amount', () => {
    expect(isTomanLimit(AI_ALLOWANCE_LIMIT_KEY, true)).toBe(true);
    expect(limitValueText(AI_ALLOWANCE_LIMIT_KEY, 5_000_000, 'en', true)).toBe('500,000 Toman');
    expect(limitValueText(AI_ALLOWANCE_LIMIT_KEY, 15, 'en', true)).toBe('1.5 Toman');
    expect(limitValueText(AI_ALLOWANCE_LIMIT_KEY, 5_000_000, 'fa', true)).toBe('۵۰۰٬۰۰۰ تومان');
    // An amount is never unlimited: a -1 stored before that rule grants nothing.
    expect(limitValueText(AI_ALLOWANCE_LIMIT_KEY, -1, 'en', true)).toBe('0 Toman');
    expect(limitValueText('max_agents', -1, 'en', true)).toBe('∞');
    for (const isIran of [true, false]) {
      expect(limitFieldText(AI_ALLOWANCE_LIMIT_KEY, -1, isIran)).toBe('0');
      expect(limitFieldText('max_agents', -1, isIran)).toBe('-1');
    }
    // Every other limit is a plain number; the International edition never shows Toman.
    expect(limitValueText('max_agents', 5, 'en', true)).toBe('5');
    expect(limitValueText(AI_ALLOWANCE_LIMIT_KEY, 5_000_000, 'en', false)).toBe('5,000,000 IRR');
  });

  it('takes a workspace override in Toman and sends whole Rial', () => {
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '500000', true)).toBe(5_000_000);
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '1.5', true)).toBe(15);
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '۵۰۰٬۰۰۰', true)).toBe(5_000_000);
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '-1', true)).toBeNull();
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '-1', false)).toBeNull();
    expect(limitOverrideValue('max_agents', '-1', true)).toBe(-1);
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, 'x', true)).toBeNull();
    // A negative, or a fraction of a Rial, is refused, not rounded.
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '-0.1', true)).toBeNull();
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '-5', true)).toBeNull();
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '1.55', true)).toBeNull();
    // The field starts with the stored value in Toman, which comes back unchanged.
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, tomanTextFromRial(5_000_005), true)).toBe(5_000_005);
    // Other limits, and the International edition, keep whole numbers as typed.
    expect(limitOverrideValue('max_agents', '7', true)).toBe(7);
    expect(limitOverrideValue('max_agents', '1.5', true)).toBeNull();
    expect(limitOverrideValue(AI_ALLOWANCE_LIMIT_KEY, '500000', false)).toBe(500_000);
  });

  it('is described without Rial', () => {
    expect(capabilityDescription(AI_ALLOWANCE_LIMIT_KEY, 'fa')).not.toMatch(/ریال/);
    expect(capabilityDescription(AI_ALLOWANCE_LIMIT_KEY, 'tr')).not.toMatch(/IRR|Riyal/);
  });
});

describe('currency codes beside Super Admin amounts', () => {
  it('name Rial Toman in the Iranian edition and leave other codes alone', () => {
    expect(currencyCodeLabel('IRR', 'fa', 'iran')).toBe('تومان');
    expect(currencyCodeLabel('IRR', 'en', 'iran')).toBe('Toman');
    expect(currencyCodeLabel('USD', 'fa', 'iran')).toBe('USD');
    expect(currencyCodeLabel('IRR', 'en', 'international')).toBe('IRR');
  });
});

describe('Super Admin locale strings name Toman, never Rial', () => {
  const keys = (l: typeof en) => [
    l.aiBilling.fxManual,
    l.aiBilling.fxManualHint,
    l.aiBilling.fxPlaceholder,
    l.aiBilling.fxDescription,
    l.admin.aiAgentControl.proactive.stats.charge,
    l.admin.plans.form.priceUnitHint,
    l.admin.billingSettings.aiPacks.walletEquivalentToman,
    l.adminProviders.smsTest.balance,
    // Super Admin → Providers → AI, the token profile card and the default-change note (PR 4; 2026-12-17).
    l.adminAiModels.profile.description,
    l.adminAiModels.profile.publicSwitchHint,
    l.adminAiModels.profile.publicNow,
    l.adminAiModels.profile.publicFallback,
    l.adminAiModels.profile.publicOff,
    l.adminAiModels.profile.publicOn,
    l.adminAiModels.profile.belowMinimum,
    l.adminAiModels.routing.confirmPublic,
  ];
  it.each([['fa', fa], ['en', en], ['tr', tr]] as const)('%s', (_locale, l) => {
    for (const text of keys(l as typeof en)) expect(text).not.toMatch(/ریال|Rial|Riyal|IRR/);
  });
  it('Turkish names Toman with the same word as the amounts beside it (tomanLabel)', () => {
    expect(tr.aiBilling.fxDescription).toContain(tomanLabel('tr'));
    expect(tr.admin.plans.form.priceUnitHint).toContain(tomanLabel('tr'));
    expect(tr.aiBilling.fxDescription).not.toMatch(/Toman/);
    expect(tr.admin.plans.form.priceUnitHint).not.toMatch(/Toman/);
  });
  it('the manual FX rate asks for Toman: a 100,000 Toman example', () => {
    expect(en.aiBilling.fxPlaceholder).toBe('e.g. 100000');
    expect(fa.aiBilling.fxPlaceholder).toBe('مثلاً ۱۰۰۰۰۰');
  });
});

describe('Providers → Billing gateways (Super Admin only) never say Rial', () => {
  it('keeps the gateway API unit (IRR / IRT) without calling it Rial', () => {
    const text = JSON.stringify(PROVIDER_SCHEMAS.billing);
    expect(text).not.toMatch(/ریال|Rial|Riyal/);
    const zarinpal = PROVIDER_SCHEMAS.billing.vendors.find((v) => v.name === 'zarinpal');
    const options = zarinpal?.fields.find((f) => f.key === 'currency')?.options?.map((o) => o.value);
    expect(options).toEqual(['IRR', 'IRT']);
  });
});

// AI Agent Control's charge tile and the Plans → Effective console are rendered in superAdminTomanScreens.test.tsx.

describe('AI Billing → USD→Toman rate (Iranian edition)', () => {
  type Call = { url: string; init?: RequestInit };
  let calls: Call[];
  let quoteRateIrr = 42_112.5;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const path = url.replace('/api/ai-billing', '');
    const body =
      path === '/admin/pricing'
        ? {
            rateCards: [],
            sellPolicies: [],
            exchangeRates: [{ from_currency: 'USD', to_currency: 'IRR', rate: 1_000_000, version: 3, effective_to: null, effective_from: '2026-12-01T00:00:00Z' }],
          }
        : path === '/admin/pricing/fx-quotes'
          ? { quotes: [{ source: 'open-er', kind: 'official', ok: true, rateIrr: quoteRateIrr, rateToman: quoteRateIrr / 10, fetchedAt: '2026-12-03T00:00:00Z' }] }
          : path === '/admin/runs?limit=50'
            ? { runs: [] }
            : {};
    return { ok: true, status: 200, json: async () => body };
  });

  beforeEach(() => {
    calls = [];
    quoteRateIrr = 42_112.5;
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const published = () =>
    calls
      .filter((c) => c.url.endsWith('/admin/pricing/exchange-rates') && c.init?.method === 'POST')
      .map((c) => JSON.parse(String(c.init?.body)));

  async function renderPage(locale: 'en' | 'fa' = 'en') {
    render(
      <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? fa : en}>
        <AiBillingPage />
      </I18nProvider>,
    );
    return (await screen.findByLabelText(locale === 'fa' ? 'نرخ دستی (تومان به ازای هر دلار)' : 'Manual rate (Toman per 1 USD)')) as HTMLInputElement;
  }

  const publishBeside = (input: HTMLElement) => input.parentElement!.querySelector('button')!;

  it('takes the manual rate in Toman and publishes it in Rial', async () => {
    const input = await renderPage();
    expect(screen.getByText('100,000 Toman / $1')).toBeInTheDocument();
    expect(input.placeholder).toBe('e.g. 100000');

    fireEvent.change(input, { target: { value: '100000' } });
    expect(screen.getByTestId('ai-billing-fx-manual-hint').textContent).toBe('Enter the price of one dollar in Toman. — 100,000 Toman / $1');
    fireEvent.click(publishBeside(input));
    await waitFor(() => expect(published()).toHaveLength(1));
    expect(published()[0]).toEqual({ from: 'USD', to: 'IRR', rate: '1000000' });

    // A Toman rate with decimals keeps its Rial exactly (the page reloads after a publish).
    const again = (await screen.findByLabelText('Manual rate (Toman per 1 USD)')) as HTMLInputElement;
    fireEvent.change(again, { target: { value: '4211.25' } });
    fireEvent.click(publishBeside(again));
    await waitFor(() => expect(published()).toHaveLength(2));
    expect(published()[1].rate).toBe('42112.5');
  });

  it('does not publish what is not an amount', async () => {
    const input = await renderPage();
    fireEvent.change(input, { target: { value: 'abc' } });
    expect(publishBeside(input)).toBeDisabled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('a fetched quote fills the field in Toman and publishes its own Rial', async () => {
    const input = await renderPage();
    fireEvent.click(screen.getByRole('button', { name: en.aiBilling.fxFetch }));
    const use = await screen.findByRole('button', { name: en.aiBilling.fxUseValue });
    expect(screen.getByText(/4,211\.3 Toman/)).toBeInTheDocument();
    fireEvent.click(use);
    expect(input.value).toBe('4211.25');

    const quotePublish = use.parentElement!.querySelectorAll('button')[1];
    fireEvent.click(quotePublish);
    await waitFor(() => expect(published()).toHaveLength(1));
    expect(published()[0].rate).toBe('42112.5');
  });

  it.each([
    [42_094.776, '4209.48', '42094.8'],
    [42_104.548432, '4210.45', '42104.5'],
    [42_112.55, null, null],
  ] as const)('a fractional quote %s copied to the field publishes about the same Rial, never ×1000', async (rateIrr, text, rate) => {
    quoteRateIrr = rateIrr;
    const input = await renderPage();
    fireEvent.click(screen.getByRole('button', { name: en.aiBilling.fxFetch }));
    fireEvent.click(await screen.findByRole('button', { name: en.aiBilling.fxUseValue }));
    if (text) expect(input.value).toBe(text);
    expect(input.getAttribute('aria-invalid')).toBeNull();
    fireEvent.click(publishBeside(input));
    await waitFor(() => expect(published()).toHaveLength(1));
    const sent = Number(published()[0].rate);
    if (rate) expect(published()[0].rate).toBe(rate);
    expect(Math.abs(sent - rateIrr)).toBeLessThanOrEqual(0.05 + 1e-9);
  });

  it('refuses a manual rate with three Toman decimals instead of reading it ×1000', async () => {
    const input = await renderPage();
    fireEvent.change(input, { target: { value: '4211.255' } });
    expect(publishBeside(input)).toBeDisabled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('speaks Persian with Toman and no Rial on the rate card', async () => {
    const input = await renderPage('fa');
    expect(screen.getByText(fa.aiBilling.fxDescription)).toBeInTheDocument();
    expect(input.placeholder).toBe('مثلاً ۱۰۰۰۰۰');
    expect(document.body.textContent).not.toMatch(/ریال/);
  });

  it('International edition: the rate card takes the plain rate, says what it is, and offers no Iranian quotes', async () => {
    edition.current = 'international';
    try {
      render(<I18nProvider initialLocale="en" initialTranslations={en}><AiBillingPage /></I18nProvider>);
      const input = (await screen.findByLabelText('Manual rate (IRR per 1 USD)')) as HTMLInputElement;
      expect(screen.getByText('1,000,000 IRR / $1')).toBeInTheDocument();
      expect(screen.getByText(en.aiBilling.fxWalletUnit)).toBeInTheDocument();
      expect(screen.queryByText(en.aiBilling.fxFetch)).toBeNull();
      expect(document.body.textContent).not.toMatch(/Toman/);
      fireEvent.change(input, { target: { value: '1300000.5' } });
      fireEvent.click(publishBeside(input));
      await waitFor(() => expect(published()).toHaveLength(1));
      expect(published()[0]).toEqual({ from: 'USD', to: 'IRR', rate: '1300000.5' });
    } finally {
      edition.current = 'iran';
    }
  });
});
