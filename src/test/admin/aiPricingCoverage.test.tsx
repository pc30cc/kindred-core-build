/**
 * Super Admin → Finance → AI, the pricing coverage tab: "all priced" is only
 * shown for a report that was read.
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
