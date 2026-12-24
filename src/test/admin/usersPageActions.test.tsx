/**
 * Super Admin → Users:
 *   - the row's keyboard shortcut is the row's own: Enter on its copy button
 *     copies;
 *   - saving a user writes the phone only when the admin changed it from what
 *     the form opened with, and the field waits for the number to be read;
 *   - a deletion that ends after the admin left the page leaves them where
 *     they are;
 *   - an address that is not one, or somebody else's, is said in a sentence;
 *   - the person's sent emails say which ones are never listed there;
 *   - the plan card: a plan that could not be read is no "no subscription",
 *     and a paid period shows its start; its assign dialog asks what Super
 *     Admin → Plans asks before it cuts or replaces a running period, and a
 *     revoke says that the period was paid for.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { publicSubscription } from '../../../server/services/billing/effectiveEntitlements';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
const waiting = vi.hoisted(() => ({ finish: (_: unknown) => {} }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/components/admin/UserBillingAccountsCard', () => ({ default: () => null }));
vi.mock('@/features/phone-verification/AdminPhoneVerificationCard', () => ({ AdminPhoneVerificationCard: () => null }));
vi.mock('@/lib/adminUserDeletion', () => ({
  adminGetUserDeletionStatus: vi.fn(),
  waitForUserDeletion: () => new Promise((r) => { waiting.finish = r; }),
}));

import AdminUsersPage from '@/pages/admin/UsersPage';

const ID = '11111111-1111-4111-8111-111111111111';
const WS = '22222222-2222-4222-8222-222222222222';
const u = en.admin.users;
const PLANS = [{ id: 'p', name: 'Startup', slug: 'startup' }, { id: 'f', name: 'Free', slug: 'free', is_free: true }];
const PROFILE = { id: ID, email: 'user@test.local', full_name: 'Some User', company_name: null, website_domain: null, preferred_locale: 'en', created_at: '2026-01-01T00:00:00Z' };

let calls: string[] = [];
let subscriptions: () => Response | Promise<Response>;
let phone: Promise<unknown>;
let plan: () => Response;
let saved: () => Response;
let refusal: string | null;
let roles: Array<{ role: string }>;
/** Answers of assign and revoke, one after the other; then they succeed. */
let refusals: Response[] = [];
let sent: Array<Record<string, unknown>> = [];
const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  calls = [];
  refusals = [];
  sent = [];
  phone = Promise.resolve({ phone: '+905551112233', country: 'TR', verified: true });
  plan = () => json({ plan: null, subscription: null });
  subscriptions = () => json({ subscriptions: [] });
  saved = () => json({ success: true });
  refusal = null;
  roles = [];
  for (const f of Object.values(toast)) f.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = String(url).replace(/^.*?\/api\//, '/').replace(/\?.*$/, '');
    // The sign-in state is read with a POST.
    if (path === '/admin/user-status') return json({});
    if (path === '/plans/admin/assign' || path === '/plans/admin/revoke') { sent.push(JSON.parse(String(init?.body))); if (refusals.length) { calls.push(`${method} ${path}`); return refusals.shift()!; } }
    if (method !== 'GET') { calls.push(`${method} ${path}`); if (refusal) return json({ error: refusal, code: refusal }, 409); return path.endsWith('/profile') ? saved() : json({ success: true }); }
    if (path === '/admin/management/users/count') return json({ count: 1 });
    if (path === '/admin/management/users') return json({ profiles: [PROFILE], users: [PROFILE] });
    if (path === `/admin/management/users/${ID}`) return json({ profile: PROFILE, workspaces: [{ id: WS, name: 'Acme', slug: 'acme', role: 'owner' }], roles: [] });
    if (path.endsWith('/phone-verification')) return json(await phone);
    if (path.endsWith('/roles')) return json({ roles });
    if (path.endsWith('/messages')) return json({ emails: [], sms: [] });
    if (path === `/plans/workspace/${WS}`) return plan();
    if (path === '/plans/admin/subscriptions') return subscriptions();
    if (path.startsWith('/plans/admin')) return json({ plans: PLANS });
    return json({});
  }));
});
afterEach(() => vi.unstubAllGlobals());

