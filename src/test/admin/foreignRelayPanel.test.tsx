/**
 * Super Admin → Voice & Video → Channels: the relay abroad. Its secret is
 * write-only, it cannot be switched on before there is a key, a save sends
 * only what changed, and the call check link is shown to copy.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));

import { ForeignRelayPanel } from '@/components/admin/calls/ForeignRelayPanel';

const c = en.admin.voiceVideo.control;
const EMPTY = { enabled: false, key_id: null, api_token_present: false, api_token_fingerprint: null, order: ['own', 'cf-tls', 'cf-udp', 'cf-tcp'] as const };
let sent: Array<{ url: string; body: unknown }>;

beforeEach(() => {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ ok: true, path: '/call-check?t=abc.def', expires_at: '' }), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (relay: object = {}, onSaved = vi.fn()) => {
  render(<I18nProvider initialLocale="en" initialTranslations={en}><ForeignRelayPanel relay={{ ...EMPTY, order: [...EMPTY.order], ...relay }} onSaved={onSaved} /></I18nProvider>);
  return onSaved;
};

it('waits for a key before it can be turned on, and sends what was typed', async () => {
  const onSaved = show();
  const toggle = screen.getByLabelText(c.foreignEnabled) as HTMLButtonElement;
  expect(toggle.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(c.foreignKeyId), { target: { value: ' key-1 ' } });
  fireEvent.change(screen.getByLabelText(c.foreignSecret), { target: { value: 'k1-secret' } });
  expect(toggle.disabled).toBe(false);
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: en.common.save }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(sent).toEqual([{ url: '/api/admin/calls/rtc-endpoints', body: { foreign_relay: { enabled: true, key_id: 'key-1', api_token: 'k1-secret' } } }]);
});

it('keeps a stored secret: a fingerprint on the page, nothing in the save', async () => {
  const onSaved = show({ enabled: true, key_id: 'key-1', api_token_present: true, api_token_fingerprint: '0123456789ab' });
  expect(screen.getByText(/0123456789ab/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText(c.foreignEnabled));
  fireEvent.click(screen.getByRole('button', { name: en.common.save }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(sent[0].body).toEqual({ foreign_relay: { enabled: false } });
});

it('makes a call check link', async () => {
  show();
  fireEvent.click(screen.getByRole('button', { name: c.foreignMakeLink }));
  await waitFor(() => expect((screen.getByLabelText(c.foreignCheck) as HTMLInputElement).value).toBe(`${window.location.origin}/call-check?t=abc.def`));
});
