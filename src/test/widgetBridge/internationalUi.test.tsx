// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { BatchPanel } from '../../features/widget-bridge/BatchPanel';
import { TidioCheck } from '../../features/widget-bridge/TidioCheck';
import { deliveryReason } from '../../features/widget-bridge/deliveryReason';
import { WidgetBridgeSettingsPanel } from '../../features/widget-bridge/SettingsPanel';
import { widgetBridgeEn, widgetBridgeFa, widgetBridgeTr } from '../../i18n/widgetBridge';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../../shared/buildBrand', () => ({
  BUILD_BRAND: 'respok', SHIPS_IRAN_KIT: false, SHIPS_INTL_KIT: true,
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'admin' } }) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (key: string) => key }) }));
vi.mock('@/features/widget-bridge/api', () => ({ bridgeRequest: request }));

const providers = ['crisp', 'chatwoot', 'tawk-to', 'smartsupp', 'livechat', 'tidio', 'jivochat'];
const reviewed = [
  { provider: 'crisp', label: 'Crisp' },
  { provider: 'livechat', label: 'LiveChat' },
  { provider: 'tidio', label: 'Tidio' },
  { provider: 'jivochat', label: 'JivoChat' },
];
const imported = [
  'tidio', ...providers.filter(id => id !== 'tidio'), 'zendesk', 'zoho-salesiq',
  'intercom', 'liveagent', 'drift', 'freshchat', 'olark',
];
const hidden = ['goftino', 'raychat', 'gapify', 'muchat', 'platform', 'custom'];

const exampleSites = ['first.example', 'second.example.org'].map(domain => ({
  domain, url: `https://${domain}/`, last_delivery: null, replied: false, clicks: 0,
}));

function renderBridge(panel: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>{panel}</MemoryRouter></QueryClientProvider>);
}

function mount(directory: string[], fixture?: {
  enabled: boolean; busy?: boolean; liveUnavailable?: boolean; singleFailure?: string;
  selected?: string[]; adapter?: string | null;
}) {
  const sites = fixture ? exampleSites : [];
  let delivery = '';
  let allowedProviders = [...hidden, ...(fixture?.selected ?? ['crisp', 'chatwoot'])];
  request.mockReset().mockImplementation(async (_workspace: string, path: string, method = 'GET', body?: unknown) => {
    if (path === '/settings' && method === 'PUT') allowedProviders = (body as { allowedProviders: string[] }).allowedProviders;
    if (path === '/settings') return { settings: method === 'PUT' ? body : {
      enabled: !!fixture?.enabled, identity: { name: 'Admin', email: '', phone: '' },
      allowedProviders,
    } };
    if (path === '/site-lists') return { lists: {
      goftino: { urls: ['https://hidden.example/'], includeShared: false },
      crisp: { urls: ['https://visible.example/'], includeShared: false },
    } };
    if (path === '/directory') return { lists: directory.map(key => ({
      key, label: key, total: sites.length || 1, messaged: 0,
      provider: fixture?.adapter !== undefined ? fixture.adapter : providers.includes(key) ? key : null,
      body: fixture ? 'Saved draft' : null,
    })) };
    if (path.startsWith('/directory/')) return { sites, total: sites.length, hasMore: false };
    if (path.startsWith('/contacts')) return { contacts: [], hasMore: false };
    if (path === '/batches' && method === 'POST') {
      delivery = fixture?.singleFailure ? 'failed' : 'queued';
      return { batch: { id: 'one' } };
    }
    if (path === '/batches/one' && method === 'DELETE') {
      delivery = 'cancelled';
      return {};
    }
    if (path === '/batches/one?offset=0') return {
      items: [{ url: exampleSites[1].url, position: 1, delivery, error: fixture?.singleFailure ?? null }], hasMore: false,
    };
    if (path === '/batches') return { batches: fixture?.busy || delivery ? [{
      id: fixture?.busy ? 'other' : 'one', body: 'Test', total: 1, round_size: 1,
      status: delivery === 'cancelled' ? 'cancelled' : delivery === 'failed' ? 'completed' : 'running',
    }] : [] };
    if (path === '/route') return { route: 'auto', available: { iran: false, mac: false } };
    if (path === '/live') {
      if (fixture?.liveUnavailable) throw new Error('bridge_unavailable');
      return { frame: null };
    }
    throw new Error(`Unexpected request ${method} ${path}`);
  });
  renderBridge(<WidgetBridgeSettingsPanel workspaceId="workspace" slug="admin" />);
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
    .toEqual(['Crisp', 'Chatwoot', 'Tawk.to', 'Smartsupp', 'LiveChat', 'Tidio', 'JivoChat']);
  expect(screen.getByLabelText<HTMLInputElement>('Smartsupp').checked).toBe(false);
  fireEvent.click(screen.getByLabelText('Chatwoot'));
  fireEvent.click(screen.getByText('widgetBridge.save'));
  await waitFor(() => expect(request).toHaveBeenCalledWith('workspace', '/settings', 'PUT',
    expect.objectContaining({ allowedProviders: ['crisp'] })));
});