let go: (to: string) => void;
function Where() {
  go = useNavigate();
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}
function open(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/admin/users" element={<AdminUsersPage />} />
            <Route path="*" element={<p>elsewhere</p>} />
          </Routes>
          <Where />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const where = () => screen.getByTestId('where').textContent;

it('Enter on the copy button is the button\'s, Enter on the row opens the user', async () => {
  open('/admin/users');
  const copy = await screen.findByRole('button', { name: u.copy });
  // Not prevented: the browser goes on to click the button.
  expect(fireEvent.keyDown(copy, { key: 'Enter' })).toBe(true);
  expect(where()).toBe('/admin/users');
  fireEvent.keyDown(copy.closest('tr')!, { key: 'Enter' });
  await waitFor(() => expect(where()).toBe(`/admin/users?user=${ID}`));
});

it('the edit form of someone with no language chosen says so', async () => {
  const chosen = PROFILE.preferred_locale;
  (PROFILE as { preferred_locale: string | null }).preferred_locale = null;
  try {
    open(`/admin/users?user=${ID}`);
    await screen.findAllByText(PROFILE.full_name);
    fireEvent.click((await screen.findAllByRole('button', { name: u.editUser }))[0]);
    expect((await screen.findByRole('combobox', { name: u.preferredLocale })).textContent).toBe(u.localeNotSet);
  } finally { PROFILE.preferred_locale = chosen; }
});

it('the edit form says what a new e-mail address does', async () => {
  open(`/admin/users?user=${ID}`);
  fireEvent.click((await screen.findAllByRole('button', { name: u.editUser }))[0]);
  expect(await screen.findByText(u.emailEditHint)).toBeInTheDocument();
});

describe('the phone in the edit form', () => {
  const phoneField = (dialog: HTMLElement) =>
    within(dialog).getByText(u.phoneNumber).parentElement!.querySelector('input')!;
  const edit = async () => {
    fireEvent.click((await screen.findAllByRole('button', { name: u.editUser }))[0]);
    return screen.findByRole('dialog');
  };

  it('opened before the number was read: not editable until it is, and saving leaves it alone', async () => {
    let answer = (_: unknown) => {};
    phone = new Promise((r) => { answer = r; });
    open(`/admin/users?user=${ID}`);
    const dialog = await edit();
    expect(phoneField(dialog)).toBeDisabled();
    await act(async () => { answer({ phone: '+905551112233', country: 'TR', verified: true }); });
    await waitFor(() => expect(phoneField(dialog)).toBeEnabled());
    expect(phoneField(dialog).value).toBe('+905551112233');
    fireEvent.click(within(dialog).getByRole('button', { name: u.saveChanges }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(u.userUpdated));
    expect(calls).toEqual([`PATCH /admin/users/${ID}/profile`]);
  });

  it('cleared by the admin: removed', async () => {
    open(`/admin/users?user=${ID}`);
    await screen.findAllByText(PROFILE.full_name);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const dialog = await edit();
    expect(phoneField(dialog).value).toBe('+905551112233');
    fireEvent.change(phoneField(dialog), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: u.saveChanges }));
    await waitFor(() => expect(calls).toEqual([`PATCH /admin/users/${ID}/profile`, `DELETE /admin/users/${ID}/phone`]));
  });
});

it.each([
  ['not an address', { error: 'invalid_email', code: 'invalid_email' }, 400, en.auth.emailInvalid],
  ["another account's", { error: 'An account with this email already exists', code: 'email_in_use' }, 409, u.emailInUse],
])('an email that is %s is said in a sentence', async (_name, body, status, sentence) => {
  saved = () => json(body, status);
  open(`/admin/users?user=${ID}`);
  fireEvent.click((await screen.findAllByRole('button', { name: u.editUser }))[0]);
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByDisplayValue(PROFILE.email), { target: { value: 'someone@' } });
  fireEvent.click(within(dialog).getByRole('button', { name: u.saveChanges }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it.each([
  ['cannot_block_self', u.cannotBlockSelf],
  ['last_platform_admin', u.lastPlatformAdmin],
])('an account that may not be blocked (%s): why, in a sentence', async (code, sentence) => {
  refusal = code;
  open(`/admin/users?user=${ID}`);
  fireEvent.keyDown(await screen.findByRole('button', { name: u.moreActions }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: u.blockUser }));
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: en.common.confirm }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
});

it("one's own admin role is not taken: why, in a sentence", async () => {
  roles = [{ role: 'admin' }];
  refusal = 'cannot_remove_own_admin';
  open(`/admin/users?user=${ID}`);
  const tab = await screen.findByRole('tab', { name: u.tabSecurity });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(await screen.findByRole('button', { name: u.removeRole }));
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: en.common.confirm }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(u.cannotRemoveOwnAdmin));
});

it('the sent emails say which ones are not listed', async () => {
  open(`/admin/users?user=${ID}`);
  const tab = await screen.findByRole('tab', { name: u.tabMessages });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
  expect(await screen.findByText(u.messagesEmailsNote)).toBeInTheDocument();
});

