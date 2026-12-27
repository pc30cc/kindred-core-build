// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { WidgetBridgeSettingsPanel } from '../../features/widget-bridge/SettingsPanel';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../../shared/buildBrand', () => ({
  BUILD_BRAND: 'respok', SHIPS_IRAN_KIT: false, SHIPS_INTL_KIT: true,
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'admin' } }) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (key: string) => key }) }));
vi.mock('@/features/widget-bridge/api', () => ({ bridgeRequest: request }));

const providers = ['crisp', 'chatwoot', 'tawk-to', 'smartsupp'];
const imported = [
  'tidio', ...providers, 'livechat', 'jivochat', 'zendesk', 'zoho-salesiq',
  'intercom', 'liveagent', 'drift', 'freshchat', 'olark',
];
const hidden = ['goftino', 'raychat', 'gapify', 'muchat', 'platform', 'custom'];

function mount(directory: string[]) {
  request.mockReset().mockImplementation(async (_workspace: string, path: string, method = 'GET', body?: unknown) => {
    if (path === '/settings') return { settings: method === 'PUT' ? body : {
      enabled: false, identity: { name: 'Admin', email: '', phone: '' },
      allowedProviders: [...hidden, 'crisp', 'chatwoot'],
    } };
    if (path === '/site-lists') return { lists: {
      goftino: { urls: ['https://hidden.example/'], includeShared: false },
      crisp: { urls: ['https://visible.example/'], includeShared: false },
    } };
    if (path === '/directory') return { lists: directory.map(key => ({
      key, label: key, total: 1, messaged: 0, provider: providers.includes(key) ? key : null, body: null,
    })) };
    if (path.startsWith('/directory/')) return { sites: [], total: 0, hasMore: false };
    if (path.startsWith('/contacts')) return { contacts: [], hasMore: false };
    if (path === '/batches') return { batches: [] };
    if (path === '/route') return { route: 'auto', available: { iran: false, mac: false } };
    if (path === '/live') return { frame: null };
    throw new Error(`Unexpected request ${method} ${path}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>
    <WidgetBridgeSettingsPanel workspaceId="workspace" slug="admin" />
  </MemoryRouter></QueryClientProvider>);
}

function options(select: HTMLSelectElement) {
  return Array.from(select.options, option => option.value);
}

afterEach(cleanup);

it('uses international adapters throughout the panel and loads the Crisp draft by default', async () => {
  mount([]);
  const manual = await screen.findByLabelText<HTMLSelectElement>('widgetBridge.lists.select');
  expect(options(manual)).toEqual(['shared', ...providers]);
  expect(manual.value).toBe('crisp');
  expect(options(screen.getByLabelText<HTMLSelectElement>('widgetBridge.provider'))).toEqual(['auto', ...providers]);
  expect(screen.queryByText('widgetBridge.advanced')).toBeNull();
  const batch = screen.getByLabelText<HTMLSelectElement>('widgetBridge.lists.sendProvider');
  expect(options(batch)).toEqual(['auto', ...providers]);
  await screen.findByDisplayValue('https://visible.example/');
  fireEvent.click(screen.getByText('widgetBridge.lists.prepare'));
  await waitFor(() => expect(batch.value).toBe('crisp'));
  expect(request.mock.calls.some(([, , method]) => method === 'POST')).toBe(false);
});

it('keeps existing visible settings and drops stale providers on save', async () => {
  mount([]);
  await screen.findByDisplayValue('Admin');
  const controls = screen.getByText('widgetBridge.allowedProviders').closest('fieldset')!;
  expect(Array.from(controls.querySelectorAll('label'), label => label.textContent))
    .toEqual(['Crisp', 'Chatwoot', 'Tawk.to', 'Smartsupp']);
  expect(screen.getByLabelText<HTMLInputElement>('Smartsupp').checked).toBe(false);
  fireEvent.click(screen.getByLabelText('Chatwoot'));
  fireEvent.click(screen.getByText('widgetBridge.save'));
  await waitFor(() => expect(request).toHaveBeenCalledWith('workspace', '/settings', 'PUT',
    expect.objectContaining({ allowedProviders: ['crisp'] })));
});

it('separates the ten locally tested widgets from the live provider controls', async () => {
  mount([]);
  const status = await screen.findByRole('region', { name: 'widgetBridge.localTests.title' });
  expect(status.closest('fieldset')).toBeNull();
  expect(status.querySelector('input,button,select,textarea,a')).toBeNull();
  expect(status.textContent).toContain('widgetBridge.localTests.help');
  expect(Array.from(status.querySelectorAll('dt'), term => term.textContent)).toEqual([
    'Tidio', 'LiveChat', 'JivoChat', 'Zendesk', 'Zoho SalesIQ',
    'Intercom', 'LiveAgent', 'Drift', 'Freshchat', 'Olark',
  ]);
  expect(Array.from(status.querySelectorAll('dd'), item => item.textContent)).toEqual([
    'online', 'draft', 'offline', 'messaging', 'question', 'newChat', 'open', 'open', 'draft', 'open',
  ].map(key => `widgetBridge.localTests.${key}`));
  expect(request.mock.calls.every(([, , method = 'GET']) => method === 'GET')).toBe(true);
});

it('selects the first visible imported list and keeps international lists without an adapter', async () => {
  mount([...hidden, 'respok', ...imported]);
  const directory = await screen.findByLabelText<HTMLSelectElement>('widgetBridge.directory.list');
  expect(options(directory)).toEqual(imported);
  expect(directory.value).toBe('tidio');
  await waitFor(() => expect(request).toHaveBeenCalledWith('workspace', expect.stringMatching(/^\/directory\/tidio\?/)));
  const reads = request.mock.calls.map(([, path]) => path).filter(path => path.startsWith('/directory/'));
  expect(reads.every(path => path.startsWith('/directory/tidio?'))).toBe(true);
  fireEvent.change(directory, { target: { value: 'tawk-to' } });
  await waitFor(() => expect(request).toHaveBeenCalledWith('workspace', expect.stringMatching(/^\/directory\/tawk-to\?/)));
});

it('shows an empty directory if every returned list is hidden', async () => {
  mount([...hidden, 'respok']);
  await screen.findByText('widgetBridge.directory.empty');
  expect(screen.queryByLabelText('widgetBridge.directory.list')).toBeNull();
  expect(request.mock.calls.some(([, path]) => path.startsWith('/directory/'))).toBe(false);
});
