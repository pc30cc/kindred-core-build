/**
 * Super Admin → Providers → Realtime. The dialog edits the settings it could
 * read, once per opening; a saved secret is never in a field; and a request
 * that failed says so instead of looking like an empty or a finished one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, configure } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast, useToast: () => ({ toast }) }));

import { AdminRealtimeCard } from '@/features/providers/AdminRealtimeCard';
import { RealtimeTopologyTab } from '@/features/providers/RealtimeTopologyTab';
import RealtimeControlPanel from '@/components/admin/observability/RealtimeControlPanel';
import EffectivePolicyPanel from '@/components/admin/observability/EffectivePolicyPanel';

const p = en.adminProviders.panel;
const config = {
  vendor: 'centrifugo', enabled: true, fallback_policy: 'strict',
  centrifugo: {
    ws_url: 'wss://rt.example.com', api_url: 'http://centrifugo:8000/api', api_key: 'abcd••••••••', token_hmac_secret: 'efgh••••••••',
    allowed_origins: ['https://a.example.com'], deployment_mode: 'single_memory',
  },
};

type Answer = { status?: number; body: unknown };
let answers: Record<string, Answer>;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const a = answers[`${init?.method ?? 'GET'} ${url}`] ?? { status: 500, body: {} };
  const status = a.status ?? 200;
  return { ok: status < 400, status, json: async () => a.body };
});
const sent = (method: string) => fetchMock.mock.calls
  .filter(([, init]) => init?.method === method)
  .map(([url, init]) => ({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined }));

let qc: QueryClient;
function show(ui: React.ReactElement) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nProvider initialLocale="en" initialTranslations={en}>{ui}</I18nProvider></QueryClientProvider>);
}
const openTab = (name: string) => {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
};

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  toast.mockReset();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  answers = { 'GET /api/realtime/admin/config': { body: { config } } };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the Realtime card', () => {
  it('has nothing to configure until the saved settings are read', async () => {
    answers['GET /api/realtime/admin/config'] = { status: 503, body: { error: 'x' } };
    show(<AdminRealtimeCard />);
    expect(await screen.findByText(p.settingsLoadFailed)).toBeTruthy();
    expect(screen.queryByText('Configure')).toBeNull();

    answers['GET /api/realtime/admin/config'] = { body: { config } };
    fireEvent.click(screen.getByRole('button', { name: p.retry }));
    expect(await screen.findByText('Configure')).toBeTruthy();
  });

  it('keeps what is typed through a refresh, a comma in the origins, and sends a typed key only', async () => {
    show(<AdminRealtimeCard />);
    fireEvent.click(await screen.findByText('Configure'));
    openTab('Centrifugo');
    const origins = await screen.findByPlaceholderText(/https:\/\/app\.yourdomain\.com/) as HTMLInputElement;
    const secrets = [...document.querySelectorAll('input[type="password"]')] as HTMLInputElement[];
    expect(secrets.map((i) => i.value)).toEqual(['', '']);

    fireEvent.change(origins, { target: { value: 'https://a.example.com,' } });
    expect(origins.value).toBe('https://a.example.com,');
    fireEvent.change(origins, { target: { value: 'https://a.example.com, https://b.example.com' } });
    fireEvent.change(secrets[0], { target: { value: 'new-key' } });

    answers['GET /api/realtime/admin/config'] = { body: { config: { ...config, fallback_policy: 'lenient' } } };
    await act(async () => { await qc.refetchQueries({ queryKey: ['admin-realtime-config'] }); });
    expect(origins.value).toBe('https://a.example.com, https://b.example.com');
    expect(secrets[0].value).toBe('new-key');

    answers['PUT /api/realtime/admin/config'] = { body: { config } };
    fireEvent.click(screen.getByText('Save Configuration'));
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    const { centrifugo } = sent('PUT')[0].body;
    expect(centrifugo.allowed_origins).toEqual(['https://a.example.com', 'https://b.example.com']);
    expect(centrifugo.api_key).toBe('new-key');
    expect(centrifugo).not.toHaveProperty('token_hmac_secret');
  });

  it('names what a refused topology is missing', async () => {
    show(<AdminRealtimeCard />);
    fireEvent.click(await screen.findByText('Configure'));
    answers['PUT /api/realtime/admin/config'] = { status: 400, body: { error: 'Topology refused', preflight: { errors: ['two nodes are needed', 'no balancer URL'] } } };
    fireEvent.click(screen.getByText('Save Configuration'));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0][0].description).toBe('Topology refused: two nodes are needed; no balancer URL');
  });

  it('a test that could not run says so; one that answers "down" shows its answer', async () => {
    show(<AdminRealtimeCard />);
    answers['POST /api/realtime/admin/test'] = { status: 500, body: { error: 'Internal error' } };
    fireEvent.click(await screen.findByText('Test'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: p.testFailed, description: 'Internal error' })));

    // An answer that names no status is no result either.
    answers['POST /api/realtime/admin/test'] = { status: 200, body: {} };
    fireEvent.click(await screen.findByText('Test'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: p.testFailed, description: 'Test failed: 200' })));

    answers['POST /api/realtime/admin/test'] = { status: 503, body: { status: 'down', message: 'no answer' } };
    fireEvent.click(await screen.findByText('Test'));
    expect(await screen.findByText('no answer')).toBeTruthy();
  });

  it('a change log that could not be read is not an empty one', async () => {
    show(<AdminRealtimeCard />);
    await screen.findByText('Configure');
    fireEvent.click(screen.getAllByRole('button').at(-1)!);
    expect(await screen.findByText(p.changeLogLoadFailed)).toBeTruthy();
    expect(screen.queryByText('No audit entries yet.')).toBeNull();
  });
});

describe('the node registry', () => {
  it('asks before a node is removed', async () => {
    answers['GET /api/realtime/admin/nodes'] = { body: {
      deployment_mode: 'load_balanced_redis', load_balancer_ws_url: null,
      nodes: [{ id: 'n1', name: 'rt-node-01', ws_url: 'wss://n1.example.com', api_url: 'http://n1:8000/api', enabled: true, accepting_new_connections: true, draining: false, weight: 1, health: null }],
    } };
    answers['DELETE /api/realtime/admin/nodes/n1'] = { body: { ok: true } };
    show(<RealtimeTopologyTab mode="load_balanced_redis" loadBalancerUrl="" onModeChange={() => {}} onLoadBalancerUrlChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Remove rt-node-01?')).toBeTruthy();
    expect(sent('DELETE')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(sent('DELETE')).toHaveLength(1));
  });
});

describe('the control plane', () => {
  const settings = {
    realtime_degraded_mode_enabled: false, realtime_disable_typing_on_overload: false,
    realtime_force_polling_on_critical_degradation: false, realtime_reconnect_backoff_multiplier_on_overload: 2,
    realtime_degraded_mode_ttl_seconds: 300, realtime_degraded_mode_auto_recover: true, realtime_fail_open_if_control_plane_stale: true,
    realtime_failover_enabled: false, realtime_failback_enabled: false, realtime_failover_cooldown_seconds: 60,
    realtime_failback_stable_window_seconds: 120, realtime_failover_error_threshold: 0.2, realtime_failover_latency_threshold_ms: 1000,
    realtime_failover_health_window_seconds: 60, realtime_provider_order: ['centrifugo', 'polling_builtin'], realtime_provider_lock: null,
  };
  const bundle = (over = {}) => ({ body: {
    settings: { ...settings, ...over }, defaults: settings,
    active: { configured_vendor: 'centrifugo', effective_vendor: 'centrifugo', source: 'engine', health: { status: 'healthy' }, fallback_policy: 'strict' },
  } });
  const words = en.admin.observability.realtimeControl;

  it('sends only what was changed here, and follows what was changed elsewhere', async () => {
    answers['GET /api/realtime/admin/control'] = bundle();
    answers['GET /api/realtime/admin/control/audit'] = { body: { entries: [] } };
    show(<RealtimeControlPanel />);
    fireEvent.click(await screen.findByLabelText(words.degradation.enable));

    answers['GET /api/realtime/admin/control'] = bundle({ realtime_failover_enabled: true });
    await act(async () => { await qc.refetchQueries({ queryKey: ['admin-realtime-control'] }); });
    await waitFor(() => expect(screen.getByLabelText(words.thresholds.enableFailover)).toBeChecked());
    expect(screen.getByLabelText(words.degradation.enable)).toBeChecked();

    const next = { realtime_failover_enabled: true, realtime_degraded_mode_enabled: true };
    answers['PUT /api/realtime/admin/control'] = { body: { ok: true, settings: { ...settings, ...next } } };
    answers['GET /api/realtime/admin/control'] = bundle(next);
    fireEvent.click(screen.getByRole('button', { name: words.saveChanges }));
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    expect(sent('PUT')[0].body).toEqual({ realtime_degraded_mode_enabled: true });
    expect(await screen.findByRole('button', { name: words.noChanges })).toBeDisabled();
  });

  it('an edit changed back while its save is under way is still an edit', async () => {
    answers['GET /api/realtime/admin/control'] = bundle();
    answers['GET /api/realtime/admin/control/audit'] = { body: { entries: [] } };
    show(<RealtimeControlPanel />);
    const enable = await screen.findByLabelText(words.degradation.enable);
    fireEvent.click(enable);
    let finish: (body: unknown) => void = () => {};
    answers['PUT /api/realtime/admin/control'] = { body: new Promise((resolve) => { finish = resolve; }) };
    fireEvent.click(screen.getByRole('button', { name: words.saveChanges }));
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    fireEvent.click(enable);

    const saved = { realtime_degraded_mode_enabled: true };
    answers['GET /api/realtime/admin/control'] = bundle(saved);
    await act(async () => { finish({ ok: true, settings: { ...settings, ...saved } }); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: words.saved })));
    expect(enable).not.toBeChecked();
    expect(screen.getByRole('button', { name: words.saveChanges })).toBeEnabled();
  });

  it('says that the settings, and the change log, could not be loaded', async () => {
    show(<RealtimeControlPanel />);
    expect(await screen.findByText(words.loadFailed)).toBeTruthy();
    cleanup();
    answers['GET /api/realtime/admin/control'] = bundle();
    show(<RealtimeControlPanel />);
    expect(await screen.findByText(p.changeLogLoadFailed)).toBeTruthy();
    expect(screen.queryByText(words.audit.empty)).toBeNull();
  });

  it('shows the policy in force without a workspace, and never the built-in one in its place', async () => {
    show(<EffectivePolicyPanel />);
    expect(await screen.findByText(words.loadFailed)).toBeTruthy();
    cleanup();
    answers['GET /api/realtime/admin/control/effective'] = { body: { policy: {
      effective_provider: 'polling_builtin', failover_epoch: 'epoch-7', policy_version: 'v9', reconnect_backoff_multiplier: 3,
      force_polling: true, typing_suppressed: true, degraded_mode: true, provider_locked: true,
    } } };
    show(<EffectivePolicyPanel />);
    expect(await screen.findByText('epoch-7')).toBeTruthy();
    expect(screen.getByText('polling_builtin')).toBeTruthy();
    expect(screen.queryByText(words.loadFailed)).toBeNull();

    // A refresh that failed: the last values stay, and are not passed off as current.
    answers['GET /api/realtime/admin/control/effective'] = { status: 503, body: {} };
    await act(async () => { await qc.refetchQueries({ queryKey: ['admin-realtime-effective-policy'] }); });
    expect(await screen.findByText(words.loadFailed)).toBeTruthy();
    expect(screen.getByText('epoch-7')).toBeTruthy();
  });
});
