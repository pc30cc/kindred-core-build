/**
 * Super Admin → Finance → AI, the pricing coverage tab: "all priced" is only
 * shown for a report that was read. The price form gives an embedding model
 * its one component.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ isIran: false, edition: 'international' }) }));

import AiBillingPage from '@/pages/admin/AiBillingPage';

let coverage: { status: number; body: unknown };
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = url.replace('/api/ai-billing', '');
    const { status, body } = path === '/admin/pricing/coverage' ? coverage : {
      status: 200,
      body: path === '/admin/pricing' ? { rateCards: [], sellPolicies: [], exchangeRates: [] } : path.startsWith('/admin/runs') ? { runs: [] } : {},
    };
    return { ok: status < 400, status, json: async () => body };
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function openCoverage() {
  render(<I18nProvider initialLocale="en" initialTranslations={en}><AiBillingPage /></I18nProvider>);
  const tab = await screen.findByRole('tab', { name: new RegExp(en.aiBilling.coverage) });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.focus(tab);
}

describe('the pricing coverage tab', () => {
  it('says so when the report could not be read', async () => {
    coverage = { status: 500, body: { error: 'billing_rows_read_failed' } };
    await openCoverage();
    expect(await screen.findByText(en.aiBilling.coverageUnread)).toBeInTheDocument();
    expect(screen.queryByText(en.aiBilling.coverageComplete)).toBeNull();
  });

  it('says every model is priced when the report does', async () => {
    coverage = { status: 200, body: { runtimePaths: [], missingRates: [] } };
    await openCoverage();
    expect(await screen.findByText(en.aiBilling.coverageComplete)).toBeInTheDocument();
  });
});

describe('the price form', () => {
  const publish = async (model: string, input: string, output?: string) => {
    coverage = { status: 200, body: { runtimePaths: [], missingRates: [] } };
    render(<I18nProvider initialLocale="en" initialTranslations={en}><AiBillingPage /></I18nProvider>);
    const tab = await screen.findByRole('tab', { name: en.aiBilling.pricing });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.focus(tab);
    const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type(en.aiBilling.provider, 'openai');
    type(en.aiBilling.model, model);
    type(en.aiBilling.inputPerMillion, input);
    if (output) type(en.aiBilling.outputPerMillion, output);
    else expect(screen.getByLabelText(en.aiBilling.outputPerMillion)).toBeDisabled();
    const form = screen.getByLabelText(en.aiBilling.model).parentElement!;
    fireEvent.click(form.querySelector('button')!);
    const sent = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/admin/pricing/rate-cards'));
    return (JSON.parse(String(sent![1]!.body)).components as Array<{ component_type: string; unit_amount: string }>).map((c) => [c.component_type, c.unit_amount]);
  };

  it('an embedding model has one price', async () => {
    expect(await publish('text-embedding-3-small', '0.02')).toEqual([['EMBEDDING_TOKENS', '0.02']]);
  });

  it('a chat model has an input and an output price', async () => {
    expect(await publish('gpt-6-luna', '0.10', '0.50')).toEqual([['INPUT_TOKENS', '0.10'], ['OUTPUT_TOKENS', '0.50']]);
  });

  it('takes Persian and Arabic digits, with either decimal point', async () => {
    expect(await publish('gpt-6-luna', '۰٫۱۰', ' ٠.٥٠ ')).toEqual([['INPUT_TOKENS', '0.10'], ['OUTPUT_TOKENS', '0.50']]);
  });
});

it('a first read that failed is no default configuration: it says so and is read again', async () => {
  coverage = { status: 200, body: { runtimePaths: [], missingRates: [] } };
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async () => ({ ok: false, status: 500, json: async () => ({ error: 'down' }) }) as Response);
  render(<I18nProvider initialLocale="en" initialTranslations={en}><AiBillingPage /></I18nProvider>);
  expect(await screen.findByRole('alert')).toHaveTextContent(en.common.loadFailed);
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.queryByText(en.adminPages.aiBilling.modeMeter)).toBeNull();
  vi.mocked(fetch).mockImplementation(answer);
  fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
  expect(await screen.findByRole('switch')).toBeInTheDocument();
});
