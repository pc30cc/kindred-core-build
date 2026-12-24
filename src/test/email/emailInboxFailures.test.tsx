/**
 * The Email Inbox when a read fails, and the signals of a live mailbox:
 *   - a connection that could not be looked up is not a missing one;
 *   - a mail that could not be opened says so (gone, or another try) instead
 *     of loading forever;
 *   - a change signalled while a check is running is checked after it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const state = vi.hoisted(() => ({
  catalog: null as (() => Promise<unknown>) | null,
  thread: null as (() => Promise<unknown>) | null,
  changes: [] as Array<{ since: string; answer: (historyId: string) => void }>,
  onEvent: null as ((payload: Record<string, unknown>) => void) | null,
  cursor: '100',
}));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }), useI18n: () => ({ t: (k: string) => k, dir: 'ltr' }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'shop' } }),
  useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop' }),
  useWorkspacePath: () => (path: string) => path,
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'classic' }) }));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({ default: () => null }));
vi.mock('@/realtime', () => ({
  resolveClientRealtimeProvider: async () => ({
    vendor: 'centrifugo',
    subscribe: async (_channel: string, on: { onEvent: (p: Record<string, unknown>) => void; onStatus: (s: string) => void }) => {
      state.onEvent = on.onEvent;
      on.onStatus('open');
      return { unsubscribe: () => undefined };
    },
  }),
}));
vi.mock('@/lib/emailCache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/emailCache')>()),
  readEntry: async (key: string) => (key.includes('cursor') ? { value: state.cursor } : null),
  writeEntry: async (_scope: string, key: string, value: string) => { if (key.includes('cursor')) state.cursor = value; },
}));
vi.mock('@/lib/emailInbox-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/emailInbox-api')>()),
  listEmailThreads: async () => ({ threads: [], historyId: null }),
  getEmailThread: () => state.thread!(),
  getEmailChanges: (_ws: string, since: string) => new Promise((done) => {
    state.changes.push({ since, answer: (historyId) => done({ historyId, threadIds: [], contentThreadIds: [], reset: false }) });
  }),
}));

vi.mock('@/lib/plugins-api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/plugins-api')>();
  return { ...real, pluginsApi: { ...real.pluginsApi, catalog: () => state.catalog!() } };
});

const { PluginApiError } = await import('@/lib/plugins-api');
const { mailCatalog } = await import('./mailCatalog');
const { cursorKey } = await import('@/lib/emailCache');
const { useEmailMailboxSync } = await import('@/hooks/useEmailInbox');
const { default: EmailInboxPage } = await import('@/pages/app/email/EmailInboxPage');

const CONNECTED = { items: mailCatalog({ gmail: 'team@shop.example' }) };
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function openPage(path = '/email/t1') {
  render(
    <QueryClientProvider client={client()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/email/:threadId" element={<EmailInboxPage />} />
          <Route path="/email" element={<EmailInboxPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.catalog = async () => CONNECTED;
  state.thread = async () => { throw new PluginApiError('email_provider_error', 500); };
  state.changes = [];
  state.onEvent = null;
  state.cursor = '100';
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('a failed read', () => {
  it('of the connection does not offer to connect a mailbox, and asks again on "retry"', async () => {
    state.catalog = async () => { throw new PluginApiError(null, 500); };
    openPage('/email');
    const retry = await screen.findByText('emailInbox.retry');
    expect(document.querySelector('[data-email="connect"]')).toBeNull();
    state.catalog = async () => CONNECTED;
    fireEvent.click(retry);
    expect(await screen.findByText('team@shop.example')).toBeTruthy();
  });

  it('of a mail says so, and shows it once another try works', async () => {
    openPage();
    expect(await screen.findByText('emailInbox.threadLoadFailed')).toBeTruthy();
    state.thread = async () => ({
      thread: { id: 't1', provider: 'gmail', subject: 'Order', participants: [], lastMessageAt: null, isRead: true, isStarred: false, labels: [], lastMessageSnippet: null },
      messages: [],
    });
    fireEvent.click(document.querySelector('[data-email="reader"] button')!);
    expect(await screen.findByText('Order')).toBeTruthy();
  });

  it('of a mail that is gone offers the list, not another try', async () => {
    state.thread = async () => { throw new PluginApiError('email_thread_not_found', 404); };
    openPage();
    expect(await screen.findByText('emailInbox.threadNotFound')).toBeTruthy();
    expect(document.querySelectorAll('[data-email="reader"] button')).toHaveLength(1);
    fireEvent.click(screen.getByText('artInbox.backToEmails'));
    expect(await screen.findByText('emailInbox.selectThread')).toBeTruthy();
  });
});

describe('a mailbox change signalled while another check is running', () => {
  function Sync() {
    useEmailMailboxSync('ws-1', 'me|ws-1|team@shop.example');
    return null;
  }

  it('is checked after it, from the cursor that check left', async () => {
    expect(cursorKey('s')).toContain('cursor');
    // The browser's lock: one holder at a time, whoever comes meanwhile leaves.
    let held = false;
    vi.stubGlobal('navigator', Object.create(navigator, {
      locks: {
        value: {
          request: async (_name: string, _opts: unknown, run: (lock: unknown) => Promise<void>) => {
            if (held) return run(null);
            held = true;
            try { return await run({}); } finally { held = false; }
          },
        },
      },
    }));
    vi.useFakeTimers();
    try {
      render(<QueryClientProvider client={client()}><Sync /></QueryClientProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      const signal = () => state.onEvent!({ kind: 'email_mailbox_changed', workspace_id: 'ws-1', provider: 'gmail' });
      signal();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
      expect(state.changes.map((c) => c.since)).toEqual(['100']);
      signal();
      signal();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(state.changes).toHaveLength(1);
      state.changes[0].answer('200');
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(state.changes.map((c) => c.since)).toEqual(['100', '200']);
      state.changes[1].answer('300');
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(state.changes).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
