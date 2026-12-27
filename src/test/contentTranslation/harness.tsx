/** The shipped screens over the in-memory server, in the dashboard's English. */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, vi } from 'vitest';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import type { ContentServer } from './fakeServer';
import { Where } from './Where';

export function show(server: ContentServer, page: ReactNode, at = '/acme/translations') {
  vi.stubGlobal('fetch', server.fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter initialEntries={[at]}>{page}<Where /></MemoryRouter></I18nProvider>
    </QueryClientProvider>,
  );
}

/** Until the plans on sale are read, a screen does not know what it may offer. */
export async function plansRead(server: ContentServer) {
  await waitFor(() => expect(server.fetch.mock.calls.some(([url]) => String(url).endsWith('/api/plans'))).toBe(true));
  await act(async () => { await new Promise((done) => { setTimeout(done, 20); }); });
}

export const card = (key: string) => {
  const found = document.querySelector<HTMLElement>(`[data-content-text="${key}"]`);
  if (!found) throw new Error(`no text ${key}`);
  return found;
};
export const press = (key: string, action: string) => {
  const button = card(key).querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
  if (!button) throw new Error(`no ${action} on ${key}`);
  return button;
};
export const actionsOf = (key: string) => [...card(key).querySelectorAll('[data-action]')].map((one) => one.getAttribute('data-action'));
