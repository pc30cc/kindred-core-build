/**
 * Super Admin → Security (src/pages/admin/SecurityPage.tsx): blocking an
 * address says when the server refused it and keeps what was typed; a block
 * that was saved empties the form. An address that was not unblocked, or an
 * event that was not resolved, is said too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/api', () => ({ API_BASE: '' }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/toast', () => ({ toast: { error: toastError, success: vi.fn() } }));

import AdminSecurityPage from '@/pages/admin/SecurityPage';

const L = en.admin.security.blocklist;
let answer: { status: number; body: unknown };
const posted: unknown[] = [];
let listed: { ips: unknown[]; events: unknown[] };

beforeEach(() => {
  localStorage.setItem('app-locale', 'en');
  localStorage.setItem('app-locale-choice', 'en');
  posted.length = 0;
  listed = { ips: [], events: [] };
  toastError.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') {
      if (init.method === 'POST' && init.body) posted.push(JSON.parse(String(init.body)));
      return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
    }
    const body = url.includes('/blocked-ips') ? { ips: listed.ips } : url.includes('/events') ? { events: listed.events } : {};
    return { ok: true, status: 200, json: async () => body };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openBlockedTab() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider><AdminSecurityPage /></I18nProvider>
    </QueryClientProvider>,
  );
  const tab = (await screen.findAllByRole('tab'))[1];
  fireEvent.mouseDown(tab, { button: 0 });
  const ip = await screen.findByLabelText(L.ip) as HTMLInputElement;
  const reason = screen.getByLabelText(L.reason) as HTMLInputElement;
  return { ip, reason };
}

function block(form: { ip: HTMLInputElement; reason: HTMLInputElement }, ip: string) {
  fireEvent.change(form.ip, { target: { value: ip } });
  fireEvent.change(form.reason, { target: { value: 'abuse' } });
  fireEvent.click(screen.getByRole('button', { name: L.block }));
}

describe('blocking an address', () => {
  it('one typed in Persian digits is sent in Latin ones', async () => {
    answer = { status: 200, body: {} };
    block(await openBlockedTab(), ' ۱۰.۲۰.۳۰.۴۰ ');
    await waitFor(() => expect(posted).toEqual([{ ip: '10.20.30.40', reason: 'abuse' }]));
  });

  it('a range is refused in words, and what was typed stays', async () => {
    answer = { status: 400, body: { error: 'invalid_ip' } };
    const form = await openBlockedTab();
    block(form, '1.2.3.0/24');
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(L.invalidIp));
    expect(posted).toEqual([{ ip: '1.2.3.0/24', reason: 'abuse' }]);
    expect(form.ip.value).toBe('1.2.3.0/24');
    expect(form.reason.value).toBe('abuse');
  });

  it('one that is on the list already is said so', async () => {
    answer = { status: 409, body: { error: 'ip_already_blocked' } };
    block(await openBlockedTab(), '9.9.9.9');
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(L.alreadyBlocked));
  });

  it('one\'s own address is refused in words', async () => {
    answer = { status: 409, body: { error: 'cannot_block_own_ip' } };
    block(await openBlockedTab(), '9.9.9.9');
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(L.ownIp));
  });

  it('asks for what is missing', async () => {
    const form = await openBlockedTab();
    fireEvent.change(form.ip, { target: { value: '9.9.9.9' } });
    fireEvent.click(screen.getByRole('button', { name: L.block }));
    expect(toastError).toHaveBeenCalledWith(L.bothNeeded);
    expect(posted).toEqual([]);
  });

  it('any other failure is said too', async () => {
    answer = { status: 500, body: { error: 'db' } };
    const form = await openBlockedTab();
    block(form, '9.9.9.9');
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(L.blockFailed));
    expect(form.ip.value).toBe('9.9.9.9');
  });

  it('a saved block empties the form', async () => {
    answer = { status: 200, body: { success: true } };
    const form = await openBlockedTab();
    block(form, '9.9.9.9');
    await waitFor(() => expect(form.ip.value).toBe(''));
    expect(form.reason.value).toBe('');
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe('a change the server did not take is said', () => {
  beforeEach(() => { answer = { status: 500, body: { error: 'db' } }; });

  it('an address that was not unblocked', async () => {
    listed.ips = [{ id: 'b1', ip: '9.9.9.9', reason: 'abuse', created_at: '2026-12-01T00:00:00Z', expires_at: null }];
    await openBlockedTab();
    fireEvent.click(await screen.findByRole('button', { name: L.unblock }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(L.unblockFailed));
  });

  it('an event that was not marked as resolved', async () => {
    listed.events = [{ id: 'e1', event_type: 'brute_force', severity: 'critical', ip: '9.9.9.9', created_at: '2026-12-01T00:00:00Z', resolved: false, details: {} }];
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nProvider><AdminSecurityPage /></I18nProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: en.admin.security.resolve }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(en.admin.security.resolveFailed));
  });
});
