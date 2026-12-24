/**
 * The alert webhook's switch and its Save button write the address they were
 * given. While the saved settings are not read they are off, so neither puts
 * "no address" in the place of what is stored.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import AlertsPanel from '@/components/admin/observability/AlertsPanel';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('waits for the saved settings', async () => {
  let readable = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!String(url).endsWith('/webhook')) return new Response(JSON.stringify({ rules: [], events: [] }), { status: 200 });
    return readable
      ? new Response(JSON.stringify({ alerting_enabled: true, webhook_url: 'https://hooks.example.test/a', webhook_secret_set: false }), { status: 200 })
      : new Response(JSON.stringify({ error: 'internal_error' }), { status: 500 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}><AlertsPanel /></I18nProvider>
    </QueryClientProvider>,
  );
  const save = () => screen.getByRole<HTMLButtonElement>('button', { name: en.admin.observability.alerts.saveWebhook });
  await waitFor(() => expect(client.getQueryState(['admin-alert-webhook'])?.status).toBe('error'));
  expect(screen.getByRole<HTMLButtonElement>('switch').disabled).toBe(true);
  expect(save().disabled).toBe(true);

  readable = true;
  await client.refetchQueries({ queryKey: ['admin-alert-webhook'] });
  await waitFor(() => expect(save().disabled).toBe(false));
  expect(screen.getByRole<HTMLButtonElement>('switch').disabled).toBe(false);
  expect(screen.getByDisplayValue('https://hooks.example.test/a')).toBeTruthy();
});
