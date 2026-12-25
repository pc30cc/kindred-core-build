/**
 * Super Admin → Plans, what an edit must not lose or misread:
 *   - saving a plan keeps its texts in every stored language, the ones the
 *     panel does not offer now (or could not read) included;
 *   - a limit takes a typed -1, and text that is no limit is not saved;
 *   - one press of Create is one plan, however slow the check before it;
 *   - the overrides console: what is typed and which override is cleared belong
 *     to the workspace shown, and any workspace can be found by searching.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const OLD = '33333333-3333-4333-8333-333333333333';

const m = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  validate: vi.fn(),
  overrides: vi.fn(),
  deleteLimit: vi.fn(),
  setLimit: vi.fn(),
  region: vi.fn(),
  listArgs: [] as unknown[][],
  toastError: vi.fn(),
}));

const TEXTS = {
  en: { name: 'Pro', description: 'For teams' },
  fa: { name: 'حرفه‌ای', description: 'برای تیم‌ها' },
  tr: { name: 'Profesyonel', description: 'Ekipler için' },
};
const PLAN = {
  id: 'plan-pro', name: 'Pro', slug: 'pro', description: '', is_free: false, is_active: true, is_hidden: false,
  sort_order: 1, trial_days: 0, default_currency: 'USD', prices: {}, entitlements: {}, limits: { max_contacts: 5 },
  localized: TEXTS,
};

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: m.toastError, info: vi.fn(), warning: vi.fn() } }));
vi.mock('@/hooks/usePlans', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useAdminPlans: () => ({ data: [PLAN], isLoading: false }),
    useAdminSubscriptions: () => ({ data: [] }),
    useCreatePlan: () => ({ mutateAsync: m.create, isPending: false }),
    useUpdatePlan: () => ({ mutateAsync: m.update, isPending: false }),
    useDeletePlan: mutation,
    useAssignPlan: mutation,
    useRevokePlan: mutation,
  };
});
vi.mock('@/hooks/useAdmin', () => ({
  useAdminWorkspaces: (...args: unknown[]) => {
    m.listArgs.push(args);
    // The newest ones, unless the search names the old one.
    const rows = args[2] === 'old' ? [{ id: OLD, name: 'Old', slug: 'old' }] : [{ id: A, name: 'Aa', slug: 'aa' }, { id: B, name: 'Bb', slug: 'bb' }];
    return { data: rows, isLoading: false };
  },
}));
vi.mock('@/hooks/useEntitlements', async () => {
  const { CAPABILITY_REGISTRY: registry } = await import('../../../server/services/billing/capabilityRegistry');
  const effective = {
    workspace_id: 'w', modules: {}, channels: {}, features: {},
    limits: { max_contacts: { value: 7, source: 'override' } }, usage: null, raw: { entitlements: {}, limits: {} },
  };
  const idle = { data: null, loading: false, error: null, reload: () => {} };
  const caps = registry.filter((c) => ['max_contacts', 'included_ai_allowance_irr'].includes(c.key));
  return {
    useCapabilityCatalog: () => ({ capabilities: caps, loading: false, error: null }),
    useWorkspaceEffectiveEntitlements: (id: string | null) => (id ? { ...idle, data: effective } : idle),
    useEntitlementDiagnostics: () => idle,
  };
});
vi.mock('@/lib/entitlements-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/entitlements-api')>()),
  validatePlanPayload: m.validate,
  fetchWorkspaceOverrides: m.overrides,
  deleteWorkspaceLimitOverride: m.deleteLimit,
  setWorkspaceLimitOverride: m.setLimit,
}));
vi.mock('@/lib/platformPublicConfig', () => ({
  usePlatformPublicConfig: () => ({ data: undefined }),
  fetchPlatformPublicConfig: m.region,
}));
// Native <select>s in place of Radix's, which jsdom cannot open.
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select data-testid="select" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import AdminPlansPage from '@/pages/admin/PlansPage';
import { __resetEditionForTests } from '@/lib/edition';
import { capabilityLabel } from '@/lib/capability-i18n';

const p = en.admin.plans;
const contactsLabel = capabilityLabel('max_contacts', 'en', 'max_contacts');

function renderPage(path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[path]}><AdminPlansPage /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return client;
}
async function openEditor() {
  const client = renderPage();
  // The languages are read, or that has failed.
  await waitFor(() => expect(client.getQueryState(['platform-settings-locales'])?.status).toMatch(/success|error/));
  const edit = [...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].find((b) => !b.textContent?.trim());
  fireEvent.click(edit!);
  return screen.findByRole('dialog');
}
const save = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: p.form.updatePlan }));
const regionOf = (active_locales: string[]) => ({ branding: null, localized: [], region: { region_mode: 'multi', active_locales, default_locale: active_locales[0] }, realtime: null });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  for (const f of [m.create, m.update, m.deleteLimit, m.setLimit]) f.mockReset().mockResolvedValue({});
  m.toastError.mockReset();
  m.validate.mockReset().mockResolvedValue({ issues: [] });
  m.overrides.mockReset().mockImplementation(async (id: string) => ({ modules: [], channels: [], limits: [{ id: `ov-${id}`, limit_key: 'max_contacts', limit_value: 7 }] }));
  m.region.mockReset().mockResolvedValue(regionOf(['en']));
  m.listArgs.length = 0;
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  localStorage.clear();
  __resetEditionForTests();
});

describe('plan texts in every language', () => {
  it('a language that is not active now keeps its stored texts', async () => {
    m.region.mockResolvedValue(regionOf(['fa']));
    save(await openEditor());
    await waitFor(() => expect(m.update).toHaveBeenCalledTimes(1));
    expect(m.update.mock.calls[0][0].localized).toEqual(TEXTS);
  });

  it('so does every language when the active ones could not be read', async () => {
    m.region.mockRejectedValue(new Error('down'));
    save(await openEditor());
    await waitFor(() => expect(m.update).toHaveBeenCalledTimes(1));
    expect(m.update.mock.calls[0][0].localized).toEqual(TEXTS);
  });
});

describe('plan limits', () => {
  async function openLimits() {
    const dialog = await openEditor();
    const name = p.form.sections.limits.replace('{{count}}', '1');
    fireEvent.click(within(dialog).getByRole('button', { name }));
    const field = within(dialog).getByText(contactsLabel).closest('div.space-y-1')!.querySelector('input')!;
    return { dialog, field };
  }

  it('takes -1 typed key by key', async () => {
    const { dialog, field } = await openLimits();
    expect(field.value).toBe('5');
    fireEvent.change(field, { target: { value: '-' } });
    expect(field.value).toBe('-');
    fireEvent.change(field, { target: { value: `${field.value}1` } });
    save(dialog);
    await waitFor(() => expect(m.update).toHaveBeenCalledTimes(1));
    expect(m.update.mock.calls[0][0].limits.max_contacts).toBe(-1);
  });

  it('takes Persian digits', async () => {
    const { dialog, field } = await openLimits();
    fireEvent.change(field, { target: { value: '۲۵۰' } });
    save(dialog);
    await waitFor(() => expect(m.update).toHaveBeenCalledTimes(1));
    expect(m.update.mock.calls[0][0].limits.max_contacts).toBe(250);
  });

  it('says what is no limit, and does not save it', async () => {
    const { dialog, field } = await openLimits();
    fireEvent.change(field, { target: { value: '-5' } });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    save(dialog);
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(p.console.invalidLimit));
    expect(m.update).not.toHaveBeenCalled();
  });

  it.each(['iran', 'international'])('a -1 stored as the AI credit is saved as the nothing it grants (%s)', async (edition) => {
    localStorage.setItem('wy-edition', edition);
    __resetEditionForTests();
    const { limits } = PLAN;
    PLAN.limits = { ...limits, included_ai_allowance_irr: -1 } as typeof limits;
    try {
      save(await openEditor());
      await waitFor(() => expect(m.update).toHaveBeenCalledTimes(1));
    } finally {
      PLAN.limits = limits;
    }
    expect(m.update.mock.calls[0][0].limits).toEqual({ max_contacts: 5, included_ai_allowance_irr: 0 });
  });
});

it('two presses of Create while the check runs make one plan', async () => {
  let release = (_: unknown) => {};
  m.validate.mockImplementation(() => new Promise((r) => { release = r; }));
  renderPage();
  await screen.findByText(p.title);
  fireEvent.click([...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].find((b) => b.textContent?.trim())!);
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByPlaceholderText('Pro'), { target: { value: 'Team' } });
  fireEvent.change(within(dialog).getByPlaceholderText('pro'), { target: { value: 'team' } });
  const button = within(dialog).getByRole('button', { name: p.form.createPlan });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  fireEvent.click(button);
  release({ issues: [] });
  await waitFor(() => expect(m.create).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(m.create).toHaveBeenCalledTimes(1);
});

it('says the slug belongs to another plan, and keeps the form open', async () => {
  m.update.mockRejectedValue(Object.assign(new Error('slug_taken'), { status: 409, body: { error: 'slug_taken' } }));
  save(await openEditor());
  await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(p.validation.slugTaken));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

describe('the overrides console', () => {
  const pick = (id: string) => fireEvent.change(screen.getByTestId('select'), { target: { value: id } });
  const clear = () => screen.queryByTitle(p.console.clearTitle);
  const draft = () => screen.getByTestId('console-limit-max_contacts').closest('div.flex.items-center.justify-between')!.querySelector('input')!;

  it('starts empty on the next workspace, and clears only an override of the one shown', async () => {
    renderPage('/?tab=effective');
    await screen.findByTestId('select');
    pick(A);
    await waitFor(() => expect(clear()).not.toBeNull());
    fireEvent.change(draft(), { target: { value: '999' } });

    m.overrides.mockRejectedValue(new Error('down'));
    pick(B);
    expect(draft().value).toBe('');
    expect(clear()).toBeNull();
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(p.console.overridesLoadFailed));
    expect(clear()).toBeNull();
    expect(m.deleteLimit).not.toHaveBeenCalled();
  });

  it('finds a workspace beyond the first page by searching, and keeps it picked', async () => {
    renderPage('/?tab=effective');
    await screen.findByTestId('select');
    const search = screen.getByLabelText(en.admin.workspacesPage.search);
    fireEvent.change(search, { target: { value: 'old' } });
    await screen.findByRole('option', { name: 'Old (old)' });
    pick(OLD);
    await waitFor(() => expect(m.overrides).toHaveBeenCalledWith(OLD));
    fireEvent.change(search, { target: { value: '' } });
    await screen.findByRole('option', { name: 'Aa (aa)' });
    expect((screen.getByTestId('select') as HTMLSelectElement).value).toBe(OLD);
    expect(screen.getByRole('option', { name: 'Old (old)' })).toBeInTheDocument();
  });
});
