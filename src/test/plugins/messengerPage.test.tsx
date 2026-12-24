/**
 * A messenger's page with its own panel in it, where what one of them says
 * hangs on the other: a connect or a disconnect whose answer got lost, a
 * sign-in at X that was refused, and texts that are not saved yet.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PluginDetailPage from '@/pages/app/PluginDetailPage';
import PluginsPage from '@/pages/app/PluginsPage';
import type { TelegramStatus } from '@/lib/plugins-api';
import { isPluginConnected, type PluginState } from '../../../shared/plugins/state';
import { statusOf } from './messengerStatus';
import { api, fakeFetch, plugin, renderPages, TRANSLATIONS } from './pluginsPages';

const world = vi.hoisted(() => ({ toasts: [] as string[] }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran', panelLocales: ['fa', 'en', 'tr'] }) }));
vi.mock('@/lib/toast', () => ({
  toast: { success: (text: string) => world.toasts.push(text), error: (text: string) => world.toasts.push(`error: ${text}`) },
}));

const text = TRANSLATIONS.en.plugins;
const m = text.messenger;
const fill = (sentence: string, params: Record<string, string>) =>
  Object.entries(params).reduce((all, [key, value]) => all.replaceAll(`{{${key}}}`, value), sentence);

interface Answer { status?: number; body: unknown }
/** The workspace as the server has it: the catalog and the messenger's own status speak of the same account. */
const server = { status: {} as TelegramStatus, answers: {} as Record<string, () => Answer | Promise<Answer>> };
function has(id: string, state: PluginState) {
  api.plugins = [plugin(id, state), plugin('whmcs', 'active')];
  server.status = statusOf(id, isPluginConnected(state));
}

const open = (address: string) => renderPages(`/acme/plugins${address}`, { list: <PluginsPage />, detail: <PluginDetailPage /> });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const tab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }));
const refusals = () => document.querySelectorAll('[data-plugin-notice="danger"]');
/** The answer to one of the page's readings, given later than the others are. */
const late = (end: string, body: () => unknown) => {
  server.answers[end] = () => new Promise((resolve) => setTimeout(() => resolve({ body: body() }), 60));
};

beforeEach(() => {
  Object.assign(api, { plugins: [], logs: [], writes: [], refuse: {} });
  server.answers = {};
  world.toasts = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    const answer = Object.entries(server.answers).find(([end]) => pathname.endsWith(end))?.[1];
    if (!answer && !pathname.endsWith('/status')) return fakeFetch(input, init);
    const { body, status = 200 } = answer ? await answer() : { body: server.status };
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a connect that went through', () => {
  const enterToken = async () => {
    const field = await screen.findByLabelText(text.telegram.field.bot_token.label);
    fireEvent.change(field, { target: { value: '123456789:TEST-connect-token-000000000000001' } });
  };

  it('is what the page says when only its answer got lost', async () => {
    has('telegram', 'setup');
    open('/telegram');
    await enterToken();
    server.answers['/connect'] = () => {
      has('telegram', 'active');
      throw new TypeError('Failed to fetch');
    };
    press(m.connect.submit);
    await screen.findByRole('heading', { name: m.account.title });
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name: text.telegram.name })]));
    expect(refusals()).toHaveLength(0);
    screen.getByText(m.care.title);
  });

  it('is said also to whoever reads the guide by then', async () => {
    let finish = (_: Answer) => {};
    has('telegram', 'setup');
    open('/telegram');
    await enterToken();
    server.answers['/connect'] = () => {
      server.status = { ...server.status, connecting: { operationId: 'op1' } };
      return { status: 202, body: { ok: false, pending: true, operationId: 'op1' } };
    };
    server.answers['/operations/op1'] = () => new Promise<Answer>((resolve) => { finish = resolve; });
    press(m.connect.submit);
    await screen.findByText(fill(m.connect.finishing.title, { provider: text.telegram.name }));
    tab(text.section.guide);
    await screen.findByText(text.guide.benefits);

    has('telegram', 'active');
    finish({ body: { id: 'op1', status: 'succeeded', errorCode: null } });
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name: text.telegram.name })]));
    tab(text.section.connection);
    await screen.findByRole('heading', { name: m.account.title });
  });
});

it('a new token from the problem’s own button leaves the keyboard on the page, though that button is gone', async () => {
  has('telegram', 'attention');
  server.status = statusOf('telegram', true, { problem: 'credential_rejected' });
  open('/telegram');
  const [inNotice] = await screen.findAllByRole('button', { name: m.replace.token });
  inNotice.focus();
  fireEvent.click(inNotice);
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.change(dialog.getByLabelText(text.telegram.field.bot_token.label), { target: { value: '123456789:TEST-connect-token-000000000000001' } });
  server.answers['/connect'] = () => {
    has('telegram', 'active');
    return { body: { ok: true } };
  };
  fireEvent.click(dialog.getByRole('button', { name: m.replace.submit }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(inNotice.isConnected).toBe(false);
  await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: text.telegram.name })).toHaveFocus());
});