it('a deletion that ends after the admin left does not take them back', async () => {
  open(`/admin/users?user=${ID}`);
  fireEvent.keyDown(await screen.findByRole('button', { name: u.moreActions }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: u.deleteUser }));
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: PROFILE.email } });
  fireEvent.click(within(dialog).getByRole('button', { name: u.deleteUser }));
  await waitFor(() => expect(calls).toHaveLength(1));
  act(() => go('/admin/other'));
  await screen.findByText('elsewhere');
  await act(async () => { waiting.finish({ state: 'deleted' }); });
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith(u.deleteUserSuccess));
  expect(where()).toBe('/admin/other');
});

describe('the plan card', () => {
  const openPlans = async () => {
    open(`/admin/users?user=${ID}`);
    fireEvent.mouseDown(await screen.findByRole('tab', { name: new RegExp(u.tabWorkspaces) }));
    return screen.findByRole('button', { name: u.changePlan });
  };

  it('a plan that could not be read: says so, offers a retry, no plan change', async () => {
    plan = () => json({ error: 'plan_status_unavailable' }, 503);
    const change = await openPlans();
    expect(await screen.findByText(u.planLoadFailed)).toBeInTheDocument();
    expect(screen.queryByText(u.noActiveSub)).toBeNull();
    expect(change).toBeDisabled();
    plan = () => json({ plan: { id: 'p', name: 'Startup', slug: 'startup' }, subscription: { status: 'active', plan_id: 'p' } });
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText('Startup')).toBeInTheDocument();
    expect(change).toBeEnabled();
  });

  it('a paid period shows its start, also after a trial', async () => {
    const row = {
      status: 'active', plan_id: 'p', trial_end: '2026-05-01T00:00:00Z',
      current_period_start: '2026-06-01T12:00:00Z', current_period_end: '2027-06-01T12:00:00Z',
    };
    plan = () => json({ plan: { id: 'p', name: 'Startup', slug: 'startup' }, subscription: publicSubscription(row) });
    await openPlans();
    const label = await screen.findByText(u.periodStart);
    expect(label.parentElement!.textContent).toContain('2026-06-01');
    expect(screen.queryByText(u.trialEnd)).toBeNull();
  });
});