it('separates the seven locally tested widgets from the live provider controls', async () => {
  mount([]);
  const status = await screen.findByRole('region', { name: 'widgetBridge.localTests.title' });
  expect(status.closest('fieldset')).toBeNull();
  expect(status.querySelector('input,button,select,textarea,a')).toBeNull();
  expect(status.textContent).toContain('widgetBridge.localTests.help');
  expect(Array.from(status.querySelectorAll('dt'), term => term.textContent)).toEqual([
    'Zendesk', 'Zoho SalesIQ',
    'Intercom', 'LiveAgent', 'Drift', 'Freshchat', 'Olark',
  ]);
  expect(Array.from(status.querySelectorAll('dd'), item => item.textContent)).toEqual([
    'messaging', 'question', 'newChat', 'open', 'open', 'draft', 'open',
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

it.each([
  { key: 'zendesk', adapter: null },
  { key: 'livechat', adapter: null },
  { key: 'tidio', adapter: 'crisp' },
  { key: 'jivochat', adapter: 'goftino' },
])('omits send controls when directory $key has missing or mismatched adapter $adapter', async ({ key, adapter }) => {
  mount([key], { enabled: true, adapter });
  await screen.findByText(exampleSites[1].domain);
  expect(screen.queryByText('widgetBridge.single.review')).toBeNull();
  expect(screen.queryByText('widgetBridge.directory.sendAll')).toBeNull();
  expect(screen.queryByText('widgetBridge.directory.prepare')).toBeNull();
  expect(screen.getByText('widgetBridge.directory.noAdapter')).toBeTruthy();
  expect(request.mock.calls.every(([, , method = 'GET']) => method === 'GET')).toBe(true);
});

it.each(reviewed)('requires a saved selection for $label in directory and batch controls', async ({ provider, label }) => {
  mount([provider], { enabled: true, selected: ['chatwoot'] });
  await screen.findByTitle('first.example');
  const select = screen.getByLabelText<HTMLSelectElement>('widgetBridge.lists.sendProvider');
  fireEvent.change(select, { target: { value: provider } });
  fireEvent.change(screen.getByLabelText('widgetBridge.batch.sites'), { target: { value: 'first.example' } });
  fireEvent.change(screen.getByLabelText('widgetBridge.batch.message'), { target: { value: 'Test' } });
  const batch = screen.getByText<HTMLButtonElement>('widgetBridge.batch.start');
  const directory = screen.getByText<HTMLButtonElement>('widgetBridge.directory.sendAll');
  const checkbox = screen.getByLabelText<HTMLInputElement>(label);
  expect(checkbox.checked).toBe(false);
  expect(directory.disabled && batch.disabled).toBe(true);
  fireEvent.click(checkbox);
  expect(directory.disabled && batch.disabled).toBe(true);
  fireEvent.click(screen.getByText('widgetBridge.save'));
  await waitFor(() => expect(request).toHaveBeenCalledWith('workspace', '/settings', 'PUT',
    expect.objectContaining({ allowedProviders: ['chatwoot', provider] })));
  await waitFor(() => expect(directory.disabled || batch.disabled).toBe(false));
  expect(request.mock.calls.some(([, , method]) => method === 'POST')).toBe(false);
});

it.each([
  { provider: 'crisp', enabled: false, busy: false },
  { provider: 'smartsupp', enabled: true, busy: false },
  { provider: 'crisp', enabled: true, busy: true },
])('blocks single sends for $provider when enabled=$enabled and busy=$busy', async fixture => {
  mount([fixture.provider], fixture);
  fireEvent.click((await screen.findAllByText('widgetBridge.single.review'))[1]);
  const send = await screen.findByRole<HTMLButtonElement>('button', { name: 'widgetBridge.single.send' });
  expect(send.disabled).toBe(true);
  if (!fixture.busy) expect(screen.getByText('widgetBridge.single.settings')).toBeTruthy();
  fireEvent.click(send);
  expect(request.mock.calls.every(([, , method = 'GET']) => method === 'GET')).toBe(true);
});

it('does not submit when the live viewer cannot register before sending', async () => {
  mount(['crisp'], { enabled: true, liveUnavailable: true });
  fireEvent.click((await screen.findAllByText('widgetBridge.single.review'))[0]);
  const send = await screen.findByRole<HTMLButtonElement>('button', { name: 'widgetBridge.single.send' });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await within(send.closest('section')!).findByText('widgetBridge.live.error');
  expect(request.mock.calls.every(([, , method = 'GET']) => method === 'GET')).toBe(true);
});

it.each(reviewed)('reviews one $label site, starts live capture before sending once, and stops only that job', async ({ provider, label }) => {
  mount([provider], { enabled: true, selected: [provider] });
  fireEvent.click((await screen.findAllByText('widgetBridge.single.review'))[1]);
  const message = await screen.findByLabelText<HTMLTextAreaElement>('widgetBridge.single.message');
  const review = within(message.closest('section')!);
  expect(review.getByText(exampleSites[1].url)).toBeTruthy();
  expect(review.getByText(label)).toBeTruthy();
  expect(!!review.queryByText('widgetBridge.single.checkTidio')).toBe(provider === 'tidio');
  expect(message.value).toBe('Saved draft');
  const send = screen.getByRole<HTMLButtonElement>('button', { name: 'widgetBridge.single.send' });
  fireEvent.change(message, { target: { value: '  ' } });
  expect(send.disabled).toBe(true);
  fireEvent.change(message, { target: { value: ' Test ' } });
  await waitFor(() => expect(send.disabled).toBe(false));
  expect(request.mock.calls.every(([, , method = 'GET']) => method === 'GET')).toBe(true);
  const beforeClick = request.mock.calls.length;
  fireEvent.click(send);
  fireEvent.click(send);
  await waitFor(() => expect(request).toHaveBeenCalledWith('workspace', '/batches/one?offset=0'));
  const calls = request.mock.calls.slice(beforeClick);
  const firstWrite = calls.findIndex(([, , method]) => method === 'POST');
  expect(calls.slice(0, firstWrite).some(([, path]) => path === '/live')).toBe(true);
  expect(calls.filter(([, , method = 'GET']) => method !== 'GET')).toEqual([
    ['workspace', '/batches', 'POST', {
      urls: [exampleSites[1].url], provider, body: 'Test', auto: false, clientBatchId: expect.any(String),
    }],
  ]);
  await review.findByText('widgetBridge.delivery.queued');
  fireEvent.click(await review.findByRole('button', { name: 'widgetBridge.batch.stop' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('workspace', '/batches/one', 'DELETE'));
  await review.findByText('widgetBridge.delivery.cancelled');
  expect(review.queryByText('widgetBridge.batch.stop')).toBeNull();
});

it('explains a mismatched provider in single send without suggesting a retry', async () => {
  mount(['crisp'], { enabled: true, singleFailure: 'widget_provider_mismatch' });
  fireEvent.click((await screen.findAllByText('widgetBridge.single.review'))[0]);
  const send = await screen.findByRole<HTMLButtonElement>('button', { name: 'widgetBridge.single.send' });
  const review = within(send.closest('section')!);
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await review.findByText('widgetBridge.outcomes.mismatch');
  expect(review.queryByText('widgetBridge.single.send')).toBeNull();
  expect(review.queryByText('widgetBridge.batch.review')).toBeNull();
  expect(request.mock.calls.filter(([, , method]) => method === 'POST')).toHaveLength(1);
});

it('filters loaded failures and keeps reasons distinct from cancelled or unconfirmed sends', async () => {
  const rows = [
    ['sent', null], ['failed', 'widget_offline'], ['cancelled', 'batch_cancelled'],
    ['failed', 'private worker exception'], ['uncertain', 'worker_interrupted'], ['failed', 'prechat_incomplete'],
  ].map(([delivery, error], i) => ({ position: i + 1, url: `https://${i + 1}.example/`, delivery, error }));
  request.mockReset().mockImplementation(async (_workspace: string, path: string) => {
    if (path === '/batches') return { batches: [{
      id: 'history', body: 'Saved message', status: 'cancelled', failed: 3, total: rows.length,
      pending: 0, sent: 1, uncertain: 1, skipped: 1, round_size: 6, interval_seconds: 30,
    }] };
    if (path === '/batches/history?offset=0') return { items: rows.slice(0, 5), hasMore: true };
    if (path === '/batches/history?offset=5') return { items: rows.slice(5), hasMore: false };
    throw new Error('Unexpected request');
  });
  renderBridge(<BatchPanel workspaceId="workspace" enabled={false} />);
  fireEvent.click(await screen.findByText('widgetBridge.outcomes.showFailures'));
  await screen.findByText('widgetBridge.outcomes.offline');
  expect(screen.getByText('widgetBridge.outcomes.loaded')).toBeTruthy();
  expect(screen.getByText('widgetBridge.outcomes.unknown')).toBeTruthy();
  expect(screen.queryByText(/1\.example|3\.example|5\.example/)).toBeNull();
  fireEvent.click(screen.getByText('widgetBridge.batch.more'));
  await screen.findByText('widgetBridge.outcomes.incomplete');
  fireEvent.click(screen.getByText('widgetBridge.outcomes.showAll'));
  expect(screen.getByText('widgetBridge.outcomes.uncertain')).toBeTruthy();
  expect(screen.getByText('widgetBridge.delivery.cancelled')).toBeTruthy();
  expect(screen.queryByText(/private worker exception|batch_cancelled|worker_interrupted/)).toBeNull();
  expect(request.mock.calls.every(([, , method = 'GET']) => method === 'GET')).toBe(true);
});

it('maps only public failure codes and gives precedence to delivery status', () => {
  const reason = (error: string, delivery = 'failed') => deliveryReason({ error, delivery });
  expect(reason('widget_not_found')).toBe('widgetBridge.outcomes.missing');
  expect(reason('widget_offline')).toBe('widgetBridge.outcomes.offline');
  expect(reason('tawk_offline')).toBe('widgetBridge.outcomes.tawkOffline');
  expect(reason('widget_load_timeout')).toBe('widgetBridge.outcomes.timeout');
  expect(reason('composer_unavailable')).toBe('widgetBridge.outcomes.composer');
  expect(reason('identity_required')).toBe('widgetBridge.outcomes.identity');
  expect(reason('manual_action_required')).toBe('widgetBridge.outcomes.manual');
  expect(reason('provider_site_blocked', 'skipped')).toBe('widgetBridge.errors.provider_site_blocked');
  expect(reason('constructor')).toBe('widgetBridge.outcomes.unknown');
  expect(reason('widget_offline', 'uncertain')).toBe('widgetBridge.outcomes.uncertain');
  expect(reason('widget_offline', 'cancelled')).toBeNull();
  expect(reason('widget_offline', 'sent')).toBeNull();
});

it('offers a read-only Tidio check before a send and after a missing panel', async () => {
  mount(['tidio'], { enabled: true, selected: ['tidio'], singleFailure: 'tidio_no_panel' });
  fireEvent.click((await screen.findAllByText('widgetBridge.single.review'))[1]);
  const send = await screen.findByRole<HTMLButtonElement>('button', { name: 'widgetBridge.single.send' });
  const review = within(send.closest('section')!);
  await waitFor(() => expect(send.disabled).toBe(false));
  const check = () => {
    const link = review.getByRole<HTMLAnchorElement>('link', { name: /widgetBridge.single.checkTidio/ });
    expect(link.href).toBe(exampleSites[1].url);
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(review.getByText('widgetBridge.single.checkTidioHint')).toBeTruthy();
    const count = request.mock.calls.length;
    link.addEventListener('click', e => e.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(request.mock.calls).toHaveLength(count);
  };
  check();
  fireEvent.click(send);
  await review.findByText('widgetBridge.remoteErrors.tidio_no_panel');
  check();
  expect(request.mock.calls.filter(([, , method]) => method === 'POST')).toHaveLength(1);
});

it('shows the clean site root only for a failed Tidio panel in history', async () => {
  request.mockReset().mockImplementation(async (_workspace: string, path: string) => {
    if (path === '/batches') return { batches: [{ id: 'one', body: 'History', status: 'completed', failed: 2 }] };
    if (path === '/batches/one?offset=0') return { items: [
      { position: 1, delivery: 'failed', error: 'tidio_no_panel', url: 'https://shop.example.org/path?token=secret#hash' },
      { position: 2, delivery: 'uncertain', error: 'tidio_no_panel', url: 'https://other.example.org/' },
      { position: 3, delivery: 'failed', error: 'widget_offline', url: 'https://offline.example.org/' },
    ] };
    throw new Error('Unexpected request');
  });
  renderBridge(<BatchPanel workspaceId="workspace" enabled={false} />);
  fireEvent.click(await screen.findByText('History'));
  expect((await screen.findByRole<HTMLAnchorElement>('link')).href).toBe('https://shop.example.org/');
  expect(request.mock.calls.every(([, , method = 'GET']) => method === 'GET')).toBe(true);
});

it('rejects unsafe and provider destinations for manual checks', () => {
  for (const url of ['javascript:alert(1)', 'http://shop.example.org/', 'https://sub.tidio.co/', 'https://respok.app/',
    'https://me:password@shop.example.org/', 'https://shop.example.org:8080/', 'https://0x7f000001/', 'https://[::1]/',
    'https://localhost/', 'https://host.local/', 'https://metadata.google.internal/', 'https://shop.example.org\\@localhost/']) {
    const view = render(<TidioCheck url={url} />);
    expect(view.container.childElementCount).toBe(0);
    view.unmount();
  }
});

it.each(['tidio_script_missing', 'tidio_script_failed', 'tidio_not_ready', 'tidio_no_panel'] as const)(
  'explains %s in each locale without exposing arbitrary worker messages', error => {
    expect(deliveryReason({ delivery: 'failed', error })).toBe(`widgetBridge.remoteErrors.${error}`);
    expect(deliveryReason({ delivery: 'failed', error: error + ': private' })).toBe('widgetBridge.outcomes.unknown');
    expect(deliveryReason({ delivery: 'uncertain', error })).toBe('widgetBridge.outcomes.uncertain');
    for (const { remoteErrors } of [widgetBridgeEn, widgetBridgeFa, widgetBridgeTr]) {
      expect(remoteErrors[error]).toContain('Tidio');
      expect(/404.*410/.test(remoteErrors[error])).toBe(error === 'tidio_script_missing');
    }
  },
);

it('keeps the WebYar provider list separate', async () => {
  vi.resetModules();
  vi.doMock('../../../shared/buildBrand', () => ({
    BUILD_BRAND: 'webyar', SHIPS_IRAN_KIT: true, SHIPS_INTL_KIT: false,
  }));
  try {
    const legacy = await import('../../features/widget-bridge/providers');
    expect(legacy.bridgeProviders).toEqual([
      'platform', 'crisp', 'raychat', 'goftino', 'gapify', 'chatwoot', 'muchat', 'tawk-to', 'smartsupp', 'custom',
    ]);
    expect(legacy.defaultSiteList).toBe('goftino');
  } finally {
    vi.doUnmock('../../../shared/buildBrand');
    vi.resetModules();
  }
});