describe('a disconnect', () => {
  const name = text.telegram.name;
  const confirm = async () => {
    has('telegram', 'active');
    open('/telegram');
    await screen.findByText(m.care.title);
    press(m.disconnect.action);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: m.disconnect.action }));
  };
  const goesThrough = () => {
    has('telegram', 'setup');
    server.status = statusOf('telegram', false, { status: 'disconnected' });
  };

  it.each([
    ['the account', () => late('/status', () => server.status)],
    ['the page', () => late('/catalog', () => ({ items: api.plugins }))],
  ])('is done when only its answer got lost, also when %s is read again last', async (_what, slowly) => {
    server.answers['/disconnect'] = () => {
      goesThrough();
      slowly();
      throw new TypeError('Failed to fetch');
    };
    await confirm();
    await waitFor(() => expect(world.toasts).toEqual([fill(m.disconnect.done, { provider: name })]));
    await screen.findByLabelText(text.telegram.field.bot_token.label);
  });

  it('asks no longer once it is done, also while the page cannot be read again', async () => {
    server.answers['/disconnect'] = () => {
      goesThrough();
      server.answers['/catalog'] = () => ({ status: 503, body: { error: 'service_not_ready' } });
      return { body: { ok: true } };
    };
    await confirm();
    await waitFor(() => expect(world.toasts).toEqual([fill(m.disconnect.done, { provider: name })]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});

describe('back from X', () => {
  const name = text.x.name;
  const back = '/x?mail_oauth=x&state=abc&code=xyz';

  it('says once why it was refused, also when the status knows it too', async () => {
    has('x', 'setup');
    server.answers['/oauth/complete'] = () => {
      server.status = statusOf('x', false, { status: 'error', lastErrorCode: 'x_dm_permission_missing' });
      return { status: 424, body: { error: 'connect_failed', reason: 'x_dm_permission_missing' } };
    };
    open(back);
    const { title } = text.errors.x_dm_permission_missing;
    await screen.findByText(title);
    await screen.findByRole('button', { name: text.x.continue });
    expect(screen.getAllByText(title)).toHaveLength(1);
  });

  it.each([
    ['takes longer', { status: 202, body: { ok: false, pending: true, operationId: 'op1', workspace_id: 'ws-1' } }],
    ['loses its answer on the way', { status: 504, body: null }],
  ])('a connect that %s is followed, and nothing is called a failure meanwhile', async (_what, answer) => {
    let finish = (_: Answer) => {};
    has('x', 'setup');
    server.answers['/oauth/complete'] = () => {
      server.status = { ...server.status, connecting: { operationId: 'op1' } };
      return answer;
    };
    server.answers['/operations/op1'] = () => new Promise<Answer>((resolve) => { finish = resolve; });
    open(back);
    await screen.findByText(fill(m.connect.finishing.title, { provider: name }));
    expect(refusals()).toHaveLength(0);

    has('x', 'active');
    finish({ body: { id: 'op1', status: 'succeeded', errorCode: null } });
    await screen.findByRole('heading', { name: m.account.title });
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name })]));
    expect(refusals()).toHaveLength(0);
  });
});

