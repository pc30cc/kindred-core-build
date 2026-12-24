/**
 * The platform's AI and call center switches and the member's role, once
 * read, stay as they were read when a later refresh fails: a section a member
 * is working in does not disappear for a moment of a restarting server. Read
 * for the first time and failing, the switches are off (fail closed).
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { planAccessOf } from '@/lib/planAccess';

const server = vi.hoisted(() => ({ down: false, role: 'owner' }));
const answer = <T,>(value: T) => (server.down ? Promise.reject(new Error('bad gateway')) : Promise.resolve(value));

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }) }));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => planAccessOf(null, false) }));
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    getCapabilities: () => answer({
      capabilities: { ai_agent_enabled: true, customer_ai_agent_visible: true, auto_answer_enabled: true },
    }),
  },
}));
vi.mock('@/lib/call-center-api', () => ({
  callCenterApi: { getCapabilities: () => answer({ workspace_call_center_visible: true }) },
}));

import { useWorkspaceSections } from '@/hooks/useWorkspaceSections';

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useWorkspaceSections(), { wrapper });
  const failed = () => client.getQueryCache().getAll().filter((q) => q.state.status === 'error').length;
  return { client, view, failed };
}

beforeEach(() => {
  server.down = false;
  server.role = 'owner';
  vi.stubGlobal('fetch', vi.fn(() => answer({ ok: true, json: async () => ({ role: server.role }) })));
});

describe('useWorkspaceSections', () => {
  it('keeps the switches and the role it read when a refresh fails', async () => {
    server.role = 'viewer';
    const { client, view, failed } = mount();
    const read = {
      aiSurface: true, aiAutoAnswer: true, callCenterEnabled: true, roleKnown: true, inboxAllowed: false,
    };
    await waitFor(() => expect(view.result.current).toMatchObject(read));
    server.down = true;
    await act(async () => { await client.refetchQueries(); });
    await waitFor(() => expect(failed()).toBe(3));
    expect(view.result.current).toMatchObject(read);
  });

  it('reads a switch that never answered as off', async () => {
    server.down = true;
    const { view, failed } = mount();
    await waitFor(() => expect(failed()).toBe(3), { timeout: 5000 });
    expect(view.result.current).toMatchObject({
      aiSurface: false, aiAutoAnswer: false, callCenterEnabled: false, roleKnown: false, isAdmin: false,
    });
  });
});
