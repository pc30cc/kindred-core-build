/**
 * Super Admin → Plans → Workspace console: a module that can be forced on or
 * off says what that changes. The Knowledge Base belongs to every plan
 * (server/routes/knowledgeBase.ts); its module covers the widget's help.
 */
import { beforeAll, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { CAPABILITY_REGISTRY } from '../../../server/services/billing/capabilityRegistry';

const WS = '11111111-1111-4111-8111-111111111111';
const kb = CAPABILITY_REGISTRY.find((c) => c.key === 'knowledge_base')!;
vi.mock('@/hooks/usePlans', () => {
  const list = () => ({ data: [], isLoading: false });
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useAdminPlans: list, useAdminSubscriptions: list, useCreatePlan: mutation, useUpdatePlan: mutation,
    useDeletePlan: mutation, useAssignPlan: mutation, useRevokePlan: mutation,
  };
});
vi.mock('@/hooks/useAdmin', () => ({ useAdminWorkspaces: () => ({ data: [{ id: WS, name: 'Aa', slug: 'aa' }], isLoading: false }) }));
vi.mock('@/hooks/useEntitlements', () => {
  const idle = { data: null, loading: false, error: null, reload: () => {} };
  const effective = { ...idle, data: { modules: { knowledge_base: { value: false, source: 'override' } }, channels: {}, features: {}, limits: {}, plan: null } };
  return {
    useCapabilityCatalog: () => ({ capabilities: [kb], loading: false, error: null }),
    useWorkspaceEffectiveEntitlements: (id: string | null) => (id ? effective : idle),
    useEntitlementDiagnostics: () => idle,
  };
});
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select data-testid="select" value={value} onChange={(e) => onValueChange(e.target.value)}><option value="" />{children}</select>
  ),
  SelectTrigger: () => null, SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import AdminPlansPage from '@/pages/admin/PlansPage';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ modules: [], channels: [], limits: [] })));
});

it('the console says what the Knowledge Base module covers', async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminPlansPage /></MemoryRouter></I18nProvider>
    </QueryClientProvider>,
  );
  fireEvent.mouseDown(screen.getByRole('tab', { name: new RegExp(en.admin.plans.tabs.console) }), { button: 0 });
  fireEvent.change(await screen.findByTestId('select'), { target: { value: WS } });
  expect(await screen.findByText(en.admin.plans.console.forcedOff)).toBeTruthy();
  expect(screen.getByText(/help section of the chat widget/)).toBeTruthy();
});
