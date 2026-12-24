/**
 * The call center for whom it is: Settings and Install are the workspace's
 * owner and admins' (server/routes/callCenter.ts, requireWorkspaceAdmin), a
 * call's actions the operator roles'. Nobody is shown a control the server
 * refuses them.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const state = vi.hoisted(() => ({
  role: 'owner' as string,
  caps: {} as Record<string, unknown>,
  call: { id: 'c1', state: 'active', call_type: 'audio', visitor_name: 'Sara Ahmadi', metadata: {}, created_at: '2026-12-20T10:00:00Z', assigned_agent_id: null as string | null },
}));
const CAPS = {
  platform_enabled: true, workspace_enabled: true, workspace_call_center_visible: true, platform_callback_enabled: true,
  effective: {}, recording: { enabled_by_platform: true, enabled_by_plan: true },
};

vi.mock('@/hooks/useWorkspace', () => {
  const workspace = { id: 'ws-1', slug: 'acme' };
  return { useActiveWorkspace: () => ({ workspace }), useCurrentWorkspace: () => workspace, useWorkspacePath: () => (p: string) => `/acme${p}` };
});
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspaceRole', async (importOriginal) => ({
  ...(await importOriginal<object>()), useWorkspaceRole: () => ({ data: state.role, isPending: false }),
}));
vi.mock('@/hooks/useCallCenter', () => {
  const none = () => ({ data: undefined });
  const recording = { id: 'r1', call_id: 'c1', recording_type: 'audio_only', duration_seconds: 5, size_bytes: 9, created_at: '2026-12-20T10:00:00Z', has_storage: true, call: state.call };
  return {
    useCallCenterCapabilities: () => ({ data: state.caps }),
    useCallCenterOverview: none, useCallCenterSettings: none, useCallCenterCalls: none, useCallCenterAgentPresence: none,
    useCallCenterQueue: () => ({ data: { queue: [] }, isLoading: false }),
    useCallCenterCallLog: () => ({ data: {}, calls: [state.call], hasNextPage: false }),
    useCallCenterCall: (_ws: string, id: string | null) => ({ data: id ? { call: state.call, events: [], rating: null } : undefined }),
    useCallCenterRecordings: () => ({ data: {}, recordings: [recording], hasNextPage: false }),
    useCallCenterCallbacks: () => ({
      data: { callbacks: [{ id: 'cb1', status: 'requested', channel: 'audio', metadata: { name: 'Reza' }, contact_phone: '1', created_at: '2026-12-20T10:00:00Z' }] },
      isFetching: false, refetch: vi.fn(), dataUpdatedAt: 0,
    }),
    useCallCenterCallNotes: () => ({ data: { notes: [] }, isLoading: false }),
    useAddCallNote: () => ({ isPending: false }),
    useUpdateCallCenterSettings: () => ({ isPending: false }),
  };
});
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ status: 'ready', module: () => true, feature: () => true, channel: () => true, limit: () => null }) }));
vi.mock('@/lib/call-center-api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/call-center-api')>();
  return {
    ...real,
    callCenterApi: {
      ...real.callCenterApi,
      getAgentStatus: async () => ({ agents: [] }),
      listCallRecordings: async () => ({ recordings: [{ id: 'r1', recording_type: 'audio_only', duration_seconds: 5, size_bytes: 9, created_at: '2026-12-20T10:00:00Z', has_storage: true }] }),
    },
  };
});
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined, isPending: false }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const { CallCenterLayout } = await import('@/components/layout/CallCenterLayout');
const { RequireWorkspaceAdmin } = await import('@/features/auth/RequireWorkspaceAdmin');
const { CallNotesPanel } = await import('@/features/calls/CallNotesPanel');
const { DeskCallProvider } = await import('@/features/calls/DeskCallContext');
const OverviewPage = (await import('@/pages/app/call-center/OverviewPage')).default;
const LiveQueuePage = (await import('@/pages/app/call-center/LiveQueuePage')).default;
const CallsPage = (await import('@/pages/app/call-center/CallsPage')).default;
const CallbacksPage = (await import('@/pages/app/call-center/CallbacksPage')).default;
const RecordingsPage = (await import('@/pages/app/call-center/RecordingsPage')).default;

const At = () => <i data-testid="at">{useLocation().pathname}</i>;
function mount(path: string, role: string, operates = true, elevated = false) {
  state.role = role;
  state.caps = { ...CAPS, viewer_may_operate: operates, viewer_may_decline_for_all: elevated };
  const only = (page: string) => <RequireWorkspaceAdmin><p>{page}</p></RequireWorkspaceAdmin>;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[path]}>
          <DeskCallProvider>
            <At />
            <Routes>
              <Route path="/:slug/call-center" element={<CallCenterLayout />}>
                <Route index element={<OverviewPage />} />
                <Route path="queue" element={<LiveQueuePage />} />
                <Route path="calls" element={<CallsPage />} />
                <Route path="callbacks" element={<CallbacksPage />} />
                <Route path="recordings" element={<RecordingsPage />} />
                <Route path="install" element={only('install page')} />
                <Route path="settings" element={only('settings page')} />
              </Route>
              <Route path="/:slug/settings/general" element={only('general page')} />
              <Route path="/:slug/settings/profile" element={<p>profile</p>} />
            </Routes>
          </DeskCallProvider>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
/** Every link of the page that leads to Settings or Install. */
const adminLinks = () => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!).filter((h) => /\/(settings|install)$/.test(h));
const button = (name: string) => screen.queryByRole('button', { name, hidden: true });
const C = en.callCenter;