describe('texts that are not saved yet', () => {
  const type = async () => {
    fireEvent.change(await screen.findByLabelText(m.text.welcome), { target: { value: 'Hello from the shop' } });
  };
  const asksToClose = () => {
    const closing = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(closing);
    return closing.defaultPrevented;
  };
  const backToList = () => screen.getByRole('link', { name: text.page.back });
  /** What was typed is what the server has now. */
  const isSaved = () => {
    const { settings } = server.status;
    const en = { ...settings!.locales.en, welcome: 'Hello from the shop' };
    server.status = { ...server.status, settings: { ...settings!, locales: { ...settings!.locales, en } } };
  };

  const OUTCOMES: [string, Answer, string][] = [
    ['are saved', { body: { ok: true } }, m.save.done],
    ['are refused', { status: 503, body: { error: 'service_not_ready' } }, `error: ${text.errors.service_not_ready.title}`],
  ];

  it.each(OUTCOMES)('are not asked about while they are being saved, and it is said on the next page that they %s', async (_what, answer, said) => {
    let give = (_: Answer) => {};
    has('telegram', 'active');
    open('/telegram?tab=messages');
    await type();
    server.answers['/settings'] = () => new Promise<Answer>((resolve) => { give = resolve; });
    press(m.save.save);
    await screen.findByText(m.save.saving);
    // Closing the tab would cut the save off.
    expect(asksToClose()).toBe(true);
    fireEvent.click(backToList());
    await screen.findByRole('heading', { level: 1, name: text.title });
    expect(world.toasts).toEqual([]);
    give(answer);
    await waitFor(() => expect(world.toasts).toEqual([said]));
  });

  it.each(OUTCOMES)('are asked about when they were typed after a save had left, and it is said that those before it %s', async (_what, answer, said) => {
    let give = (_: Answer) => {};
    has('telegram', 'active');
    open('/telegram?tab=messages');
    await type();
    server.answers['/settings'] = () => new Promise<Answer>((resolve) => { give = resolve; });
    press(m.save.save);
    await screen.findByText(m.save.saving);
    fireEvent.change(screen.getByLabelText(m.text.offlineNotice), { target: { value: 'Back at nine' } });
    fireEvent.click(backToList());
    const question = within(await screen.findByRole('alertdialog'));
    fireEvent.click(question.getByRole('button', { name: m.leave.leave }));
    await screen.findByRole('heading', { level: 1, name: text.title });
    // Only that is given up: the save goes on.
    give(answer);
    await waitFor(() => expect(world.toasts).toEqual([said]));
  });

  it.each([['here', false], ['on another page by then', true]])('are saved when only the answer to that got lost, and that is said %s', async (_where, leaves) => {
    let lose = () => {};
    has('telegram', 'active');
    open('/telegram?tab=messages');
    await type();
    server.answers['/settings'] = () => new Promise<Answer>((_, reject) => { lose = () => reject(new TypeError('Failed to fetch')); });
    press(m.save.save);
    await screen.findByText(m.save.saving);
    if (leaves) {
      fireEvent.click(backToList());
      await screen.findByRole('heading', { level: 1, name: text.title });
    }
    isSaved();
    lose();
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(asksToClose()).toBe(false);
    if (!leaves) screen.getByDisplayValue('Hello from the shop');
  });

  it('are no longer asked about once the page reads that they were saved after all', async () => {
    const nobodyAnswers = () => {
      throw new TypeError('Failed to fetch');
    };
    has('telegram', 'active');
    open('/telegram?tab=messages');
    await type();
    server.answers['/settings'] = () => {
      isSaved();
      server.answers['/status'] = nobodyAnswers;
      return nobodyAnswers();
    };
    press(m.save.save);
    expect((await screen.findByRole('alert')).textContent).toContain(text.errors.network.title);
    expect(asksToClose()).toBe(true);
    delete server.answers['/status'];
    window.dispatchEvent(new Event('visibilitychange'));
    await screen.findByText(m.save.clean);
    screen.getByDisplayValue('Hello from the shop');
    expect(asksToClose()).toBe(false);
  });

  it('stay, with the reason, when the plugin was removed by somebody else meanwhile', async () => {
    has('telegram', 'active');
    open('/telegram?tab=messages');
    await type();
    server.status = { installed: false };
    server.answers['/settings'] = () => ({ status: 404, body: { error: 'not_installed' } });
    press(m.save.save);
    expect((await screen.findByRole('alert')).textContent).toContain(fill(text.errors.not_connected.title, { provider: text.telegram.name }));
    // No reading that follows the refusal takes them away.
    await new Promise((resolve) => setTimeout(resolve, 100));
    screen.getByDisplayValue('Hello from the shop');
  });

  it('are asked about on every section of the page', async () => {
    has('telegram', 'active');
    open('/telegram?tab=messages');
    await type();
    for (const section of [text.section.guide, text.section.activity, text.section.connection]) {
      tab(section);
      await waitFor(() => expect(screen.getByRole('tab', { name: section }).getAttribute('aria-selected')).toBe('true'));
      expect(asksToClose()).toBe(true);
    }
    tab(text.section.messages);
    await screen.findByDisplayValue('Hello from the shop');
    press(m.save.discard);
    expect(asksToClose()).toBe(false);
  });

  it('leave the list where it was for whoever goes back to it all the same', async () => {
    has('telegram', 'active');
    open('');
    const card = await screen.findByRole('link', { name: 'Telegram' });
    screen.getByRole('main').scrollTop = 900;
    fireEvent.click(card);
    await screen.findByRole('heading', { level: 1, name: 'Telegram' });
    expect(screen.getByRole('main').scrollTop).toBe(0);
    tab(text.section.messages);
    await type();

    const back = backToList();
    fireEvent.click(back);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: m.leave.stay }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    screen.getByDisplayValue('Hello from the shop');

    fireEvent.click(back);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: m.leave.leave }));
    await screen.findByRole('heading', { level: 1, name: text.title });
    expect(screen.getByRole('main').scrollTop).toBe(900);
    expect(asksToClose()).toBe(false);
  });
});
