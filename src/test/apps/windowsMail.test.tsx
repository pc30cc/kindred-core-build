/**
 * The E-mail page of the older Windows app: what it hands the server for a
 * mail (its subject as it is, one id per mail), and whose mail the list shows
 * when the workspace or the search changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { answer, installWebyar, loadWindowsApp, offline, refusal, type WindowsAnswer, type WindowsRequest } from './windowsElectron';

const A = { id: 'ws-a', name: 'Shop A' };
const B = { id: 'ws-b', name: 'Shop B' };
const ME = { id: 'me', email: 'me@example.com' };
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** An answer the test gives when it wants to. */
function later() {
  let give!: (value: WindowsAnswer) => void;
  const promise = new Promise<WindowsAnswer>((r) => { give = r; });
  return { promise, give: async (value: WindowsAnswer) => { give(value); await pass(); } };
}
type Answer = WindowsAnswer | Promise<WindowsAnswer>;

const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
const mail = (id: string, subject: string | null) => ({ id, subject, participants: [{ email: `${id}@example.com` }], isRead: true });

let page: ReturnType<typeof installWebyar>;
let threads: (workspace: string, q?: string) => Answer;
let contacts: (workspace: string) => Answer;
let send: () => Answer;

function serve(req: WindowsRequest): Answer {
  const [, workspace, rest] = /^\/api\/email-inbox\/([^/]+)\/(.+)$/.exec(req.path) ?? [];
  if (rest === 'threads') return threads(workspace, req.query?.q as string | undefined);
  if (rest === 'send') return send();
  if (rest?.startsWith('threads/')) return answer({ thread: mail('t', null), messages: [{ id: 'm', direction: 'inbound', fromAddress: 'visitor@example.com' }] });
  if (req.path === '/api/plugins/gmail/connection') return answer({ connection: { connected: true, emailAddress: `box@${req.query!.workspace_id}.example.com` } });
  if (req.path === '/api/contacts') return contacts(String(req.query!.workspace_id));
  if (req.path.startsWith('/api/plans/workspace/')) return answer(PLAN);
  if (req.path === '/api/availability') return answer({ status: { state: 'online' }, prefs: {} });
  if (req.path === '/api/conversations') return answer({ conversations: [] });
  return answer({});
}
const PLAN = { modules: { email_inbox: { value: true }, contacts: { value: true } } };

