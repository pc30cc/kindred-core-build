/**
 * Super Admin → Finance → AI: the switch that charges workspaces for AI asks
 * first, on and off, and says what is missing (an exchange rate, a
 * multiplier, a priced model) before it is turned on. The multiplier takes
 * the digits of the keyboard it is typed on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { decimalText } from '@/lib/asciiDigits';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ isIran: false, edition: 'international' }) }));

import AiBillingPage from '@/pages/admin/AiBillingPage';

const a = en.aiBilling;
const COMPLETE = {
  rateCards: [{ id: 'c1', provider: 'openai', model_key: 'gpt-6-luna', effective_to: null }],
  sellPolicies: [{ id: 'p1', scope: 'GLOBAL', multiplier: '2', effective_to: null }],
  exchangeRates: [{ id: 'f1', from_currency: 'USD', to_currency: 'IRR', rate: '420000', effective_to: null }],
};
let pricing: Record<string, unknown[]>;
let missingRates: unknown[];
let mode: string;
const posted = () => vi.mocked(fetch).mock.calls
  .filter(([, init]) => init?.method === 'POST')
  .map(([url, init]) => [String(url).replace('/api/ai-billing/admin', ''), JSON.parse(String(init!.body))]);

beforeEach(() => {
  pricing = COMPLETE;
  missingRates = [];
  mode = 'METER_ONLY';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = url.replace('/api/ai-billing', '');
    const body = path === '/admin/pricing' ? pricing
      : path === '/admin/pricing/coverage' ? { runtimePaths: [], missingRates }
        : path === '/admin/overview' ? { mode }
          : path.startsWith('/admin/runs') ? { runs: [] } : {};
    return { ok: true, status: 200, json: async () => body };
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function flip() {
  render(<I18nProvider initialLocale="en" initialTranslations={en}><AiBillingPage /></I18nProvider>);
  fireEvent.click(await screen.findByRole('switch'));
  return screen.findByRole('alertdialog');
}

describe('the switch that charges for AI', () => {
  it('asks before it is turned on, and sends the mode only after the answer', async () => {
    const dialog = await flip();
    expect(dialog).toHaveTextContent(a.enforceConfirm);
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(posted()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.users.confirmAction }));
    await waitFor(() => expect(posted()).toEqual([['/mode', { mode: 'ENFORCED' }]]));
  });

  it('names what is missing, and leaves the choice', async () => {
    pricing = { rateCards: [{ ...COMPLETE.rateCards[0], effective_to: '2026-01-01' }], sellPolicies: [], exchangeRates: [] };
    const dialog = await flip();
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual([a.enforceNoFx, a.enforceNoPolicy, a.enforceNoCards]);
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.users.cancelAction }));
    expect(posted()).toEqual([]);
  });

  it('counts the models in use that have no price', async () => {
    missingRates = [{ provider: 'openai', model: 'x' }, { provider: 'openai', model: 'y' }];
    expect(await flip()).toHaveTextContent(a.missingRatesHint.replace('{{count}}', '2'));
  });

  it('asks before it is turned off too', async () => {
    mode = 'ENFORCED';
    pricing = { rateCards: [], sellPolicies: [], exchangeRates: [] };
    const dialog = await flip();
    expect(dialog).toHaveTextContent(a.meterConfirm);
    expect(within(dialog).queryByRole('list')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.users.confirmAction }));
    await waitFor(() => expect(posted()).toEqual([['/mode', { mode: 'METER_ONLY' }]]));
  });
});

describe('a decimal field', () => {
  it('the multiplier typed on a Persian keyboard is sent as a number the API reads', async () => {
    render(<I18nProvider initialLocale="en" initialTranslations={en}><AiBillingPage /></I18nProvider>);
    const field = await screen.findByLabelText(a.sellPolicy);
    fireEvent.change(field, { target: { value: '۱٫۵' } });
    fireEvent.click(field.parentElement!.querySelector('button')!);
    await waitFor(() => expect(posted()).toEqual([['/pricing/sell-policies', { scope: 'GLOBAL', multiplier: '1.5' }]]));
  });

  it('is read whatever the digits; a comma that could mean either is left for the refusal', () => {
    expect(['۲', '٢', '2', ' ۱٫۵ ', '۱٬۰۰۰٫۲۵', '0.005', ''].map(decimalText)).toEqual(['2', '2', '2', '1.5', '1000.25', '0.005', '']);
    expect(decimalText('1,500')).toBe('1,500');
  });
});
