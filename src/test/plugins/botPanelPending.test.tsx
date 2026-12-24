/**
 * A messenger's connect, repair or profile request that the server only took
 * in (202) is told as waiting, never as done: the typed credential stays, and
 * the panel says how it ended once it has.
 *
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import { statusOf } from './messengerStatus';
import { labelled, messengerFetch, openPanel, said, type Reply } from './messengerPages';

const toasts = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/toast', () => {
  const say = (kind: string) => (text: string) => void toasts.push(kind + text);
  return { toast: { success: say(''), error: say('error: '), info: say('info: ') } };
});
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en', 'fa', 'tr'] }) }));

const m = en.plugins.messenger;
const TOKEN = '123456789:AAEabcdefghijklmnopqrstuvwxyz01234';
let operation: Reply;
let connected: boolean;
let offline: boolean;
const posts: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  toasts.length = 0;
  posts.length = 0;
  connected = false;
  offline = false;
  operation = { status: 200, body: { id: 'op-1', status: 'running', errorCode: null } };
  vi.stubGlobal('fetch', vi.fn(messengerFetch(() => statusOf('telegram', connected), (path, init) => {
    if (path.includes('/operations/')) return operation;
    if (offline) return { status: 503, body: { error: 'channels_worker_offline' } };
    if (init?.method === 'POST') posts.push({ path, body: JSON.parse(String(init.body)) });
    return { status: 202, body: { ok: false, pending: true, operationId: 'op-1' } };
  })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const nextAsk = () => act(async () => { await vi.advanceTimersByTimeAsync(3100); });
const waiting = () => screen.queryByText(said(m.connect.finishing.title, 'telegram'));

async function connect() {
  openPanel('telegram', 'setup');
  const field = await screen.findByLabelText<HTMLInputElement>(labelled(en.plugins.telegram.field.bot_token.label));
  fireEvent.change(field, { target: { value: TOKEN } });
  fireEvent.click(screen.getByRole('button', { name: m.connect.submit }));
  await waitFor(() => expect(waiting()).not.toBeNull());
  return field;
}

describe('a request the provider has not confirmed', () => {
  it('connect: waits with the token kept, then says it is connected', async () => {
    const field = await connect();
    expect(toasts).toEqual([]);
    expect(field.value).toBe(TOKEN);
    operation.body = { id: 'op-1', status: 'succeeded', errorCode: null };
    await nextAsk();
    await waitFor(() => expect(toasts).toEqual([en.plugins.page.connected.replace('{{name}}', 'Telegram')]));
    expect(waiting()).toBeNull();
  });

  it('connect: a later refusal is told, and the token is still there', async () => {
    const field = await connect();
    operation.body = { id: 'op-1', status: 'failed', errorCode: 'invalid_token' };
    await nextAsk();
    await screen.findByText(said(en.plugins.errors.invalid_token.title, 'telegram'));
    expect(toasts).toEqual([]);
    expect(field.value).toBe(TOKEN);
    expect(waiting()).toBeNull();
  });

  it('stops waiting for an operation nobody knows', async () => {
    const field = await connect();
    operation = { status: 404, body: { error: 'not_found' } };
    await nextAsk();
    await waitFor(() => expect(waiting()).toBeNull());
    expect(toasts).toEqual([]);
    expect(field.value).toBe(TOKEN);
  });

  it('repair: is not told as done, and one that failed is no success', async () => {
    connected = true;
    openPanel('telegram', 'active');
    const repair = await screen.findByRole('button', { name: m.care.repair });
    fireEvent.click(repair);
    await waitFor(() => expect(posts.map((p) => p.path)).toEqual([expect.stringContaining('/reconnect')]));
    await nextAsk();
    expect(toasts).toEqual([]);
    expect(repair).toBeDisabled();
    operation.body = { id: 'op-1', status: 'failed', errorCode: 'webhook_failed' };
    await nextAsk();
    await waitFor(() => expect(toasts).toEqual([expect.stringMatching(/^error: /)]));
  });

  it('profile: is not told as done either, and leaves the command menu to the server', async () => {
    connected = true;
    openPanel('telegram', 'active', 'profile');
    fireEvent.change(await screen.findByLabelText(labelled(en.plugins.telegram.profile.name.label)), { target: { value: 'Example support' } });
    fireEvent.click(screen.getByRole('button', { name: said(m.profile.save, 'telegram') }));
    await waitFor(() => expect(posts).toHaveLength(1));
    await nextAsk();
    expect(toasts).toEqual([]);
    expect(posts[0].path).toContain('/profile');
    // It is built there, from the saved settings.
    expect(posts[0].body).not.toHaveProperty('commands');
  });
});

it('a check while the channel worker is away says so in the panel\'s words', async () => {
  connected = true;
  offline = true;
  openPanel('telegram', 'active');
  fireEvent.click(await screen.findByRole('button', { name: m.care.check }));
  expect(await screen.findByText(said(en.plugins.errors.channels_worker_offline.title, 'telegram'))).toBeInTheDocument();
});

it.each([
  ['instagram', fa.plugins.instagram.field.page_id.label],
  ['whatsapp', fa.plugins.whatsapp.field.app_secret.label],
] as const)('%s: a field that may stay empty says so in the panel\'s language', async (provider, field) => {
  openPanel(provider, 'setup', 'setup', 'fa');
  const label = (await screen.findByLabelText<HTMLInputElement>(labelled(field))).labels![0].textContent;
  expect([fa.plugins.field.optional, fa.plugins.field.recommended].some((word) => label!.includes(word))).toBe(true);
});
