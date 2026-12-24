/**
 * The settings of a connected channel speak in words: its state, what went
 * wrong last, what a check found and where a refused token is put right, each
 * in the panel's language. A disconnected channel shows no account.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { connectErrorKey } from '@/components/plugins/channelWords';
import { BOT_PROVIDER_IDS, type BotProviderId } from '../../../shared/channels/botProviders';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => `/shop${p}` }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en', 'fa', 'tr'] }) }));

const { TelegramConfigPanel } = await import('@/components/plugins/TelegramConfigPanel');

const words = fa.plugins.telegram;
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) }) as Response;
let integration: Record<string, unknown>;
let post: { status: number; body: unknown };

beforeEach(() => {
  toast.mockClear();
  integration = { status: 'connected', botUsername: 'shop_222_bot', lastErrorCode: null };
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    String(url).includes('/status') ? answer(200, { installed: true, hasToken: true, integration }) : answer(post.status, post.body)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open(provider: BotProviderId = 'telegram', section: 'connection' | 'menu' = 'connection') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="fa" initialTranslations={fa}>
        <MemoryRouter><TelegramConfigPanel workspaceId="ws-1" section={section} provider={provider} /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('a refused token', () => {
  it.each(BOT_PROVIDER_IDS.map((id) => [id]))('%s: names the place where it is put right', (provider) => {
    const isBot = provider === 'telegram' || provider === 'bale';
    for (const texts of [en, fa, tr]) {
      const text = connectErrorKey('invalid_token', provider).split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], texts);
      expect(typeof text).toBe('string');
      expect(/BotFather/.test(String(text))).toBe(isBot);
    }
  });

  it('is told once, without a second general line', async () => {
    integration = { status: 'disconnected', botUsername: null };
    post = { status: 400, body: { error: 'invalid_token' } };
    open('whatsapp');
    fireEvent.change(await screen.findByLabelText(fa.plugins.whatsapp.accessToken), { target: { value: `EAA${'x'.repeat(60)}` } });
    fireEvent.change(screen.getByLabelText(fa.plugins.whatsapp.phoneNumberId), { target: { value: '123456789012345' } });
    fireEvent.click(screen.getByRole('button', { name: fa.plugins.action.connect }));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0][0]).toMatchObject({ title: fa.plugins.whatsapp.invalidToken, description: undefined });
  });
});

describe('a connected channel', () => {
  it('its state in words, its name in Latin digits', async () => {
    open();
    const name = await screen.findByText('@shop_222_bot');
    expect(name).toHaveAttribute('data-latin-digits');
    expect(screen.getByText(words.state.connected)).toBeInTheDocument();
    expect(screen.queryByText('connected')).toBeNull();
  });

  it('a phone number has no @', async () => {
    integration.botUsername = '+98 21 0000 0000';
    open('whatsapp');
    expect(await screen.findByText('+98 21 0000 0000')).toBeInTheDocument();
  });

  it.each([
    ['telegram_403', words.lastErrorText.blocked],
    ['whatsapp_window_closed', words.lastErrorText.window],
    ['x_retries_exhausted', words.lastErrorText.other],
    ['telegram_401', words.error.invalidToken],
  ])('its last error, %s, in words', async (code, text) => {
    integration.lastErrorCode = code;
    open();
    const shown = await screen.findByTitle(code);
    expect(shown.textContent).toBe(text.replaceAll('{{provider}}', fa.plugins.telegram.name));
  });

  it.each([
    ['telegram', { webhookMatches: true, pendingUpdateCount: 2 }, words.diag.webhookRight],
    ['telegram', { webhookMatches: false, webhookUrl: 'https://old.example/hook', expectedWebhookUrl: 'https://new.example/hook' }, 'https://old.example/hook'],
    ['whatsapp', { webhookMatches: false, webhookUrl: null }, words.diag.nothingElse.replaceAll('{{provider}}', fa.plugins.whatsapp.name)],
    ['telegram', { probeStatus: 'failed', probeError: 'bot_api_500' }, words.diag.failed],
  ] as const)('%s: what a check found, %j', async (provider, found, text) => {
    post = { status: 200, body: { connected: true, probeStatus: 'succeeded', integrationStatus: 'connected', ...found } };
    open(provider);
    const run = await screen.findByRole('button', { name: fa.plugins.action.runDiagnostics });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/probeStatus|bot_api_|\{"/);
  });

  it('each menu switch has its name', async () => {
    open('telegram', 'menu');
    for (const s of await screen.findAllByRole('switch')) expect(s).toHaveAccessibleName();
  });
});

it('a disconnected channel shows no account, no stored token and nothing to disconnect', async () => {
  integration.status = 'disconnected';
  open();
  expect(await screen.findByRole('button', { name: fa.plugins.action.connect })).toBeInTheDocument();
  expect(screen.queryByText('@shop_222_bot')).toBeNull();
  expect(screen.queryByText(words.tokenStored)).toBeNull();
  expect(screen.queryByRole('button', { name: fa.plugins.action.disconnect })).toBeNull();
});
