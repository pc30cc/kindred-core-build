/**
 * Super Admin → Observability: a switch sends only itself, an emptied number
 * is not zero, and settings that could not be read are not shown as a state.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within, configure } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast, useToast: () => ({ toast }) }));

import AlertsPanel from '@/components/admin/observability/AlertsPanel';
import EnforcementPanel from '@/components/admin/observability/EnforcementPanel';

let answers: Record<string, { status?: number; body: unknown }>;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const a = answers[`${init?.method ?? 'GET'} ${url}`] ?? { body: { events: [], rules: [], active: [], breaches: [], actions: [], normalizations: [] } };
  const status = a.status ?? 200;
  return { ok: status < 400, status, json: async () => a.body };
});
const sent = (method: string) => fetchMock.mock.calls
  .filter(([, init]) => init?.method === method).map(([, init]) => JSON.parse(String(init?.body)));

const rule = { id: 'r1', slug: 'x', title: 'Errors', description: null, kind: 'count', metric: 'm', enabled: true, warn_threshold: 5, critical_threshold: 10, window_seconds: 300, min_sample: 0 };
const words = en.admin.observability;

function show(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nProvider initialLocale="en" initialTranslations={en}>{ui}</I18nProvider></QueryClientProvider>);
}

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  toast.mockReset();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  answers = {
    'GET /api/admin/alerts/rules': { body: { rules: [rule] } },
    'GET /api/admin/alerts/webhook': { body: { alerting_enabled: true, webhook_url: 'https://hooks.example.com/a', webhook_secret_set: true } },
  };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('alert rules', () => {
  it('an emptied threshold goes back to the saved one; a typed zero is sent', async () => {
    show(<AlertsPanel />);
    const warn = await screen.findByDisplayValue('5') as HTMLInputElement;
    fireEvent.change(warn, { target: { value: '' } });
    fireEvent.blur(warn);
    expect(warn.value).toBe('5');
    expect(sent('PATCH')).toEqual([]);

    fireEvent.change(warn, { target: { value: '0' } });
    fireEvent.blur(warn);
    await waitFor(() => expect(sent('PATCH')).toEqual([{ warn_threshold: 0 }]));
  });
});

describe('a refused value', () => {
  it('is said by the field\'s name, and the field shows the saved one again', async () => {
    answers['PATCH /api/admin/alerts/rules/r1'] = { status: 400, body: { error: 'Invalid input', fields: [{ field: 'window_seconds', code: 'too_small', limit: 60 }] } };
    show(<AlertsPanel />);
    const span = await screen.findByDisplayValue('300') as HTMLInputElement;
    fireEvent.change(span, { target: { value: '5' } });
    fireEvent.blur(span);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: words.alerts.updateFailed,
      description: `${words.alerts.windowSeconds}: The smallest value accepted is 60.`,
    })));
    expect(span.value).toBe('300');
  });
});

describe('the alert webhook', () => {
  const saveButton = () => screen.getByRole('button', { name: words.alerts.saveWebhook });
  const switchOf = () => screen.getAllByRole('switch').at(-1)!;

  it('the switch sends only itself, and a refusal is said', async () => {
    show(<AlertsPanel />);
    await waitFor(() => expect(saveButton()).toBeEnabled());
    answers['PUT /api/admin/alerts/webhook'] = { status: 500, body: { error: 'no' } };
    fireEvent.click(switchOf());
    await waitFor(() => expect(sent('PUT')).toEqual([{ alerting_enabled: false }]));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: words.alerts.saveFailed })));
  });

  it('cannot be saved or switched before the saved settings are read', async () => {
    answers['GET /api/admin/alerts/webhook'] = { status: 500, body: {} };
    show(<AlertsPanel />);
    expect(await screen.findByText(words.metrics.loadFailed)).toBeTruthy();
    expect(saveButton()).toBeDisabled();
    expect(switchOf()).toBeDisabled();
  });
});

describe('enforcement', () => {
  it('says neither live nor disabled while its switches are unknown', async () => {
    answers['GET /api/admin/enforcement/flags'] = { status: 500, body: {} };
    show(<EnforcementPanel />);
    expect(await screen.findByText(words.metrics.loadFailed)).toBeTruthy();
    expect(within(document.body).queryByText(words.enforcement.live)).toBeNull();
    cleanup();
    answers['GET /api/admin/enforcement/flags'] = { body: { flags: { kill_switch: false, dry_run: false, max_concurrent: 5 } } };
    show(<EnforcementPanel />);
    expect(await screen.findByText(words.enforcement.live)).toBeTruthy();
  });
});