afterEach(() => { cleanup(); state.call.assigned_agent_id = null; });

describe('Settings and Install of the call center', { timeout: 30_000 }, () => {
  it.each(['owner', 'admin'])('%s reaches them from the tabs, the masthead and the pages', (role) => {
    mount('/acme/call-center', role, true, true);
    expect(adminLinks()).toHaveLength(5);
    cleanup();
    mount('/acme/call-center/queue', role, true, true);
    expect(adminLinks()).toHaveLength(6);
    cleanup();
    mount('/acme/call-center/settings', role, true, true);
    expect(screen.getByText('settings page')).toBeTruthy();
  });

  it.each(['agent', 'team_lead', 'viewer'])('%s sees no way to them', (role) => {
    for (const path of ['/acme/call-center', '/acme/call-center/queue']) {
      mount(path, role, role !== 'viewer');
      expect(adminLinks()).toEqual([]);
      expect(screen.getAllByText(C.layout.tabs.calls).length).toBeGreaterThan(0);
      cleanup();
    }
  });

  it.each(['settings', 'install'])('the address of %s leads everyone else to the overview', (page) => {
    mount(`/acme/call-center/${page}`, 'agent');
    expect(screen.queryByText(`${page} page`)).toBeNull();
    expect(screen.getByTestId('at').textContent).toBe('/acme/call-center');
  });

  it('a workspace whose own address is "call-center" keeps its settings\' way back', () => {
    mount('/call-center/settings/general', 'agent');
    expect(screen.getByText('profile')).toBeTruthy();
  });

  it('the app\'s own routes carry the guard', () => {
    const app = readFileSync('src/App.tsx', 'utf8');
    for (const page of ['CallCenterInstallPage', 'CallCenterSettingsPage']) expect(app).toContain(`<RequireWorkspaceAdmin><${page} /></RequireWorkspaceAdmin>`);
  });
});

describe('a role that answers no calls', { timeout: 30_000 }, () => {
  it('reads the callbacks and the recordings, without the operators\' buttons', () => {
    mount('/acme/call-center/callbacks', 'viewer', false);
    expect(screen.getByText('Reza')).toBeTruthy();
    for (const name of [C.callbacks.assignMe, C.callbacks.complete, C.callbacks.cancel]) expect(button(name)).toBeNull();
    cleanup();
    mount('/acme/call-center/recordings', 'viewer', false);
    expect(button(C.calls.loadPlayback)).toBeTruthy();
    expect(button(C.calls.download)).toBeNull();
    expect(button(C.calls.copyShareLink)).toBeNull();
    cleanup();
    mount('/acme/call-center/callbacks', 'agent');
    for (const name of [C.callbacks.assignMe, C.callbacks.complete, C.callbacks.cancel]) expect(button(name)).toBeTruthy();
  });

  it('opens a call and plays its recording, but neither ends it nor takes a file', async () => {
    mount('/acme/call-center/calls', 'viewer', false);
    expect(button(C.calls.exportSelectedZip)).toBeNull();
    fireEvent.click(screen.getByText('Sara Ahmadi'));
    expect(await screen.findByRole('button', { name: C.calls.loadPlayback, hidden: true })).toBeTruthy();
    for (const name of [C.calls.download, C.calls.downloadSelected, C.calls.downloadZip, C.calls.copyShareLink, C.calls.endCall]) expect(button(name)).toBeNull();
    expect(screen.queryAllByRole('checkbox', { hidden: true })).toHaveLength(0);
  });

  it('reads the notes without a field', () => {
    const notes = (readOnly?: boolean) => render(
      <I18nProvider initialLocale="en" initialTranslations={en}><CallNotesPanel workspaceId="ws-1" callId="c1" readOnly={readOnly} /></I18nProvider>,
    );
    notes(true);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(C.notes.empty)).toBeTruthy();
    cleanup();
    notes();
    expect(screen.getByRole('textbox')).toBeTruthy();
  });
});

describe('ending a call from the log', { timeout: 30_000 }, () => {
  it.each([
    ['an operator\'s own', 'me', false, true],
    ['a colleague\'s, for an operator', 'other', false, false],
    ['a colleague\'s, for an elevated role', 'other', true, true],
  ] as const)('%s', (_what, assigned, elevated, shown) => {
    state.call.assigned_agent_id = assigned;
    mount('/acme/call-center/calls', 'agent', true, elevated);
    fireEvent.click(screen.getByText('Sara Ahmadi'));
    expect(!!button(C.calls.endCall)).toBe(shown);
  });
});