async function openApp(section: 'email' | 'contacts') {
  page = installWebyar(serve);
  Object.assign(page.bridge.app, {
    desktopConfig: async () => ({ realtime: { enabled: false }, polling: { withRealtimeSeconds: 120 } }),
    onNotificationClick: () => () => undefined,
    onFocusChange: () => () => undefined,
    setBadge: async () => undefined,
  });
  const { app, shell, account } = loadWindowsApp({ app: 'renderer/src/store/app.ts', shell: 'renderer/src/features/shell/Shell.tsx', account: 'renderer/src/lib/accountData.ts' }, { sonner: { toast } });
  app.useApp.setState({ session: { kind: 'signedIn', user: ME }, workspaces: [A, B], workspace: A, section, plan: { kind: 'loaded', value: PLAN } });
  render(<shell.Shell />);
  await pass();
  return {
    to: async (w: typeof A) => { act(() => app.useApp.getState().selectWorkspace(w)); await pass(); },
    show: async (s: 'email' | 'contacts') => { act(() => app.useApp.setState({ section: s })); await pass(); },
    forget: () => account.forgetAccountData(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  localStorage.clear();
  localStorage.setItem('app.language', 'en');
  toast.success.mockClear();
  toast.error.mockClear();
  threads = (w) => answer({ threads: [mail(`t-${w}`, `Mail of ${w}`)] });
  contacts = (w) => answer({ contacts: [{ id: w, name: `Contact of ${w}` }] });
  send = () => answer({ success: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Windows (Electron): a mail that is sent', () => {
  const sent = () => page.sent('POST', `/api/email-inbox/${A.id}/send`).map((r) => r.body!);
  const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await pass(); };
  const write = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });

  const box = () => screen.getByPlaceholderText('Write a reply') as HTMLTextAreaElement;

  async function openThread() {
    threads = () => answer({ threads: [mail('t', null)] });
    const app = await openApp('email');
    fireEvent.click(screen.getByText('t@example.com'));
    await pass();
    return app;
  }

  it('answers a mail that has no subject without inventing one', async () => {
    await openThread();
    write('Write a reply', 'Hello');
    await press('Send');
    expect(sent()).toMatchObject([{ thread_id: 't', to: ['visitor@example.com'], subject: '', text_body: 'Hello' }]);
  });

  it('may have no subject when it is new', async () => {
    await openApp('email');
    await press('New email');
    write('To', 'visitor@example.com');
    write('Write a reply', 'Hello');
    await press('Send');
    expect(sent()).toMatchObject([{ thread_id: null, to: ['visitor@example.com'], subject: '', text_body: 'Hello' }]);
  });

  it('keeps its id when it is sent again after a failure, and the next mail gets its own', async () => {
    await openThread();
    send = () => offline;
    write('Write a reply', 'Hello');
    await press('Send');
    send = () => answer({ success: true });
    // It waited in its box over the night.
    vi.setSystemTime(Date.now() + 10 * 3_600_000);
    await press('Send');
    // The same words again are a mail of their own once the first has gone.
    write('Write a reply', 'Hello');
    await press('Send');
    const ids = sent().map((b) => b.client_request_id);
    expect(ids[0]).toMatch(/^[A-Za-z0-9-]{8,100}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('gets a new id once it says something else', async () => {
    await openThread();
    send = () => offline;
    write('Write a reply', 'Hello');
    await press('Send');
    write('Write a reply', 'Hello there');
    await press('Send');
    const [first, second] = sent().map((b) => b.client_request_id);
    expect(second).not.toBe(first);
  });

  it('goes once, however often Ctrl+Enter is pressed', async () => {
    await openThread();
    const slow = later();
    send = () => slow.promise;
    write('Write a reply', 'Hello');
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await pass();
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await slow.give(answer({ success: true }));
    expect(sent()).toHaveLength(1);
  });

  it('is still in its box when it was not sent after its page was left', async () => {
    const app = await openThread();
    let slow = later();
    send = () => slow.promise;
    write('Write a reply', 'Hello');
    await press('Send');
    await app.show('contacts');
    await slow.give(offline);
    expect(toast.error).toHaveBeenCalledTimes(1);
    await app.show('email');
    expect(box().value).toBe('Hello');

    // Back before the answer: the same mail, still on its way, and gone from the box once it went out.
    slow = later();
    await press('Send');
    await app.show('contacts');
    await app.show('email');
    expect(box().value).toBe('Hello');
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await slow.give(answer({ success: true }));
    expect(box().value).toBe('');
    const ids = sent().map((b) => b.client_request_id);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });

  it('is kept when it is a new one too, for the workspace it was written in and the person who wrote it', async () => {
    const app = await openApp('email');
    const slow = later();
    send = () => slow.promise;
    await press('New email');
    write('To', 'visitor@example.com');
    write('Subject', 'Order 12');
    write('Write a reply', 'Hello');
    await press('Send');
    await app.to(B);
    await slow.give(offline);
    await press('New email');
    expect(box().value).toBe('');
    await app.to(A);
    await press('New email');
    expect(['To', 'Subject', 'Write a reply'].map((p) => (screen.getByPlaceholderText(p) as HTMLInputElement).value)).toEqual(['visitor@example.com', 'Order 12', 'Hello']);
    act(() => app.forget());
    expect(box().value).toBe('');
  });

  it('leaves what was written after it, which goes as a mail of its own', async () => {
    const app = await openThread();
    let slow = later();
    send = () => slow.promise;
    write('Write a reply', 'See you Monday');
    await press('Send');
    await app.show('contacts');
    await app.show('email');
    write('Write a reply', 'See you Monday\n\nAnd the invoice');
    await slow.give(answer({ success: true }));
    expect(box().value).toBe('And the invoice');

    // Changed or replaced meanwhile: which of the words went is the operator's to tell.
    for (const [went, now] of [['See you Monday', 'See you Mondays'], ['Hello', 'Thank you']]) {
      slow = later();
      write('Write a reply', went);
      fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
      await pass();
      write('Write a reply', now);
      await slow.give(answer({ success: true }));
      expect(box().value).toBe(now);
    }
    const mails = sent();
    expect(mails.map((b) => b.text_body)).toEqual(['See you Monday', 'See you Monday', 'Hello']);
    expect(new Set(mails.map((b) => b.client_request_id)).size).toBe(3);
  });

  it('leaves the next new mail, and its window, as they were written meanwhile', async () => {
    await openApp('email');
    const fields = () => ['To', 'Subject', 'Write a reply'].map((p) => (screen.queryByPlaceholderText(p) as HTMLInputElement | null)?.value);
    const compose = async (change: () => void) => {
      const slow = later();
      send = () => slow.promise;
      write('To', 'visitor@example.com');
      write('Subject', 'Order 12');
      write('Write a reply', 'Hello');
      await press('Send');
      change();
      await slow.give(answer({ success: true }));
    };
    await press('New email');
    await compose(() => write('Write a reply', 'Hello, one more thing'));
    expect(fields()).toEqual(['visitor@example.com', 'Order 12', ', one more thing']);
    await compose(() => write('To', 'other@example.com'));
    expect(fields()).toEqual(['other@example.com', 'Order 12', 'Hello']);
    await compose(() => undefined);
    expect(fields()).toEqual([undefined, undefined, undefined]);
    await press('New email');
    expect(fields()).toEqual(['', '', '']);
  });

  it('says why it was refused', async () => {
    await openThread();
    send = () => refusal(429, 'Too many mails.');
    write('Write a reply', 'Hello');
    await press('Send');
    expect(toast.error).toHaveBeenCalledWith('The reply was not sent. Try again.', { description: 'Too many mails.' });
  });
});

describe('Windows (Electron): the lists after a change of workspace', () => {
  it('shows none of the first workspace\'s mail while the second one loads, or when that fails', async () => {
    const app = await openApp('email');
    expect(screen.queryByText('Mail of ws-a')).not.toBeNull();
    const slow = later();
    threads = () => slow.promise;
    await app.to(B);
    expect(screen.queryByText('Mail of ws-a')).toBeNull();
    expect(screen.queryByText('box@ws-a.example.com')).toBeNull();
    await slow.give(offline);
    expect(screen.queryByText('Mail of ws-a')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeNull();
  });

  it('drops an answer for the first workspace that comes late', async () => {
    const slow = later();
    threads = () => slow.promise;
    const app = await openApp('email');
    threads = (w) => answer({ threads: [mail('t', `Mail of ${w}`)] });
    await app.to(B);
    await slow.give(answer({ threads: [mail('t', 'Mail of ws-a')] }));
    expect(screen.queryByText('Mail of ws-b')).not.toBeNull();
    expect(screen.queryByText('Mail of ws-a')).toBeNull();
  });

  it('drops a late list of contacts too', async () => {
    const slow = later();
    contacts = () => slow.promise;
    const app = await openApp('contacts');
    contacts = (w) => answer({ contacts: [{ id: w, name: `Contact of ${w}` }] });
    await app.to(B);
    await slow.give(answer({ contacts: [{ id: 'a', name: 'Contact of ws-a' }] }));
    expect(screen.queryByText('Contact of ws-b')).not.toBeNull();
    expect(screen.queryByText('Contact of ws-a')).toBeNull();
  });
});

describe('Windows (Electron): searching the mail', () => {
  it('shows the answer for the last search only', async () => {
    await openApp('email');
    const slow = later();
    threads = (_w, q) => (q === 'first' ? slow.promise : answer({ threads: [mail('t', `Found ${q}`)] }));
    const search = async (q: string) => {
      fireEvent.change(screen.getAllByRole('textbox').find((e) => (e as HTMLInputElement).placeholder.startsWith('Search'))!, { target: { value: q } });
      await pass(300);
    };
    await search('first');
    await search('second');
    expect(screen.queryByText('Found second')).not.toBeNull();
    await slow.give(answer({ threads: [mail('t', 'Found first')] }));
    expect(screen.queryByText('Found second')).not.toBeNull();
    expect(screen.queryByText('Found first')).toBeNull();
  });
});
