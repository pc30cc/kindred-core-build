/**
 * The settings of a connected channel speak in words: its state, what went
 * wrong last, what a check found and where a refused token is put right, each
 * in the panel's language. A disconnected channel shows no account.
 *
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channelStateKey } from '@/components/plugins/channelWords';
import type { TelegramStatus } from '@/lib/plugins-api';
import fa from '@/i18n/locales/fa';
import { BOT_PROVIDER_IDS } from '../../../shared/channels/botProviders';
import { pluginErrorKeyOf } from '../../../shared/plugins/errorCodes';
import { statusOf } from './messengerStatus';
import { labelled, messengerFetch, openPanel, said, type Reply } from './messengerPages';
import { TRANSLATIONS } from './pluginsPages';

const toasts = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/toast', () => {
  const say = (text: string) => void toasts.push(text);
  return { toast: { success: say, error: say, info: say } };
});
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en', 'fa', 'tr'] }) }));

const words = fa.plugins;
let status: TelegramStatus;
let post: Reply;

beforeEach(() => {
  toasts.length = 0;
  vi.stubGlobal('fetch', vi.fn(messengerFetch(() => status, () => post)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('a refused token', () => {
  it.each(BOT_PROVIDER_IDS.map((id) => [id]))('%s: the panel names the place where it is found', (provider) => {
    const isBot = provider === 'telegram' || provider === 'bale';
    if (provider === 'x') return; // Connected on its own sign-in page: no token is pasted here.
    for (const { plugins } of Object.values(TRANSLATIONS)) {
      const field = (plugins[provider].field as Record<string, { hint: string }>)[isBot ? 'bot_token' : 'access_token'];
      expect(field.hint).toBeTruthy();
      // In Persian Bale's own is «بازوی پدر».
      expect(/botfather|بازوی پدر/i.test(field.hint)).toBe(isBot);
      // The words of the refusal are for all of them, so they name no other's place.
      expect(plugins.errors.invalid_token.body).not.toMatch(/botfather/i);
    }
  });

  it('is told once, without a second general line', async () => {
    status = statusOf('whatsapp', false);
    post = { status: 400, body: { error: 'invalid_token' } };
    openPanel('whatsapp', 'setup', 'setup', 'fa');
    const fill = async (field: { label: string }, value: string) =>
      fireEvent.change(await screen.findByLabelText(labelled(field.label)), { target: { value } });
    await fill(words.whatsapp.field.phone_number_id, '123456789012345');
    await fill(words.whatsapp.field.business_account_id, '123456789012346');
    await fill(words.whatsapp.field.access_token, `EAA${'x'.repeat(60)}`);
    fireEvent.click(screen.getByRole('button', { name: words.messenger.connect.submit }));
    expect(await screen.findAllByText(said(words.errors.invalid_token.title, 'whatsapp', 'fa'))).toHaveLength(1);
    expect(toasts).toEqual([]);
  });
});

describe('a connected channel', () => {
  it('its state in words, its name in Latin digits', async () => {
    status = statusOf('telegram', true, { botUsername: 'shop_222_bot' });
    openPanel('telegram', 'active', 'setup', 'fa');
    expect(await screen.findByText('@shop_222_bot')).toHaveAttribute('data-latin-digits');
    expect(screen.queryByText('connected')).toBeNull();
  });

  it('a phone number has no @', async () => {
    status = statusOf('whatsapp', true, { botUsername: '+98 21 0000 0000' });
    openPanel('whatsapp', 'active', 'setup', 'fa');
    expect(await screen.findByText('+98 21 0000 0000')).toBeInTheDocument();
  });

  it.each([
    ['telegram_403', 'provider_refused'],
    ['whatsapp_window_closed', 'delivery_failed'],
    ['telegram_401', 'credential_rejected'],
    ['x_retries_exhausted', null],
  ] as const)('its last error, %s, in words', async (code, key) => {
    expect(pluginErrorKeyOf(code)).toBe(key);
    status = statusOf('telegram', true, { lastErrorCode: code, problem: code });
    openPanel('telegram', 'attention', 'setup', 'fa');
    expect(await screen.findByText(said(words.errors[key ?? 'generic'].title, 'telegram', 'fa'))).toBeInTheDocument();
  });

  it.each([
    ['telegram', { webhookMatches: true, pendingUpdateCount: 2 }, words.messenger.check.registered],
    ['telegram', { webhookMatches: false }, said(words.errors.webhook_failed.title, 'telegram', 'fa')],
    ['whatsapp', { webhookMatches: false }, said(words.messenger.check.credential.good, 'whatsapp', 'fa')],
    ['telegram', { probeStatus: 'failed', probeError: 'bot_api_500' }, said(words.errors.provider_unreachable.title, 'telegram', 'fa')],
  ] as const)('%s: what a check found, %j', async (provider, found, text) => {
    status = statusOf(provider, true);
    post = { status: 200, body: { connected: true, probeStatus: 'succeeded', ...found } };
    openPanel(provider, 'active', 'setup', 'fa');
    fireEvent.click(await screen.findByRole('button', { name: words.messenger.care.check }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/probeStatus|bot_api_|\{"/);
  });

  it('each menu switch has its name', async () => {
    status = statusOf('telegram', true);
    openPanel('telegram', 'active', 'menu', 'fa');
    for (const control of await screen.findAllByRole('switch')) expect(control).toHaveAccessibleName();
  });
});

it('a disconnected channel shows no account, no stored token and nothing to disconnect', async () => {
  status = { ...statusOf('telegram', false, { status: 'disconnected', botUsername: 'shop_222_bot' }), hasToken: true };
  openPanel('telegram', 'setup', 'setup', 'fa');
  expect(await screen.findByRole('button', { name: words.messenger.connect.submit })).toBeInTheDocument();
  expect(screen.queryByText(/shop_222_bot/)).toBeNull();
  expect((await screen.findByLabelText<HTMLInputElement>(labelled(words.telegram.field.bot_token.label))).value).toBe('');
  expect(screen.queryByRole('button', { name: words.messenger.disconnect.action })).toBeNull();
});

it('Super Admin reads a channel\'s state in words, and one it has none for as an error', async () => {
  for (const { plugins } of Object.values(TRANSLATIONS)) {
    for (const state of ['connected', 'pending', 'error', 'disconnected'] as const) {
      expect(channelStateKey(state)).toBe(`plugins.runtime.state.${state}`);
      expect(plugins.runtime.state[state]).toBeTruthy();
    }
  }
  expect(channelStateKey('something_new')).toBe('plugins.runtime.state.error');
  await waitFor(() => expect(toasts).toEqual([]));
});
