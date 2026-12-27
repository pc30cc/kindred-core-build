/**
 * The team chat's thread: a new message is shown also when the page is full
 * (its length does not change), and earlier messages can be read, without
 * moving the reader and without losing them at the next refresh.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({ data: undefined }), presenceMap: () => new Map() }));
vi.mock('@/components/inbox/EmojiPicker', () => ({ EmojiPicker: () => null }));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ status: 'ready', feature: () => false }) }));
vi.mock('@/features/teamCalls/teamCallState', () => ({ useTeamCall: () => null }));

const { default: TeamChatPanel } = await import('@/components/inbox/TeamChatPanel');

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const PAGE = 20;
const at = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 1000).toISOString();
const id = (n: number) => `id-${String(n).padStart(4, '0')}`;
let count: number;
let scrolls: Array<{ behavior?: ScrollBehavior }>;
let qc: QueryClient;
let container: HTMLElement;

/** The server: the newest page, or the one before the cursor. */
function answer(url: string) {
  const u = new URL(url, 'http://x');
  if (u.pathname.endsWith('/colleagues')) {
    return { colleagues: [{ user_id: 'ana', role: 'agent', full_name: 'Ana', email: null, avatar_url: null, unread: 0, last_message: null }], total_unread: 0, me: 'me' };
  }
  const beforeId = u.searchParams.get('before_id');
  const end = beforeId ? Number(beforeId.slice(3)) - 1 : count;
  const start = Math.max(1, end - PAGE + 1);
  const messages = Array.from({ length: end - start + 1 }, (_, i) => ({
    id: id(start + i), sender_id: 'ana', recipient_id: 'me', body: `text ${start + i}`, created_at: at(start + i), read_at: at(9999),
  }));
  return { messages, older: start > 1 ? { before: at(start), before_id: id(start) } : null, me: 'me' };
}

const shown = () => [...container.querySelectorAll('[data-inbox="bubble"] p')].map((p) => p.textContent);
const refresh = () => act(async () => {
  await qc.invalidateQueries({ queryKey: ['team-chat', 'thread'] });
  // The rows reach the panel a tick after the answer.
  await new Promise((r) => setTimeout(r, 10));
});

beforeEach(async () => {
  count = 25;
  scrolls = [];
  Element.prototype.scrollTo = function scrollTo(o?: ScrollToOptions | number) { scrolls.push(o as ScrollToOptions); } as Element['scrollTo'];
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(answer(url)))));
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  ({ container } = render(<QueryClientProvider client={qc}><TeamChatPanel /></QueryClientProvider>));
  fireEvent.click(await screen.findByText('Ana'));
  await waitFor(() => expect(shown()).toHaveLength(PAGE));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('goes to a new message when the page was full already', async () => {
  scrolls = [];
  await refresh();
  expect(scrolls).toEqual([]);
  count = 26;
  await refresh();
  expect(shown().at(-1)).toBe('text 26');
  expect(scrolls).toEqual([expect.objectContaining({ behavior: 'smooth' })]);
});

it('reads earlier messages, stays where the reader is, and keeps them at the next refresh', async () => {
  scrolls = [];
  await act(async () => { fireEvent.click(screen.getByText('inbox.loadOlder')); });
  await waitFor(() => expect(shown()).toHaveLength(25));
  expect(shown()[0]).toBe('text 1');
  expect(screen.queryByText('inbox.loadOlder')).toBeNull();
  expect(scrolls).toEqual([]);

  count = 32;
  await refresh();
  expect(shown()).toHaveLength(32);
  expect(shown()[0]).toBe('text 1');
});

it('a list or a thread that could not be read says so, never that it is empty', async () => {
  cleanup();
  let down = true;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (down
    ? new Response(JSON.stringify({ error: 'Internal error' }), { status: 500 })
    : new Response(JSON.stringify(answer(url))))));
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  ({ container } = render(<QueryClientProvider client={qc}><TeamChatPanel /></QueryClientProvider>));
  expect(await screen.findByText('inbox.colleaguesLoadFailed')).toBeTruthy();
  expect(screen.queryByText('inbox.noColleagues')).toBeNull();
  down = false;
  fireEvent.click(screen.getByText('common.retry'));
  const ana = await screen.findByText('Ana');
  down = true;
  fireEvent.click(ana);
  expect(await screen.findByText('inbox.threadLoadFailed')).toBeTruthy();
  expect(screen.queryByText('inbox.emptyTeamThread')).toBeNull();
  down = false;
  fireEvent.click(screen.getByText('common.retry'));
  await waitFor(() => expect(shown()).toHaveLength(PAGE));
});

it('the message box is as tall as the draft in it', () => {
  // jsdom has no layout: 20px for each line.
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLTextAreaElement) { return this.value.split('\n').length * 20; } });
  try {
    const box = container.querySelector('textarea')!;
    fireEvent.change(box, { target: { value: 'one\ntwo\nthree' } });
    expect(box.style.height).toBe('60px');
    fireEvent.change(box, { target: { value: '' } });
    expect(box.style.height).toBe('20px');
  } finally {
    delete (HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
  }
});

describe('a phone, which shows the list or the thread', () => {
  /** One pane: the window is narrower than a list beside a thread. */
  const openFrom = (peerId: string, answerList: () => Promise<Response>) => {
    cleanup();
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('/colleagues')
      ? answerList()
      : new Response(JSON.stringify(answer(url))))));
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ({ container } = render(<QueryClientProvider client={qc}><TeamChatPanel openPeerId={peerId} /></QueryClientProvider>));
  };
  const hidden = (pane: 'list' | 'thread') => container.querySelector(`[data-inbox="${pane}"]`)!.classList.contains('hidden');
  const list = async () => new Response(JSON.stringify(answer('/colleagues')));

  it('waits for the list on the thread, then opens it', async () => {
    let arrive = () => {};
    const ready = new Promise<void>((r) => { arrive = r; });
    openFrom('ana', async () => { await ready; return list(); });
    expect([hidden('list'), hidden('thread')]).toEqual([true, false]);
    expect(within(container.querySelector('[data-inbox="thread"]') as HTMLElement).getByRole('status')).toBeTruthy();
    arrive();
    await waitFor(() => expect(shown()).toHaveLength(PAGE));
    expect([hidden('list'), hidden('thread')]).toEqual([true, false]);
  });

  it('shows the list with its retry when it could not be read, and the thread once it is', async () => {
    let down = true;
    openFrom('ana', async () => (down ? new Response('{}', { status: 500 }) : list()));
    await screen.findByText('inbox.colleaguesLoadFailed');
    expect([hidden('list'), hidden('thread')]).toEqual([false, true]);
    expect(container.querySelector('[data-inbox="list-count"]')!.textContent).toBe('—');
    down = false;
    fireEvent.click(screen.getByText('common.retry'));
    await waitFor(() => expect(shown()).toHaveLength(PAGE));
    expect([hidden('list'), hidden('thread')]).toEqual([true, false]);
  });

  it('shows the list for a colleague it does not name, and says nothing about them', async () => {
    openFrom('someone-else', list);
    await screen.findByText('Ana');
    expect([hidden('list'), hidden('thread')]).toEqual([false, true]);
    expect(container.textContent).not.toContain('someone-else');
  });
});
