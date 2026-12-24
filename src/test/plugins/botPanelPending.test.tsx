/**
 * A bot connect, reconnect or branding request that the server only took in
 * (202) is told as waiting, never as done: the typed credential stays, and
 * the panel says how it ended once it has.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => `/shop${p}` }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en', 'fa', 'tr'] }) }));

const { TelegramConfigPanel } = await import('@/components/plugins/TelegramConfigPanel');

const PENDING = { ok: false, pending: true, operationId: 'op-1' };
const TOKEN = '123456789:abcdefghijklmnopqrstuvwxyz';
let operation: { status: number; body: unknown };
let hasToken: boolean;
const posts: { path: string; body: Record<string, unknown> }[] = [];

const answer = (status: number, body: unknown) =>
  ({ ok: status < 400, status, text: async () => JSON.stringify(body) }) as Response;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  toast.mockClear();
  posts.length = 0;
  hasToken = false;
  operation = { status: 200, body: { status: 'running', reason: null, details: null } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/status')) return answer(200, { installed: true, hasToken, integration: null });
    if (String(url).includes('/operation')) return answer(operation.status, operation.body);
    posts.push({ path: String(url), body: JSON.parse(String(init?.body)) });
    return answer(202, PENDING);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function open(section: 'connection' | 'branding') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter><TelegramConfigPanel workspaceId="ws-1" section={section} /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const titles = () => toast.mock.calls.map(([x]) => x.title);
const nextAsk = () => act(async () => { await vi.advanceTimersByTimeAsync(3100); });

async function connect() {
  open('connection');
  const field = await screen.findByLabelText(en.plugins.telegram.botToken) as HTMLInputElement;
  fireEvent.change(field, { target: { value: TOKEN } });
  fireEvent.click(screen.getByRole('button', { name: en.plugins.action.connect }));
  await screen.findByRole('status');
  return field;
}

describe('a request the provider has not confirmed', () => {
  it('connect: waits with the token kept, then says it is connected', async () => {
    const field = await connect();
    expect(titles()).toEqual([]);
    expect(field.value).toBe(TOKEN);
    operation.body = { status: 'succeeded', reason: null, details: null };
    await nextAsk();
    await waitFor(() => expect(titles()).toEqual(['Telegram connected successfully.']));
    expect(field.value).toBe('');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('connect: a later refusal is told, and the token is still there', async () => {
    const field = await connect();
    operation.body = { status: 'failed', reason: 'get_me_failed', details: 'Unauthorized' };
    await nextAsk();
    await waitFor(() => expect(titles()).toEqual(['Telegram rejected this token. Check it in @BotFather and try again.']));
    expect(field.value).toBe(TOKEN);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('stops waiting for an operation nobody knows', async () => {
    await connect();
    operation = { status: 404, body: { error: 'not_found' } };
    await nextAsk();
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(titles()).toEqual([]);
  });

  it.each([
    ['connection', () => en.plugins.action.repairWebhook, 'reconnect'],
    ['branding', () => en.plugins.telegram.applyBranding, 'profile'],
  ] as const)('%s: its other request is not told as done either', async (section, label, path) => {
    hasToken = true;
    open(section);
    fireEvent.click(await screen.findByRole('button', { name: label() }));
    await screen.findByRole('status');
    expect(titles()).toEqual([]);
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toContain(`/${path}`);
    // The command menu is the server's to build, from the saved settings.
    expect(posts[0].body).not.toHaveProperty('commands');
  });
});

it('diagnostics while the channel worker is away: says so in the panel\'s words', async () => {
  hasToken = true;
  open('connection');
  const run = await screen.findByRole('button', { name: en.plugins.action.runDiagnostics });
  await waitFor(() => expect(run).toBeEnabled());
  vi.stubGlobal('fetch', vi.fn(async () => answer(503, { error: 'channels_worker_offline' })));
  fireEvent.click(run);
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: en.plugins.telegram.workerOffline })));
});

it.each([
  ['instagram', fa.plugins.instagram.pageId],
  ['whatsapp', fa.plugins.whatsapp.businessAccountId],
] as const)('%s: a field that may stay empty says so in the panel\'s language', async (provider, field) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="fa" initialTranslations={fa}>
        <MemoryRouter><TelegramConfigPanel workspaceId="ws-1" section="connection" provider={provider} /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByLabelText(field)).toHaveAttribute('placeholder', '(اختیاری)');
});
