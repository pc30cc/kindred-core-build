/**
 * Super Admin → Voice & Video: a workspace of a list opens its page in Super
 * Admin. Its own panel is for its members, and an admin is not one of them.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/useAdmin', () => ({
  useAdminWorkspaces: () => ({ data: [{ id: 'w-1', slug: 'acme', name: 'Acme', member_count: 2 }], isLoading: false }),
}));

import VoiceVideoPage from '@/pages/admin/VoiceVideoPage';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(['overrides', 'live', 'callbacks'])('the %s tab opens the workspace in Super Admin', async (tab) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[`/admin/voice-video?tab=${tab}`]}><VoiceVideoPage /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  const link = (await screen.findByText('Acme')).closest('a');
  expect(link?.getAttribute('href')).toBe('/admin/workspaces?id=w-1');
});