describe('assigning and revoking over a running period', () => {
  const a = en.admin.plans.assign;
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  const runs = (end: string, change: string) => {
    const row = { workspace_id: WS, status: 'active', plan_id: 'p', current_period_start: inDays(-3), current_period_end: end, metadata: { source: 'simple_billing', change } };
    plan = () => json({ plan: PLANS[0], subscription: publicSubscription(row) });
    subscriptions = () => json({ subscriptions: [{ id: 's', ...row }] });
  };
  const card = async () => {
    open(`/admin/users?user=${ID}`);
    fireEvent.mouseDown(await screen.findByRole('tab', { name: new RegExp(u.tabWorkspaces) }));
    const change = await screen.findByRole('button', { name: u.changePlan });
    await waitFor(() => expect(change).toBeEnabled());
    return change;
  };
  const dialogOf = async () => {
    fireEvent.click(await card());
    const dialog = await screen.findByRole('dialog');
    return { save: within(dialog).getByRole('button', { name: u.save }), end: dialog.querySelector<HTMLInputElement>('input[type="date"]')!, dialog };
  };
  const ready = (save: HTMLElement) => waitFor(() => expect(save).toBeEnabled());

  it('a period the customer paid for: asked first, sent on the answer', async () => {
    runs(inDays(200), 'purchase');
    const { save } = await dialogOf();
    await ready(save);
    fireEvent.click(save);
    const ask = await screen.findByRole('alertdialog');
    expect(ask).toHaveTextContent(a.confirmTitle);
    expect(ask).toHaveTextContent(a.confirmPaid);
    // The dialog keeps the period's own end, so nothing is cut.
    expect(ask).not.toHaveTextContent(a.confirmEarlier);
    expect(calls).toEqual([]);
    fireEvent.click(within(ask).getByRole('button', { name: u.confirmAction }));
    await waitFor(() => expect(calls).toEqual(['POST /plans/admin/assign']));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(u.planAssigned));
  });

  it('an earlier end: asked first, and a refusal of the question sends nothing', async () => {
    runs(inDays(200), 'admin_assign');
    const { save, end } = await dialogOf();
    await ready(save);
    fireEvent.change(end, { target: { value: inDays(20).slice(0, 10) } });
    fireEvent.click(save);
    const ask = await screen.findByRole('alertdialog');
    expect(ask).toHaveTextContent(a.confirmEarlier);
    expect(ask).not.toHaveTextContent(a.confirmPaid);
    fireEvent.click(within(ask).getByRole('button', { name: u.cancelAction }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls).toEqual([]);
  });

  it('nothing cut: assigned at once; an end that has passed is not taken', async () => {
    runs(inDays(20), 'admin_assign');
    const { save, end, dialog } = await dialogOf();
    await ready(save);
    fireEvent.change(end, { target: { value: inDays(-2).slice(0, 10) } });
    expect(dialog).toHaveTextContent(a.endPassed);
    expect(save).toBeDisabled();
    fireEvent.change(end, { target: { value: inDays(90).slice(0, 10) } });
    fireEvent.click(save);
    await waitFor(() => expect(calls).toEqual(['POST /plans/admin/assign']));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a running plan that could not be read: asked first', async () => {
    runs(inDays(20), 'admin_assign');
    subscriptions = () => json({ error: 'Request failed' }, 500);
    const { save } = await dialogOf();
    await ready(save);
    fireEvent.click(save);
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(a.unknown);
    expect(calls).toEqual([]);
  });

  it('a plan bought after the list was read: asked with the fresh one, for an assignment and for a revoke', async () => {
    const changed = () => json({ error: 'SUBSCRIPTION_CHANGED' }, 409);
    runs(inDays(20), 'admin_assign');
    const { save, end } = await dialogOf();
    await ready(save);
    fireEvent.change(end, { target: { value: inDays(90).slice(0, 10) } });
    refusals = [changed()];
    runs(inDays(30), 'purchase');
    fireEvent.click(save);
    const ask = await screen.findByRole('alertdialog');
    expect(ask).toHaveTextContent(a.changed);
    expect(ask).toHaveTextContent(a.confirmPaid);
    fireEvent.click(within(ask).getByRole('button', { name: u.confirmAction }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(u.planAssigned));
    expect(sent).toHaveLength(2);
    expect(sent[0].seen).not.toBe(sent[1].seen);

    refusals = [changed()];
    fireEvent.click(await screen.findByRole('button', { name: u.revokePlan }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: u.confirmAction }));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent(a.changed));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: u.confirmAction }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(u.planRevoked));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a revoke says that the period was paid for', async () => {
    runs(inDays(200), 'renewal');
    await card();
    fireEvent.click(screen.getByRole('button', { name: u.revokePlan }));
    const ask = await screen.findByRole('alertdialog');
    expect(ask).toHaveTextContent(u.revokeConfirm);
    await waitFor(() => expect(ask).toHaveTextContent(a.confirmPaid));
    expect(calls).toEqual([]);
  });

  it('a revoke waits for that answer, and goes with the period it was asked about', async () => {
    runs(inDays(200), 'renewal');
    const listed = subscriptions;
    let arrive = (_: Response) => {};
    subscriptions = () => new Promise<Response>((r) => { arrive = r; });
    await card();
    fireEvent.click(screen.getByRole('button', { name: u.revokePlan }));
    const ask = await screen.findByRole('alertdialog');
    const confirm = within(ask).getByRole('button', { name: u.confirmAction });
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(calls).toEqual([]);
    arrive(await listed());
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(ask).toHaveTextContent(a.confirmPaid);
    fireEvent.click(confirm);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(u.planRevoked));
    expect(sent).toEqual([{ workspaceId: WS, seen: expect.any(String) }]);
  });

  it('a list that cannot be read is said, and the revoke can still be answered', async () => {
    runs(inDays(200), 'renewal');
    subscriptions = () => json({ error: 'Request failed' }, 500);
    await card();
    fireEvent.click(screen.getByRole('button', { name: u.revokePlan }));
    const ask = await screen.findByRole('alertdialog');
    await waitFor(() => expect(ask).toHaveTextContent(a.unknown));
    expect(within(ask).getByRole('button', { name: u.confirmAction })).toBeEnabled();
  });
});

it.each([
  ['refused', () => ({ writeText: vi.fn(async () => { throw new DOMException('no', 'NotAllowedError'); }) })],
  ['missing (plain HTTP)', () => undefined],
])('a clipboard that is %s: says the e-mail was not copied', async (_name, clipboard) => {
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: clipboard() } }));
  open('/admin/users');
  fireEvent.click(await screen.findByRole('button', { name: u.copy }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.common.copyFailed));
  expect(toast.success).not.toHaveBeenCalled();
});

it('says the e-mail is copied once it is', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
  open('/admin/users');
  fireEvent.click(await screen.findByRole('button', { name: u.copy }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith(u.copied));
  expect(writeText).toHaveBeenCalledWith(PROFILE.email);
});

it('the messages tab says whose emails it lists, and never that none was sent', async () => {
  open(`/admin/users?user=${ID}`);
  const tab = await screen.findByRole('tab', { name: u.tabMessages });
  fireEvent.mouseDown(tab, { button: 0 });
  expect(await screen.findByText(u.messagesEmailsNote)).toBeTruthy();
  expect(u.messagesEmailsNote).toMatch(/for a workspace/);
  expect(screen.getByText(u.messagesNoEmails).textContent).toMatch(/of a workspace/);
});
